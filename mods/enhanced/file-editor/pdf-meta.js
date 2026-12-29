// Pure PDF metadata, outline (TOC) tree, text bounding-box parsing, and mouse text
// selection math. Zero Herdr/GPUI dependencies so everything runs directly under `node --test`.

const CJK = /[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const NARROW = /^[\s.,;:!?'`"|ilI1()[\]{}\-/\\]$/;

function unescapeXml(s) {
  if (!s || !s.includes("&")) return s ?? "";
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, code) => {
    const low = code.toLowerCase();
    if (low === "amp") return "&";
    if (low === "lt") return "<";
    if (low === "gt") return ">";
    if (low === "quot") return '"';
    if (low === "apos") return "'";
    if (low.startsWith("#x")) return String.fromCodePoint(parseInt(low.slice(2), 16));
    if (low.startsWith("#")) return String.fromCodePoint(parseInt(low.slice(1), 10));
    return m;
  });
}

function charWeight(ch) {
  if (CJK.test(ch)) return 2;
  if (NARROW.test(ch)) return 0.55;
  return 1;
}

const isCjkChar = ch => Boolean(ch && CJK.test(ch));

// Parse `pdftotext -bbox-layout` (or `-bbox`) XHTML output for one page into normalized [0..1]
// top-left coordinates grouped by reading-order lines and words.
export function parseBboxLayout(xml) {
  if (!xml) return { width: 0, height: 0, lines: [] };
  const pageMatch = /<page\b[^>]*width="([^"]+)"[^>]*height="([^"]+)"/i.exec(xml);
  const width = Number(pageMatch?.[1]) || 0;
  const height = Number(pageMatch?.[2]) || 0;
  if (!(width > 0 && height > 0)) return { width: 0, height: 0, lines: [] };

  const clamp01 = v => Math.max(0, Math.min(1, v));
  const lines = [];
  const lineRe = /<line\b([^>]*)>([\s\S]*?)<\/line>/gi;
  const wordRe = /<word\b[^>]*xMin="([^"]+)"[^>]*yMin="([^"]+)"[^>]*xMax="([^"]+)"[^>]*yMax="([^"]+)"[^>]*>([\s\S]*?)<\/word>/gi;
  const attr = (attrs, name) => {
    const m = new RegExp(`\\b${name}="([^"]+)"`, "i").exec(attrs);
    return Number(m?.[1]);
  };

  let lm;
  while ((lm = lineRe.exec(xml))) {
    const words = [];
    wordRe.lastIndex = 0;
    let wm;
    while ((wm = wordRe.exec(lm[2]))) {
      const text = unescapeXml(wm[5]);
      if (!text) continue;
      const x0 = clamp01(Number(wm[1]) / width);
      const y0 = clamp01(Number(wm[2]) / height);
      const x1 = clamp01(Number(wm[3]) / width);
      const y1 = clamp01(Number(wm[4]) / height);
      if (x1 <= x0 || y1 <= y0) continue;
      words.push({ text, x0, y0, x1, y1 });
    }
    if (!words.length) continue;
    const lx0 = Number.isFinite(attr(lm[1], "xMin")) ? clamp01(attr(lm[1], "xMin") / width) : Math.min(...words.map(w => w.x0));
    const ly0 = Number.isFinite(attr(lm[1], "yMin")) ? clamp01(attr(lm[1], "yMin") / height) : Math.min(...words.map(w => w.y0));
    const lx1 = Number.isFinite(attr(lm[1], "xMax")) ? clamp01(attr(lm[1], "xMax") / width) : Math.max(...words.map(w => w.x1));
    const ly1 = Number.isFinite(attr(lm[1], "yMax")) ? clamp01(attr(lm[1], "yMax") / height) : Math.max(...words.map(w => w.y1));
    lines.push({ x0: lx0, y0: ly0, x1: lx1, y1: ly1, words });
  }

  // Fallback for `-bbox` output that omits <line> wrappers: group <word> elements by y overlap.
  if (!lines.length) {
    wordRe.lastIndex = 0;
    let wm;
    while ((wm = wordRe.exec(xml))) {
      const text = unescapeXml(wm[5]);
      if (!text) continue;
      const w = {
        text,
        x0: clamp01(Number(wm[1]) / width),
        y0: clamp01(Number(wm[2]) / height),
        x1: clamp01(Number(wm[3]) / width),
        y1: clamp01(Number(wm[4]) / height),
      };
      if (w.x1 <= w.x0 || w.y1 <= w.y0) continue;
      const prev = lines[lines.length - 1];
      const midY = (w.y0 + w.y1) / 2;
      if (prev && midY >= prev.y0 && midY <= prev.y1) {
        prev.words.push(w);
        prev.x0 = Math.min(prev.x0, w.x0);
        prev.y0 = Math.min(prev.y0, w.y0);
        prev.x1 = Math.max(prev.x1, w.x1);
        prev.y1 = Math.max(prev.y1, w.y1);
      } else {
        lines.push({ x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1, words: [w] });
      }
    }
  }

  return { width, height, lines };
}

// Build a reading-order character stream with per-character normalized boxes.
// Multi-character words (including continuous CJK runs from Poppler) are subdivided
// proportionally by visual glyph weight so drag selection works at character precision.
export function buildCharStream(layout) {
  const chars = [];
  const lines = [];
  let wordId = 0;
  for (let li = 0; li < (layout?.lines?.length ?? 0); li++) {
    const line = layout.lines[li];
    const startChar = chars.length;
    for (let wi = 0; wi < line.words.length; wi++) {
      const w = line.words[wi];
      const glyphs = Array.from(w.text);
      if (!glyphs.length) continue;
      const weights = glyphs.map(charWeight);
      const total = weights.reduce((s, v) => s + v, 0) || 1;
      const span = w.x1 - w.x0;
      let acc = 0;
      const curWordId = wordId++;
      for (let gi = 0; gi < glyphs.length; gi++) {
        const x0 = w.x0 + (acc / total) * span;
        acc += weights[gi];
        const x1 = gi === glyphs.length - 1 ? w.x1 : w.x0 + (acc / total) * span;
        chars.push({
          ch: glyphs[gi],
          x0, y0: w.y0, x1, y1: w.y1,
          line: li,
          word: curWordId,
          wordStart: gi === 0,
          wordEnd: gi === glyphs.length - 1,
        });
      }
    }
    if (chars.length > startChar) {
      lines.push({
        line: li,
        x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1,
        start: startChar,
        end: chars.length - 1,
      });
    }
  }
  return { width: layout?.width ?? 0, height: layout?.height ?? 0, chars, lines };
}

// Find the closest character index in `stream` for a normalized page point (nx, ny).
export function hitTestChar(stream, nx, ny) {
  if (!stream?.chars?.length) return -1;
  const { chars, lines } = stream;

  // Pick the best line: prefer a line whose vertical band contains ny (closest horizontally on
  // ties for multi-column pages), otherwise the nearest line vertically (then horizontally).
  let bestLine = null, bestScore = Infinity;
  for (const l of lines) {
    const dy = ny < l.y0 ? l.y0 - ny : ny > l.y1 ? ny - l.y1 : 0;
    const dx = nx < l.x0 ? l.x0 - nx : nx > l.x1 ? nx - l.x1 : 0;
    // Vertical distance weighs much heavier than horizontal distance so dragging across lines
    // follows reading flow cleanly, while two-column layouts distinguish left vs right columns.
    const score = dy * 8 + dx + (dy === 0 && dx === 0 ? -1 : 0);
    if (score < bestScore) { bestScore = score; bestLine = l; }
  }
  if (!bestLine) return -1;

  // Within the chosen line, find the character closest to nx.
  if (nx <= chars[bestLine.start].x0) return bestLine.start;
  if (nx >= chars[bestLine.end].x1) return bestLine.end;
  let bestIdx = bestLine.start, bestDist = Infinity;
  for (let i = bestLine.start; i <= bestLine.end; i++) {
    const c = chars[i];
    if (nx >= c.x0 && nx <= c.x1) return i;
    const mid = (c.x0 + c.x1) / 2;
    const dist = Math.abs(nx - mid);
    if (dist < bestDist) { bestDist = dist; bestIdx = i; }
  }
  return bestIdx;
}

// Join characters in [start..end] into clean copyable text and merged per-line highlight rects.
export function selectRange(stream, a, b) {
  if (!stream?.chars?.length || a < 0 || b < 0) return { start: -1, end: -1, text: "", rects: [] };
  const last = stream.chars.length - 1;
  const start = Math.max(0, Math.min(last, Math.min(a, b)));
  const end = Math.max(0, Math.min(last, Math.max(a, b)));
  const chars = stream.chars;

  const parts = [];
  const rects = [];
  let curRect = null;
  let prev = null;

  for (let i = start; i <= end; i++) {
    const c = chars[i];
    if (prev) {
      if (c.line !== prev.line) {
        parts.push("\n");
      } else if (c.word !== prev.word) {
        // Insert a space between distinct words unless both sides are CJK characters with tight gap.
        const gap = c.x0 - prev.x1;
        const h = Math.max(0.004, (prev.y1 - prev.y0 + c.y1 - c.y0) / 2);
        const bothCjk = isCjkChar(prev.ch) && isCjkChar(c.ch);
        if (!bothCjk || gap > h * 0.55) parts.push(" ");
      }
    }
    parts.push(c.ch);

    if (curRect && curRect.line === c.line) {
      curRect.x0 = Math.min(curRect.x0, c.x0);
      curRect.y0 = Math.min(curRect.y0, c.y0);
      curRect.x1 = Math.max(curRect.x1, c.x1);
      curRect.y1 = Math.max(curRect.y1, c.y1);
    } else {
      curRect = { line: c.line, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
      rects.push(curRect);
    }
    prev = c;
  }

  return {
    start,
    end,
    text: parts.join(""),
    rects: rects.map(({ x0, y0, x1, y1 }) => ({ x0, y0, x1, y1 })),
  };
}

// Double-click word selection.
export function selectWordAt(stream, idx) {
  if (!stream?.chars?.length || idx < 0 || idx >= stream.chars.length) return null;
  const wordId = stream.chars[idx].word;
  let start = idx, end = idx;
  while (start > 0 && stream.chars[start - 1].word === wordId) start--;
  while (end + 1 < stream.chars.length && stream.chars[end + 1].word === wordId) end++;
  return { start, end };
}

// Triple-click line selection.
export function selectLineAt(stream, idx) {
  if (!stream?.chars?.length || idx < 0 || idx >= stream.chars.length) return null;
  const lineId = stream.chars[idx].line;
  const found = stream.lines.find(l => l.line === lineId);
  return found ? { start: found.start, end: found.end } : { start: idx, end: idx };
}

// Build a single- or multi-page selection from endpoints { page, char } using page streams.
export function buildSelection(anchor, focus, getStream) {
  if (!anchor || !focus || anchor.char < 0 || focus.char < 0) return null;
  const forward = anchor.page < focus.page || (anchor.page === focus.page && anchor.char <= focus.char);
  const from = forward ? anchor : focus;
  const to = forward ? focus : anchor;
  const byPage = new Map();
  const texts = [];

  for (let p = from.page; p <= to.page; p++) {
    const stream = getStream(p);
    if (!stream?.chars?.length) continue;
    const start = p === from.page ? from.char : 0;
    const end = p === to.page ? to.char : stream.chars.length - 1;
    const res = selectRange(stream, start, end);
    if (res.rects.length) byPage.set(p, res.rects);
    if (res.text) texts.push(res.text);
  }
  const text = texts.join("\n\n");
  if (!text && !byPage.size) return null;
  return { anchor, focus, from, to, text, byPage };
}

// Normalize outline entries into stable indexed items with `id`, `title`, `page`, `depth`, `hasChildren`.
export function normalizeOutline(raw) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const title = String(item?.title ?? "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const page = Number.isInteger(item?.page) && item.page > 0 ? item.page : null;
    const depth = Math.max(0, Math.min(8, Math.floor(Number(item?.depth) || 0)));
    items.push({ id: items.length, title, page, depth, hasChildren: false });
  }
  for (let i = 0; i + 1 < items.length; i++) {
    if (items[i + 1].depth > items[i].depth) items[i].hasChildren = true;
  }
  return items;
}

// Parse `mutool show <file> outline` text as a non-macOS fallback.
export function parseMutoolOutline(text) {
  if (!text) return [];
  const raw = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const indent = /^\t*/.exec(line)?.[0]?.length ?? 0;
    const m = /"((?:\\.|[^"\\])*)"\s*#page=(\d+)/.exec(line);
    if (!m) continue;
    const title = m[1].replace(/\\(["\\])/g, "$1");
    raw.push({ title, page: Number(m[2]), depth: indent });
  }
  return normalizeOutline(raw);
}

// Filter outline items according to a Set of collapsed item IDs.
export function visibleOutline(items, collapsed) {
  if (!items?.length) return [];
  if (!collapsed?.size) return items;
  const out = [];
  let skipAbove = null;
  for (const item of items) {
    if (skipAbove !== null) {
      if (item.depth > skipAbove) continue;
      skipAbove = null;
    }
    out.push(item);
    if (item.hasChildren && collapsed.has(item.id)) skipAbove = item.depth;
  }
  return out;
}

// Return the id of the outline section covering `currentPage` (last item with page <= currentPage).
export function activeOutlineId(items, currentPage) {
  if (!items?.length || !(currentPage > 0)) return null;
  let active = null;
  for (const item of items) {
    if (item.page !== null && item.page <= currentPage) active = item.id;
  }
  return active;
}

// Bounded LRU cache for recently closed PDFs so reopening unchanged files is instant.
// Ownership of staged directories transfers cleanly: stash() returns evicted/replaced entries
// to discard, take() transfers ownership back to the reopened tab, and clear() drains all.
export class RecentCache {
  constructor(limit = 3) {
    this.limit = Math.max(1, Math.floor(Number(limit) || 3));
    this.map = new Map();
  }

  get size() { return this.map.size; }

  stash(key, entry) {
    const evicted = [];
    if (this.map.has(key)) {
      const prev = this.map.get(key);
      this.map.delete(key);
      if (prev && prev !== entry) evicted.push(prev);
    }
    this.map.set(key, entry);
    while (this.map.size > this.limit) {
      const oldestKey = this.map.keys().next().value;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) evicted.push(oldest);
    }
    return evicted;
  }

  take(key) {
    if (!this.map.has(key)) return null;
    const entry = this.map.get(key);
    this.map.delete(key);
    return entry;
  }

  removeMatching(predicate) {
    const removed = [];
    for (const [key, entry] of this.map) {
      if (predicate(key, entry)) {
        this.map.delete(key);
        removed.push(entry);
      }
    }
    return removed;
  }

  clear() {
    const all = Array.from(this.map.values());
    this.map.clear();
    return all;
  }
}
