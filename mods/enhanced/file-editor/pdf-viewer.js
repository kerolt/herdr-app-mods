// Standalone PDF viewer module for file-editor:
// - Collapsible Table of Contents (Outline) sidebar synced to the current page
// - Page thumbnail rail
// - Mouse drag text selection (character-precise, CJK & Latin, single & multi-page)
// - Double-click word selection, triple-click line selection, Cmd+C / Copy button, Cmd+A
// - Smooth page scrolling, pinch/wheel zoom, and Hand pan mode
import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settings, notify, window as app } from "herdr";
import * as mediaZoom from "./media-zoom.mjs";
import * as previews from "./preview.js";
import * as pdfMeta from "./pdf-meta.js";
import { extractOutline, extractPageText } from "./pdf-extract.js";

const step = cx => cx.sleep(0);
const tint = (color, alpha) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + alpha : color);
const isPdf = d => Boolean(d?.media && !d.mediaError && d.media.pages);
const ICON = name => `mods/file-editor/pdf-${name}.svg`;

const recentPdfs = new pdfMeta.RecentCache(3);

export function stashRecent(key, d) {
  const snap = snapshotDoc(d);
  if (!snap) return null;
  return recentPdfs.stash(key, snap);
}

export function takeRecent(key, d) {
  const snap = recentPdfs.take(key);
  return snap ? restoreSnapshot(d, snap) : false;
}

export function evictRecent(predicate) {
  return recentPdfs.removeMatching(predicate);
}

// Snapshot a closed PDF tab's staged media and reading position for instant reopen.
export function snapshotDoc(d) {
  const m = d?.media;
  if (!m?.pages || !m.dir || !m.key || d.mediaError) return null;
  const s = d.pdf;
  return {
    path: d.path,
    on: d.on ?? null,
    media: m,
    info: d.info ?? null,
    page: d.page ?? m.page ?? 1,
    mediaView: d.mediaView ? { ...d.mediaView } : undefined,
    flowY: d.flowY ?? null,
    pdf: s ? {
      sidebar: s.sidebar,
      sidebarPicked: s.sidebarPicked,
      collapsed: new Set(s.collapsed),
      tool: s.tool,
      outlineY: s.outlineY,
    } : null,
  };
}

// Restore a stashed snapshot onto a newly opened PDF tab, pruning any abandoned in-flight jobs.
export function restoreSnapshot(d, snap) {
  if (!snap?.media) return false;
  const m = snap.media;
  m.loading = false;
  m.textLoading = false;
  m.outlineLoading = false;
  m.wanted = [];
  m.wantedText = [];
  if (m.cache) {
    for (const [k, item] of m.cache) {
      if (!item?.asset) m.cache.delete(k);
    }
  }
  d.media = m;
  d.info = snap.info;
  d.page = snap.page;
  d.mediaView = snap.mediaView ? { ...snap.mediaView } : undefined;
  d.flowY = snap.flowY ?? null;
  d.pdf = {
    ...createState(),
    ...(snap.pdf ? {
      sidebar: snap.pdf.sidebar,
      sidebarPicked: snap.pdf.sidebarPicked,
      collapsed: new Set(snap.pdf.collapsed),
      tool: snap.pdf.tool,
      outlineY: snap.pdf.outlineY,
    } : {}),
  };
  return true;
}

export function createState() {
  return {
    sidebar: null,        // null | "outline" | "thumbs"
    sidebarPicked: false, // true once user explicitly toggled sidebar
    collapsed: new Set(), // collapsed outline item ids
    tool: "select",       // "select" | "hand"
    selection: null,      // { anchor, focus, from, to, text, byPage }
    drag: null,           // active text-selection drag { anchor, moved, startX, startY }
    outlineY: 0,          // scroll offset of outline sidebar
  };
}

export function ensureState(d) {
  if (!d.pdf) d.pdf = createState();
  return d.pdf;
}

export function resetForRevision(d) {
  const s = ensureState(d);
  s.selection = null;
  s.drag = null;
  s.collapsed = new Set();
  s.outlineY = 0;
  if (!s.sidebarPicked) s.sidebar = null;
}

export function clearSelection(d) {
  if (!d?.pdf) return false;
  const had = Boolean(d.pdf.selection || d.pdf.drag);
  d.pdf.selection = null;
  d.pdf.drag = null;
  return had;
}

export function copySelection(d, cx) {
  const text = d?.pdf?.selection?.text;
  if (!text) return false;
  cx.write_to_clipboard(text);
  const chars = Array.from(text).length;
  notify({ title: `Copied ${chars.toLocaleString()} ${chars === 1 ? "character" : "characters"}`, level: "info" });
  return true;
}

export function selectAllOnPage(d) {
  if (!isPdf(d)) return false;
  const m = d.media, page = m.page;
  const stream = m.textCache?.get(page);
  if (!stream?.chars?.length) return false;
  const s = ensureState(d);
  const anchor = { page, char: 0 };
  const focus = { page, char: stream.chars.length - 1 };
  s.selection = pdfMeta.buildSelection(anchor, focus, p => m.textCache?.get(p));
  s.drag = null;
  return Boolean(s.selection);
}

// Load the PDF Table of Contents once per staged PDF revision.
function ensureOutline(d, host, cx) {
  const m = d.media;
  if (!m?.source || m.outline !== undefined || m.outlineLoading) return;
  m.outlineLoading = true;
  const source = m.source;
  cx.spawn(async cx => {
    await step(cx);
    try {
      const items = await extractOutline(source);
      if (!host.hasDoc(d) || d.media !== m) return;
      m.outline = items;
      const s = ensureState(d);
      if (!s.sidebarPicked) {
        s.sidebar = items.length > 0 ? "outline" : m.pages > 1 ? "thumbs" : null;
      }
      cx.notify();
    } catch {
      if (host.hasDoc(d) && d.media === m) m.outline = [];
    } finally {
      m.outlineLoading = false;
    }
  });
}

// Lazily extract and cache text bounding boxes for currently visible PDF pages.
function requestPageText(d, pages, host, cx) {
  const m = d.media;
  if (!m?.source) return;
  if (!m.textCache) m.textCache = new Map();
  m.wantedText = pages;
  if (m.textLoading || !pages.some(p => !m.textCache.has(p))) return;
  m.textLoading = true;
  cx.spawn(async cx => {
    await step(cx);
    try {
      while (host.hasDoc(d) && d.media === m && host.isShown(d)) {
        const page = m.wantedText.find(p => !m.textCache.has(p));
        if (!page) break;
        const stream = await extractPageText(m.source, page);
        if (!host.hasDoc(d) || d.media !== m) break;
        m.textCache.set(page, stream);
        // Keep text cache bounded around the current page (up to 16 pages).
        if (m.textCache.size > 16) {
          for (const k of m.textCache.keys()) {
            if (k !== m.page && !m.wantedText.includes(k) && Math.abs(k - m.page) > 6) m.textCache.delete(k);
          }
        }
        cx.notify();
      }
    } finally {
      m.textLoading = false;
    }
  });
}

// Background tile renderer for visible pages and page thumbnails.
function requestPages(d, wanted, host, cx) {
  const m = d.media;
  m.wanted = wanted;
  if (m.loading || !wanted.some(key => !m.cache.has(key))) return;
  m.loading = true;
  cx.spawn(async cx => {
    await step(cx);
    try {
      while (host.hasDoc(d) && d.media === m && host.isShown(d)) {
        const key = m.wanted.find(k => !m.cache.has(k));
        if (!key) break;
        try { await previews.pageImage(m, Math.abs(key), key < 0); }
        catch { m.cache.set(key, { failed: true }); }
        const current = d.media;
        if (!host.hasDoc(d) || current?.cache !== m.cache) break;
        if (d.pendingScroll?.page === key && d.page === current.page && host.isShown(d)) {
          mediaZoom.scrollPages(d, host.viewport(d), 0, d.pendingScroll.dy);
        }
        cx.notify();
        if (current !== m) break;
        for (const [k, item] of m.cache) {
          if (k === d.page || m.wanted.includes(k) || (!item.asset && !item.failed)) continue;
          if (Math.abs(Math.abs(k) - m.page) <= (k > 0 ? 2 : 10)) continue;
          m.cache.delete(k);
          if (item.file) previews.removePage(item.file);
        }
      }
    } finally { m.loading = false; }
  });
}

// Jump cleanly to 1-based `targetPage`.
export function goToPage(d, targetPage, host, cx) {
  if (!isPdf(d)) return;
  const page = Math.max(1, Math.min(d.media.pages, Math.floor(Number(targetPage) || 1)));
  host.enterSide(d.side);
  host.focusPane();
  host.previewPage(d, page - d.media.page, cx);
}

// Map a logical canvas coordinate (px, py) to a { page, char } endpoint across visible pages.
function hitCanvas(d, items, px, py) {
  if (!items.length) return null;
  const textCache = d.media.textCache;
  // Prefer the page whose vertical bounds contain py; else the closest visible page vertically.
  let chosen = items[0], bestDy = Infinity;
  for (const item of items) {
    const bottom = item.top + item.at.height;
    const dy = py < item.top ? item.top - py : py > bottom ? py - bottom : 0;
    if (dy < bestDy) { bestDy = dy; chosen = item; }
  }
  const stream = textCache?.get(chosen.page);
  if (!stream?.chars?.length) return null;
  const nx = (px - chosen.at.left) / Math.max(1, chosen.at.width);
  const ny = (py - chosen.top) / Math.max(1, chosen.at.height);
  const char = pdfMeta.hitTestChar(stream, nx, ny);
  return char >= 0 ? { page: chosen.page, char } : null;
}

// Handle keyboard shortcuts while a PDF tab is focused. Returns true if handled.
export function handleKey(d, e, host, cx) {
  if (!isPdf(d)) return false;
  const m = e.modifiers ?? {};
  const primary = app()?.platform === "macos" ? m.platform && !m.control : m.control && !m.platform;
  const key = (e.key || "").toLowerCase();

  if (primary && !m.alt && !m.shift && key === "c") {
    if (copySelection(d, cx)) { cx.stop_propagation(); cx.notify(); return true; }
  }
  if (primary && !m.alt && !m.shift && key === "a") {
    if (selectAllOnPage(d)) { cx.stop_propagation(); cx.notify(); return true; }
  }
  if (!m.platform && !m.control && !m.alt) {
    if (key === "escape" && clearSelection(d)) {
      cx.stop_propagation(); cx.notify(); return true;
    }
    if (key === "pageup" || key === "arrowleft" || key === "left") {
      if (d.media.page > 1) { goToPage(d, d.media.page - 1, host, cx); cx.stop_propagation(); cx.notify(); return true; }
    }
    if (key === "pagedown" || key === "arrowright" || key === "right") {
      if (d.media.page < d.media.pages) { goToPage(d, d.media.page + 1, host, cx); cx.stop_propagation(); cx.notify(); return true; }
    }
  }
  return false;
}

export function renderToolbar(t, d, current, host) {
  const s = ensureState(d);
  const m = d.media, { page, pages } = m;
  const outlineCount = m.outline?.length ?? 0;
  const labels = mediaZoom.labels(current);
  const btn = (id, label, tip, onClick, options) => host.button(t, `fe-pdf-${id}-${d.n}`, label, tip, onClick, options);
  const zoomBtn = (id, label, tip, name, options) => btn(`zoom-${id}`, label, tip, () => {
    host.enterSide(d.side); host.focusPane(); host.zoomCommand(d, name);
  }, options);

  const toggleSidebar = mode => () => {
    s.sidebarPicked = true;
    s.sidebar = s.sidebar === mode ? null : mode;
    d.thumbY = null;
  };

  const row = h_flex().min_w("100%").flex_none().gap(2).px(6).items_center().justify_center();
  const iconBtn = (id, name, tip, onClick, on) => btn(id, svg(ICON(name)).size(14), tip, onClick, { on });

  // Outline & Pages sidebar switches
  row.child(iconBtn("outline", "contents",
    outlineCount ? `Toggle Table of Contents (${outlineCount})` : "Table of Contents (none detected in this PDF)",
    toggleSidebar("outline"), s.sidebar === "outline"));
  if (m.cache && pages > 1) {
    row.child(iconBtn("thumbs", "pages", "Toggle page thumbnails", toggleSidebar("thumbs"), s.sidebar === "thumbs"));
  }

  // Page stepper
  const pageLabel = current.vw < 460 ? `${page} / ${pages}` : `Page ${page} of ${pages}`;
  row.children(host.pageButtons(t, d, pageLabel, !d.previewJob && page > 1, !d.previewJob && page < pages))
    .child(div().w(1).h(14).mx(3).flex_none().bg(t.border));

  // Select vs Hand tool
  row.child(iconBtn("tool-select", "select", "Select text (double-click word, triple-click line)", () => {
    s.tool = "select";
    host.clearMediaDrag(d);
  }, s.tool === "select"))
    .child(iconBtn("tool-hand", "hand", "Hand tool (drag to pan)", () => {
      s.tool = "hand";
      s.drag = null;
    }, s.tool === "hand"));

  row.child(div().w(1).h(14).mx(3).flex_none().bg(t.border))
    .child(zoomBtn("out", "−", "Zoom out (-)", "zoom-out", { off: current.scale <= current.minScale }))
    .child(zoomBtn("percent", labels.pct, labels.tip, "zoom-fit"))
    .child(zoomBtn("in", "+", "Zoom in (+)", "zoom-in", { off: current.scale >= current.maxScale }))
    .child(zoomBtn("fit", "Fit", "Fit to pane (0)", "zoom-fit", { on: current.mode === "fit" }));
  if (labels.actual) row.child(zoomBtn("actual", labels.actual, labels.actualTip, "zoom-actual", { on: labels.actualOn }));

  return h_flex().id(`fe-zoom-bar-${d.n}`).h(32).flex_none().min_w(0).overflow_x_scroll().items_center()
    .border_b(1).border_color(t.border).bg(t.surface).text_size(12).text_color(t.muted).child(row);
}

function renderOutlineSidebar(t, d, host) {
  const s = ensureState(d), m = d.media;
  const items = m.outline;
  const visible = pdfMeta.visibleOutline(items, s.collapsed);
  const activeId = pdfMeta.activeOutlineId(items, m.page);

  const list = !items
    ? div().p(12).text_size(12).text_color(t.dim).child("Loading contents…")
    : !items.length
      ? div().p(12).text_size(12).text_color(t.dim).child("This PDF has no table of contents.")
      : v_flex().w_full().py(4).children(visible.map(item => {
          const active = item.id === activeId;
          const folded = s.collapsed.has(item.id);
          return h_flex().id(`fe-toc-${d.n}-${item.id}`).w_full().min_h(26).py(3).pr(8)
            .pl(8 + item.depth * 14).gap(4).items_center().cursor_pointer()
            .bg(active ? t.selected : t.surface)
            .hover(el => el.bg(active ? t.selected : t.raised))
            .text_size(12).text_color(active ? t.accent : t.foreground)
            .tooltip(item.page ? `${item.title} (Page ${item.page})` : item.title)
            .on_click((_e, cx) => {
              if (item.page) { goToPage(d, item.page, host, cx); cx.notify(); }
            })
            .child(div().id(`fe-toc-tw-${d.n}-${item.id}`).w(14).h(16).flex_none()
              .flex().items_center().justify_center().text_size(10).text_color(t.dim)
              .when(item.hasChildren, el => el.hover(h => h.text_color(t.foreground))
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  if (s.collapsed.has(item.id)) s.collapsed.delete(item.id);
                  else s.collapsed.add(item.id);
                  cx.notify();
                }))
              .child(item.hasChildren ? (folded ? "▸" : "▾") : ""))
            .child(div().flex_1().min_w(0).truncate().child(item.title))
            .when(item.page !== null, el => el.child(
              div().flex_none().pl(4).text_size(11).text_color(active ? t.accent : t.dim).child(String(item.page))));
        }));

  return v_flex().id(`fe-toc-panel-${d.n}`).w(230).flex_none().min_h(0).bg(t.surface)
    .border_r(1).border_color(t.border)
    .child(h_flex().h(28).flex_none().px(10).items_center().justify_between()
      .border_b(1).border_color(t.border).text_size(11).text_color(t.muted)
      .child("Contents")
      .when(Boolean(items?.length), el => el.child(div().text_color(t.dim).child(`${items.length}`))))
    .child(div().id(`fe-toc-scroll-${d.n}`).flex_1().min_h(0).overflow_y_scrollbar().child(list));
}

function renderThumbSidebar(t, d, current, wanted, host) {
  const m = d.media, { page, pages } = m;
  const height = 120, max = Math.max(0, pages * height - current.vh);
  const offset = mediaZoom.clamp(d.thumbY ?? (page - 0.5) * height - current.vh / 2, 0, max);
  const rail = div().id(`fe-rail-${d.n}`).w(94).flex_none().relative().overflow_hidden().bg(t.surface)
    .border_r(1).border_color(t.border)
    .on_scroll_wheel((e, cx) => {
      cx.stop_propagation();
      d.thumbY = mediaZoom.clamp((d.thumbY ?? offset) - e.delta.y / (settings().zoom || 1), 0, max);
      cx.notify();
    });
  const end = Math.min(pages, Math.ceil((offset + current.vh) / height));
  for (let i = Math.floor(offset / height); i < end; i++) {
    const n = i + 1, tile = m.cache.get(-n), active = n === page;
    wanted.push(-n);
    const scale = tile?.asset && Math.min(70 / tile.width, 88 / tile.height);
    rail.child(v_flex().id(`fe-thumb-${d.n}-${n}`).absolute().left(5).top(i * height - offset + 4)
      .w(83).h(height - 8).items_center().justify_center().gap(2).rounded(5).cursor_pointer()
      .border(1).border_color(active ? t.accent : t.surface).bg(active ? t.selected : t.surface)
      .hover(st => st.border_color(t.accent)).text_color(active ? t.accent : t.muted).text_size(11)
      .on_click((_e, cx) => {
        goToPage(d, n, host, cx);
        cx.notify();
      })
      .child(tile?.asset ? image(tile.asset).w(tile.width * scale).h(tile.height * scale)
        : div().w(60).h(80).bg(t.raised))
      .child(String(n)));
  }
  return rail;
}

export function renderBody(t, d, frame, current, host, cx) {
  const s = ensureState(d), m = d.media;
  ensureOutline(d, host, cx);
  const viewport = host.viewport(d);
  const items = m.cache ? mediaZoom.visiblePages(d, viewport, current) : [{ page: m.page, at: current, top: current.top }];
  const visiblePageNums = items.map(item => item.page);
  const wanted = [...visiblePageNums];
  requestPageText(d, visiblePageNums, host, cx);

  const point = (e, zoom) => e.local_position && { x: e.local_position.x / zoom, y: e.local_position.y / zoom };
  const zoomBy = (e, cx, delta, zoom) => {
    const at = host.mediaLayout(d);
    const next = mediaZoom.zoomAt(at, at.scale * Math.exp(delta), point(e, zoom));
    cx.stop_propagation();
    if (host.sameMediaView(next, at)) return;
    d.pendingScroll = d.flowY = null;
    d.mediaView = next;
    host.clearMediaDrag(d);
    cx.notify();
  };

  const selectMode = s.tool === "select";
  const canvas = frame.relative().overflow_hidden()
    .when(selectMode, el => el.cursor_text())
    .when(!selectMode && host.isMediaDragging(d), el => el.cursor_grabbing())
    .when(!selectMode && !host.isMediaDragging(d) && current.canPan, el => el.cursor_grab())
    .on_pinch((e, cx) => {
      if (e.touch_phase === "ended" || e.touch_phase === "cancelled" || !Number.isFinite(e.delta) || !e.delta) return;
      zoomBy(e, cx, mediaZoom.clamp(e.delta, -0.5, 0.5), settings().zoom || 1);
    })
    .on_scroll_wheel((e, cx) => {
      const zoom = settings().zoom || 1;
      let dx = (e.delta?.x ?? 0) / zoom, dy = (e.delta?.y ?? 0) / zoom;
      if (e.modifiers?.platform || e.modifiers?.control) {
        const delta = e.delta_lines ? mediaZoom.clamp(e.delta_lines.y, -4, 4) * 0.12 : mediaZoom.clamp(dy * 0.004, -0.45, 0.45);
        if (Number.isFinite(delta) && delta !== 0) zoomBy(e, cx, delta, zoom);
        return;
      }
      const at = host.mediaLayout(d);
      if (m.cache && m.pages > 1 && dy && !e.modifiers?.shift) {
        cx.stop_propagation();
        if (!host.isMediaDragging(d) && d.page === m.page) {
          mediaZoom.scrollPages(d, host.viewport(d), dx, dy);
          cx.notify();
        }
        return;
      }
      if (!at.canPan) return;
      cx.stop_propagation();
      if (host.isMediaDragging(d)) return;
      if (e.modifiers?.shift && dx === 0) { dx = dy; dy = 0; }
      if (host.panMedia(d, at, at.panX + dx, at.panY + dy)) cx.notify();
    })
    .on_mouse_down("left", (e, cx) => {
      const changedSide = host.enterSide(d.side);
      host.focusPane();
      host.cancelChromeDrag();
      const zoom = settings().zoom || 1;
      const p = point(e, zoom);

      if (selectMode && p) {
        const at = host.mediaLayout(d);
        const liveItems = m.cache ? mediaZoom.visiblePages(d, host.viewport(d), at) : [{ page: m.page, at, top: at.top }];
        const hit = hitCanvas(d, liveItems, p.x, p.y);
        if (hit && e.click_count === 2) {
          const stream = m.textCache?.get(hit.page);
          const span = pdfMeta.selectWordAt(stream, hit.char);
          if (span) {
            s.selection = pdfMeta.buildSelection({ page: hit.page, char: span.start }, { page: hit.page, char: span.end }, n => m.textCache?.get(n));
            s.drag = null;
          }
        } else if (hit && e.click_count >= 3) {
          const stream = m.textCache?.get(hit.page);
          const span = pdfMeta.selectLineAt(stream, hit.char);
          if (span) {
            s.selection = pdfMeta.buildSelection({ page: hit.page, char: span.start }, { page: hit.page, char: span.end }, n => m.textCache?.get(n));
            s.drag = null;
          }
        } else if (hit) {
          s.drag = { anchor: hit, moved: false, startX: p.x, startY: p.y };
        } else {
          s.selection = null;
          s.drag = null;
        }
        cx.stop_propagation();
        cx.notify();
        return;
      }

      // Hand pan mode
      const at = host.mediaLayout(d);
      if (e.click_count === 2) {
        host.clearMediaDrag(d);
        d.pendingScroll = d.flowY = null;
        d.mediaView = mediaZoom.doubleClick(at, p);
      } else if (e.click_count === 1 && at.canPan) {
        host.startMediaDrag(d, e.position.x, e.position.y, at.panX, at.panY);
      } else {
        if (changedSide) cx.notify();
        return;
      }
      cx.stop_propagation();
      cx.notify();
    })
    .on_window_mouse_move((e, cx) => {
      if (!s.drag) return;
      if (e.pressed_button !== "left") {
        s.drag = null;
        cx.notify();
        return;
      }
      const zoom = settings().zoom || 1;
      const p = point(e, zoom);
      if (!p) return;
      if (!s.drag.moved && Math.hypot(p.x - s.drag.startX, p.y - s.drag.startY) < 3) return;
      s.drag.moved = true;
      const at = host.mediaLayout(d);
      const liveItems = m.cache ? mediaZoom.visiblePages(d, host.viewport(d), at) : [{ page: m.page, at, top: at.top }];
      const focus = hitCanvas(d, liveItems, p.x, p.y);
      if (!focus) return;
      const next = pdfMeta.buildSelection(s.drag.anchor, focus, n => m.textCache?.get(n));
      if (next && (next.text !== s.selection?.text || next.byPage.size !== s.selection?.byPage?.size)) {
        s.selection = next;
        cx.notify();
      }
    })
    .on_window_mouse_up("left", (_e, cx) => {
      if (!s.drag) return;
      const wasMoved = s.drag.moved;
      s.drag = null;
      if (!wasMoved && s.selection) {
        s.selection = null;
        cx.notify();
      }
    });

  // Render visible pages + text selection highlight overlay rectangles.
  const selBg = tint(t.accent, "44");
  for (const item of items) {
    const tile = m.cache ? m.cache.get(item.page) : m;
    const at = item.at;
    const rects = s.selection?.byPage?.get(item.page) ?? null;
    const box = div().absolute().left(at.left).top(item.top).w(at.width).h(at.height).flex_none();
    if (tile?.asset) {
      const inner = div().relative().size_full().child(image(tile.asset).w(at.width).h(at.height));
      if (rects?.length) {
        for (const r of rects) {
          inner.child(div().absolute()
            .left(r.x0 * at.width)
            .top(r.y0 * at.height)
            .w(Math.max(2, (r.x1 - r.x0) * at.width))
            .h(Math.max(2, (r.y1 - r.y0) * at.height))
            .rounded(2).bg(selBg));
        }
      }
      box.child(inner);
    } else {
      box.bg(t.raised).flex().items_center().justify_center().text_color(t.muted)
        .child(tile?.failed ? "Page unavailable" : String(item.page));
    }
    canvas.child(box);
  }

  const row = h_flex().flex_1().min_h(0).min_w(0).items_stretch();
  if (s.sidebar === "outline") {
    row.child(renderOutlineSidebar(t, d, host));
  } else if (s.sidebar === "thumbs" && m.cache && m.pages > 1) {
    row.child(renderThumbSidebar(t, d, current, wanted, host));
  }
  if (m.cache) requestPages(d, wanted, host, cx);
  return row.child(canvas);
}

export function statusItems(d) {
  const s = d?.pdf;
  const out = [];
  if (s?.selection?.text) {
    const chars = Array.from(s.selection.text).length;
    out.push([`Selected ${chars.toLocaleString()} ${chars === 1 ? "char" : "chars"}`, "Press Cmd+C to copy"]);
  } else if (d?.media?.pages) {
    out.push([s?.tool === "hand" ? "Hand tool" : "Select text", "Drag on page to select text, Cmd+C to copy"]);
  }
  return out;
}
