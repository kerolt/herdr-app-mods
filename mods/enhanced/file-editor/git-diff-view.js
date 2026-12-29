// Unified Git Diff tab view inside file-editor:
// Renders working-tree (unstaged/staged/untracked), commit, compare, branch, stash, and
// single-file history diffs right as tabs in file-editor — just like VS Code.
// Supports Split (side-by-side) & Unified modes, Whole-file context, word-level inline diff
// highlights, syntax highlighting, expandable context gaps, and Stage/Unstage Hunk.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, readTextFile, settings, setShared, notify, appHome } from "herdr";
import { mkdir, unlink, writeFile } from "fs/promises";
import { needsGit, sh } from "./sh.js";
import * as gutter from "./gutter.js";
import * as core from "./git-diff-core.js";

const READ = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const DIFF_BASE = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
const PATCH_BASE = [...DIFF_BASE, "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "--line-prefix=", "--submodule=short"];
const INDEX_CHANGED = "git-panel.index-changed";
const CONTEXT = 3, WHOLE = 100000;
const SPLIT_MIN_WIDTH = 780;
const WORD_BUDGET = 6000000;
const COLOR_BUDGET = 24000;
const READ_CONTEXT = `git cat-file blob "$1" | LC_ALL=C awk -v first="$2" -v last="$3" 'NR >= first {print substr($0, 1, 8004)} NR == last {exit}'`;
const APPLY = 'patch=$1; shift; printf "%s" "$patch" | git -c apply.ignoreWhitespace=no apply --cached --whitespace=nowarn "$@" -';
const APPLY_FILE = 'f=$1; shift; git -c apply.ignoreWhitespace=no apply --cached --whitespace=nowarn "$@" - < "$f"';

const tint = (color, alpha) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + alpha : color);
const hard = text => text.replace(/ /g, "\u00a0");
const textSize = () => Number(settings()?.font_size) || 13;
const rowHeight = (zoom, size) => Math.round(size * 1.54 * zoom) / zoom;
const charWidth = size => size * 0.61;
const lineKey = line => (line.pair == null ? line.text : `${line.text}\0${line.pair}`);
const patchArgs = (range, context, path) => [...PATCH_BASE, `-U${context}`, ...range, "--", path];
const renamedArgs = (range, context, from, path) => [...PATCH_BASE.filter(a => a !== "--no-renames"), "-M", `-U${context}`, ...range, "--", from, path];

export const diffTabId = core.diffTabId;
export const diffTabLabel = core.diffTabLabel;

const emptyTreeCache = new Map();
async function emptyTree(req) {
  const key = `${req.on ?? ""}|${req.root}`;
  if (emptyTreeCache.has(key)) return emptyTreeCache.get(key);
  const r = await exec("git", [...READ, "hash-object", "-t", "tree", "/dev/null"], { cwd: req.root, on: req.on, timeout: 10000 });
  const tree = r.code === 0 ? r.stdout.trim() : "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  emptyTreeCache.set(key, tree);
  return tree;
}

function gitRun(req, args, timeout = 15000) {
  return exec("git", [...READ, ...args], { cwd: req.root, on: req.on, timeout });
}

export function createState(req) {
  return {
    req,
    mode: "auto", // "auto" | "split" | "unified"
    whole: false,
    loading: true,
    error: null,
    actionError: null,
    doc: null,
    files: null,
    fileIdx: 0,
    activePath: req.path ?? req.source?.path ?? null,
    activeGroup: req.group ?? null,
    history: null, // { steps, idx }
    scroll: VirtualListScrollHandle.new(),
    splitScroll: ScrollHandle.new(),
    gapBusy: null,
    hunkBusy: null,
    turn: 0,
    rawKey: null,
    visualCache: null,
  };
}

export function releaseState(d) {
  const gd = d?.gitDiff;
  if (!gd) return;
  gd.scroll?.release();
  gd.splitScroll?.release();
}

function effectiveMode(gd, width) {
  if (gd.doc?.oneSided) return "unified";
  if (gd.mode === "split" || gd.mode === "unified") return gd.mode;
  return (width || 0) >= SPLIT_MIN_WIDTH ? "split" : "unified";
}

function styleDoc(doc) {
  let spent = 0;
  for (const row of doc.unified) {
    if (typeof row.text !== "string" || doc.styles.has(lineKey(row))) continue;
    let marks = null, colors = [];
    if (row.pair != null) {
      spent += Math.min(row.text.length, 600) * Math.min(row.pair.length, 600);
      if (spent <= WORD_BUDGET) marks = core.wordDiff(row.text, row.pair);
    }
    if (doc.lang && row.text.length <= 400 && row.text.length <= doc.colorLeft) {
      doc.colorLeft -= row.text.length;
      colors = gutter.spans(row.text, doc.lang);
    }
    const matches = marks?.map(([start, end]) => ({ start, end, active: true })) ?? null;
    doc.styles.set(lineKey(row), gutter.colorPieces(row.text, matches, colors));
  }
}

function rebuildDocRows(doc) {
  doc.unified = core.unifiedRows(doc, doc.expanded);
  doc.split = core.splitRows(doc, doc.expanded);
  doc.widest = doc.baseWidth;
  for (const lines of doc.expanded.values()) {
    for (const line of lines) doc.widest = Math.max(doc.widest, gutter.measureWidth(line));
  }
  styleDoc(doc);
}

// Load (or silently refresh) the diff content for a diff tab `d`.
export function refreshDiff(d, host, cx, fresh = false) {
  const gd = d?.gitDiff;
  if (!gd) return;
  const req = gd.req, s = req.source ?? { kind: "work" };
  const turn = ++gd.turn;
  if (fresh || !gd.doc) {
    gd.loading = true;
    gd.error = null;
    gd.actionError = null;
  }
  cx.spawn(async cx => {
    try {
      let path = gd.activePath;
      let group = gd.activeGroup;
      let fromRef = null, toRef = null, stepFrom = null;
      let isUntracked = false, mark = "M";

      // 1. Resolve history commits or multi-file lists if needed
      if (s.kind === "history") {
        const target = s.path;
        if (!gd.history) {
          const log = await gitRun(req, ["log", "--format=%x1e%H%x00%P%x00%an%x00%at%x00%s%x00", "--name-status", "-z", "--follow", "-n", "80", "--", target]);
          if (!host.hasDoc(d) || gd.turn !== turn) return;
          if (log.code !== 0) throw new Error(log.stderr.trim() || "git log failed");
          const steps = core.parseHistoryLog(log.stdout);
          let idx = s.at ? steps.findIndex(st => st.sha === s.at) : 0;
          if (idx < 0) idx = 0;
          gd.history = { steps, idx };
        }
        const curStep = gd.history.steps[gd.history.idx];
        if (!curStep) {
          gd.doc = { hunks: [], unified: [], split: [], counts: { add: 0, del: 0 }, note: "No commits found for this file.", expanded: new Map(), styles: new Map(), widest: 0 };
          gd.loading = false;
          cx.notify();
          return;
        }
        path = curStep.path;
        gd.activePath = path;
        mark = curStep.mark;
        stepFrom = curStep.from;
        fromRef = curStep.parent ?? await emptyTree(req);
        toRef = curStep.sha;
      } else if (s.kind === "branch") {
        const mb = await gitRun(req, ["merge-base", s.base, s.branch]);
        fromRef = mb.code === 0 && mb.stdout.trim() ? mb.stdout.trim() : s.base;
        toRef = s.branch;
        if (!gd.files) {
          const names = await gitRun(req, [...DIFF_BASE, "--name-status", "-z", fromRef, toRef]);
          if (!host.hasDoc(d) || gd.turn !== turn) return;
          gd.files = names.code === 0 ? core.parseNameStatus(names.stdout) : [];
          if (!path && gd.files.length) {
            gd.fileIdx = 0;
            path = gd.files[0].path;
            gd.activePath = path;
          } else if (path) {
            const idx = gd.files.findIndex(f => f.path === path);
            if (idx >= 0) gd.fileIdx = idx;
          }
        }
        if (gd.files?.[gd.fileIdx]) mark = gd.files[gd.fileIdx].mark;
      } else if (s.kind === "commit") {
        fromRef = s.parent ?? await emptyTree(req);
        toRef = s.sha;
      } else if (s.kind === "compare") {
        fromRef = s.from;
        toRef = s.to;
      } else if (s.kind === "stash") {
        if (group === "untracked") {
          isUntracked = true;
          mark = "U";
        } else {
          fromRef = `${s.sha}^1`;
          toRef = s.sha;
        }
      }

      if (!path) {
        gd.doc = { hunks: [], unified: [], split: [], counts: { add: 0, del: 0 }, note: "No changed files to display.", expanded: new Map(), styles: new Map(), widest: 0 };
        gd.loading = false;
        cx.notify();
        return;
      }

      // 2. Fetch diff text for `path`
      const context = gd.whole ? WHOLE : CONTEXT;
      const editable = s.kind === "work" && !gd.whole;
      let raw = "", parsed;

      if (s.kind === "stash" && isUntracked) {
        const r = await gitRun(req, ["show", `${s.sha}^3:${path}`]);
        if (!host.hasDoc(d) || gd.turn !== turn) return;
        raw = r.stdout;
        parsed = r.code !== 0 ? { note: "Could not read untracked stash file." }
          : raw.includes("\0") ? { binary: true, hunks: [] }
          : core.addedDiff(raw);
      } else if (s.kind === "work") {
        // Check if file is untracked (only when not viewing staged)
        if (group !== "staged") {
          const unt = await gitRun(req, ["ls-files", "--others", "--exclude-standard", "--", path]);
          if (!host.hasDoc(d) || gd.turn !== turn) return;
          if (unt.code === 0 && unt.stdout.trim()) isUntracked = true;
        }
        if (isUntracked) {
          mark = "U";
          const txt = await readTextFile(`${req.root}/${path}`, { on: req.on });
          if (!host.hasDoc(d) || gd.turn !== turn) return;
          raw = txt ?? "";
          parsed = txt === null ? { note: "This file is no longer on disk or is too large." }
            : txt.includes("\0") ? { binary: true, hunks: [] }
            : core.addedDiff(txt);
        } else {
          const staged = group === "staged";
          let r = await gitRun(req, patchArgs(staged ? ["--cached"] : [], context, path));
          if (!host.hasDoc(d) || gd.turn !== turn) return;
          if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
          // If requested without explicit group and unstaged is empty, check staged too.
          if (!r.stdout && !group) {
            const r2 = await gitRun(req, patchArgs(["--cached"], context, path));
            if (!host.hasDoc(d) || gd.turn !== turn) return;
            if (r2.code === 0 && r2.stdout) { r = r2; group = "staged"; gd.activeGroup = "staged"; }
          }
          raw = r.stdout;
          parsed = core.parseDiff(raw, editable);
          if (parsed.conflict) parsed = { note: "This file has merge conflicts. Click Open File to resolve them." };
        }
      } else {
        const range = [fromRef, toRef];
        let r = stepFrom ? await gitRun(req, renamedArgs(range, context, stepFrom, path)) : null;
        if (!r || r.code !== 0 || !r.stdout) r = await gitRun(req, patchArgs(range, context, path));
        if (!host.hasDoc(d) || gd.turn !== turn) return;
        if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
        raw = r.stdout;
        parsed = core.parseDiff(raw, false);
      }

      if (!host.hasDoc(d) || gd.turn !== turn) return;
      const rawKey = `${path}|${group ?? ""}|${gd.whole}|${raw.length}|${raw.slice(0, 200)}|${raw.slice(-200)}`;
      if (!fresh && gd.doc && gd.rawKey === rawKey) {
        gd.loading = false;
        return;
      }
      gd.rawKey = rawKey;
      const hunks = parsed.hunks ?? [];
      const counts = core.diffCounts(parsed);
      const doc = {
        hunks,
        counts,
        binary: Boolean(parsed.binary),
        cut: Boolean(parsed.cut),
        note: parsed.note ?? null,
        oldBlob: parsed.oldBlob ?? null,
        expanded: new Map(),
        baseWidth: core.widestLine({ hunks }),
        widest: 0,
        styles: new Map(),
        oneSided: isUntracked || mark === "A" || mark === "D" || mark === "U",
        lang: gutter.language(path),
        colorLeft: COLOR_BUDGET,
        unified: [],
        split: [],
      };
      const patches = editable && !isUntracked ? hunks.map((_, i) => core.hunkPatch(parsed, i)) : [];
      if (patches.some(Boolean)) doc.stage = { patches, raw, staged: group === "staged" };
      rebuildDocRows(doc);
      gd.doc = doc;
      gd.visualCache = null;
      gd.loading = false;
      gd.error = null;
      if (fresh) {
        gd.scroll.scroll_to_item(0);
        gd.splitScroll.scroll_to_item(0);
      }
      cx.notify();
    } catch (e) {
      if (!host.hasDoc(d) || gd.turn !== turn) return;
      gd.error = String(e?.message ?? e);
      gd.loading = false;
      cx.notify();
    }
  });
}

function expandGap(d, row, host, cx) {
  const gd = d.gitDiff, doc = gd?.doc;
  if (!doc?.oldBlob || gd.gapBusy) return;
  gd.actionError = null;
  const finish = () => {
    rebuildDocRows(doc);
    gd.visualCache = null;
    cx.notify();
  };
  if (row.action === "hide") { doc.expanded.delete(row.hunk); finish(); return; }
  const visible = doc.expanded.get(row.hunk) ?? [];
  const used = [...doc.expanded.values()].reduce((s, l) => s + l.length, 0);
  const count = Math.min(row.count - visible.length, core.GAP_LINES, core.EXPANDED_LINES - used);
  if (count <= 0) { gd.actionError = "Collapse an expanded gap first."; cx.notify(); return; }
  const last = row.old + row.count - visible.length - 1, first = last - count + 1;
  gd.gapBusy = row.hunk;
  cx.notify();
  cx.spawn(async cx => {
    try {
      const r = await sh(["-c", READ_CONTEXT, "git-diff-context", doc.oldBlob, String(first), String(last)], { cwd: gd.req.root, on: gd.req.on });
      const lines = r.stdout.replace(/\n$/, "").split("\n");
      if (r.code !== 0 || lines.length !== count) throw new Error("Could not read context lines from Git.");
      if (!host.hasDoc(d) || gd.doc !== doc) return;
      doc.expanded.set(row.hunk, [...lines.map(l => core.showLine(l.replace(/\r$/, ""))), ...visible]);
      finish();
    } catch (e) {
      if (host.hasDoc(d) && gd.doc === doc) gd.actionError = String(e?.message ?? e);
    } finally {
      gd.gapBusy = null;
      cx.notify();
    }
  });
}

function stageHunk(d, hunkIdx, host, cx) {
  const gd = d.gitDiff, doc = gd?.doc, stage = doc?.stage, patch = stage?.patches?.[hunkIdx];
  if (!patch || gd.hunkBusy || gd.whole || gd.req.source?.kind !== "work") return;
  const staged = stage.staged;
  gd.actionError = null;
  gd.hunkBusy = hunkIdx;
  cx.notify();
  cx.spawn(async cx => {
    try {
      const now = await gitRun(gd.req, patchArgs(staged ? ["--cached"] : [], CONTEXT, gd.activePath));
      if (now.code !== 0 || now.stdout !== stage.raw) throw new Error("The file changed. Refreshing diff.");
      const reverse = staged ? ["--reverse"] : [];
      let r;
      if (needsGit(gd.req.on)) {
        const dir = `${appHome()}/data/file-editor-diff`, file = `${dir}/hunk-${Date.now().toString(36)}.patch`;
        await mkdir(dir, { recursive: true });
        await writeFile(file, patch);
        try { r = await sh(["-c", APPLY_FILE, "git-diff-apply", file, ...reverse], { cwd: gd.req.root, on: gd.req.on }); }
        finally { await unlink(file).catch(() => {}); }
      } else {
        r = await sh(["-c", APPLY, "git-diff-apply", patch, ...reverse], { cwd: gd.req.root, on: gd.req.on });
      }
      if (r.code !== 0) throw new Error(r.stderr.trim() || "Git could not apply this hunk.");
      setShared(INDEX_CHANGED, { root: gd.req.root, on: gd.req.on ?? null, at: Date.now() });
      notify({ title: staged ? "Unstaged hunk" : "Staged hunk", level: "info" });
    } catch (e) {
      if (host.hasDoc(d) && gd.doc === doc) gd.actionError = String(e?.message ?? e);
    } finally {
      gd.hunkBusy = null;
      if (host.hasDoc(d)) refreshDiff(d, host, cx, false);
      cx.notify();
    }
  });
}

function buildVisualRows(doc, split, wrap, columns) {
  const source = split ? doc.split : doc.unified;
  const rows = [];
  for (let i = 0; i < source.length; i++) {
    const r = source[i];
    if (r.kind === "gap" || r.kind === "hunk") {
      rows.push({ ...r, sourceIndex: i });
      continue;
    }
    if (!wrap) {
      rows.push({ ...r, sourceIndex: i, part: 0, ends: null });
      continue;
    }
    if (split) {
      const le = r.left ? gutter.wrapEnds(r.left.text, columns) : null;
      const re = r.right ? (r.right.text === r.left?.text ? le : gutter.wrapEnds(r.right.text, columns)) : null;
      const count = Math.max(le?.length ?? 1, re?.length ?? 1);
      for (let p = 0; p < count; p++) {
        rows.push({ ...r, sourceIndex: i, part: p, ends: [le, re] });
      }
    } else {
      const ends = gutter.wrapEnds(r.text, columns);
      const count = ends?.length ?? 1;
      for (let p = 0; p < count; p++) {
        rows.push({ ...r, sourceIndex: i, part: p, ends });
      }
    }
  }
  return rows;
}

export function handleKey(d, e, host, cx) {
  const gd = d?.gitDiff;
  if (!gd) return false;
  const m = e.modifiers ?? {};
  if (m.platform || m.control || m.alt) return false;
  const key = (e.key || "").toLowerCase();
  if (key === "s") {
    const cur = effectiveMode(gd, d.side?.viewWidth);
    gd.mode = cur === "split" ? "unified" : "split";
    gd.visualCache = null;
    cx.stop_propagation(); cx.notify(); return true;
  }
  if (key === "w") {
    gd.whole = !gd.whole;
    refreshDiff(d, host, cx, false);
    cx.stop_propagation(); cx.notify(); return true;
  }
  if (key === "o" && gd.activePath) {
    host.openFile(`${gd.req.root}/${gd.activePath}`, gd.req.on ?? null, cx);
    cx.stop_propagation(); cx.notify(); return true;
  }
  if ((key === "j" || key === "k") && gd.history?.steps?.length > 1) {
    const delta = key === "j" ? 1 : -1;
    const next = Math.max(0, Math.min(gd.history.steps.length - 1, gd.history.idx + delta));
    if (next !== gd.history.idx) {
      gd.history.idx = next;
      refreshDiff(d, host, cx, true);
      cx.stop_propagation(); cx.notify(); return true;
    }
  }
  if ((key === "j" || key === "k") && gd.files?.length > 1) {
    const delta = key === "j" ? 1 : -1;
    const next = (gd.fileIdx + delta + gd.files.length) % gd.files.length;
    gd.fileIdx = next;
    gd.activePath = gd.files[next].path;
    refreshDiff(d, host, cx, true);
    cx.stop_propagation(); cx.notify(); return true;
  }
  return false;
}

export function renderView(t, side, d, host, cx) {
  const gd = d.gitDiff, req = gd.req, s = req.source ?? { kind: "work" };
  const doc = gd.doc;
  const zoom = settings().zoom || 1;
  const size = textSize();
  const rowH = rowHeight(zoom, size);
  const numW = Math.round(size * (42 / 12));
  const signW = 16;
  const viewW = side.viewWidth > 0 ? side.viewWidth : 800;
  const isSplit = effectiveMode(gd, viewW) === "split";
  const btn = (id, label, tip, action, o) => host.button(t, `fe-gd-${id}-${d.n}`, label, tip, action, o);

  // Sub-header bar: source context, +/- stats, Split/Unified, Whole, Open File
  const sourceBadge = s.kind === "work" ? (gd.activeGroup === "staged" ? "Staged" : "Working Tree")
    : s.kind === "commit" ? `${core.shortSha(s.sha)} · ${s.title ?? ""}`
    : s.kind === "compare" ? (s.title ?? `${core.shortSha(s.from)} → ${core.shortSha(s.to)}`)
    : s.kind === "branch" ? `${s.branch} vs ${s.base}`
    : s.kind === "stash" ? (s.title ?? "Stash")
    : s.kind === "history" && gd.history?.steps?.[gd.history.idx]
      ? (() => {
          const st = gd.history.steps[gd.history.idx];
          return `${core.shortSha(st.sha)} · ${st.subject} · ${st.author} ${core.relativeAge(st.time)}`;
        })()
    : "History";

  const header = h_flex().id(`fe-gd-bar-${d.n}`).h(32).flex_none().min_w(0).px(10).gap(8).items_center()
    .border_b(1).border_color(t.border).bg(t.surface).text_size(11.5)
    .child(div().flex_none().px(6).py(1).rounded(4).bg(t.raised).text_color(t.muted).max_w(280).truncate().tooltip(sourceBadge).child(sourceBadge))
    .when(Boolean(gd.activePath), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).tooltip(gd.activePath).child(gd.activePath)))
    .when(!gd.activePath, el => el.child(div().flex_1()))
    .when(Boolean(doc?.counts?.add > 0), el => el.child(div().flex_none().text_color(t.ansi2).child(`+${doc.counts.add}`)))
    .when(Boolean(doc?.counts?.del > 0), el => el.child(div().flex_none().text_color(t.ansi1).child(`−${doc.counts.del}`)))
    .when(Boolean(gd.history?.steps?.length > 1), el => el
      .child(btn("h-prev", "‹", "Newer commit (K)", cx => {
        if (gd.history.idx > 0) { gd.history.idx--; refreshDiff(d, host, cx, true); }
      }, { off: gd.history.idx <= 0 }))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(`${gd.history.idx + 1}/${gd.history.steps.length}`))
      .child(btn("h-next", "›", "Older commit (J)", cx => {
        if (gd.history.idx + 1 < gd.history.steps.length) { gd.history.idx++; refreshDiff(d, host, cx, true); }
      }, { off: gd.history.idx + 1 >= gd.history.steps.length })))
    .when(Boolean(gd.files?.length > 1), el => el
      .child(btn("f-prev", "‹", "Previous file (K)", cx => {
        gd.fileIdx = (gd.fileIdx - 1 + gd.files.length) % gd.files.length;
        gd.activePath = gd.files[gd.fileIdx].path;
        refreshDiff(d, host, cx, true);
      }))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(`${gd.fileIdx + 1}/${gd.files.length}`))
      .child(btn("f-next", "›", "Next file (J)", cx => {
        gd.fileIdx = (gd.fileIdx + 1) % gd.files.length;
        gd.activePath = gd.files[gd.fileIdx].path;
        refreshDiff(d, host, cx, true);
      })))
    .when(Boolean(doc && !doc.oneSided && !doc.binary && !doc.note), el => el.child(
      btn("mode", isSplit ? "Split" : "Unified", "Toggle side-by-side / unified diff (S)", () => {
        gd.mode = isSplit ? "unified" : "split";
        gd.visualCache = null;
      }, { on: isSplit })))
    .when(Boolean(doc && !doc.binary && !doc.note), el => el.child(
      btn("whole", "Whole", "Show whole file vs changed hunks (W)", cx => {
        gd.whole = !gd.whole;
        refreshDiff(d, host, cx, false);
      }, { on: gd.whole })))
    .when(Boolean(gd.activePath), el => el.child(
      btn("open", "Open File", "Open this file in a regular tab (O)", cx => {
        host.openFile(`${req.root}/${gd.activePath}`, req.on ?? null, cx);
      })));

  const msg = text => div().flex_1().min_h(0).p(20).text_color(t.dim).child(text);
  let body;
  if (gd.loading && !doc) body = msg("Loading diff…");
  else if (gd.error) body = msg(gd.error);
  else if (!doc) body = msg("No diff loaded.");
  else if (doc.note) body = msg(doc.note);
  else if (doc.binary) body = msg("Binary file — line diff is unavailable.");
  else if (!(isSplit ? doc.split.length : doc.unified.length)) body = msg("No line differences.");
  else {
    const codeRoom = isSplit ? Math.max(80, (viewW - 1) / 2 - numW - 14) : Math.max(120, viewW - numW * 2 - signW - 16);
    const columns = d.wrap ? Math.max(16, Math.floor(codeRoom / charWidth(size))) : 0;
    const vc = gd.visualCache;
    let rows;
    if (vc && vc.doc === doc && vc.isSplit === isSplit && vc.wrap === d.wrap && vc.columns === columns) {
      rows = vc.rows;
    } else {
      rows = buildVisualRows(doc, isSplit, d.wrap, columns || 80);
      gd.visualCache = { doc, isSplit, wrap: d.wrap, columns, rows };
    }

    const toneColor = { keyword: t.ansi5, string: t.ansi2, comment: t.dim, number: t.ansi1, function: t.ansi4 };
    const lineBg = kind => (kind === "+" ? tint(t.ansi2, "26") : kind === "-" ? tint(t.ansi1, "26") : null);

    const renderText = (line, part, ends) => {
      if (part > 0 && (!ends || part >= ends.length)) return div();
      const strong = line.kind === "+" ? tint(t.ansi2, "55") : tint(t.ansi1, "55");
      let pieces = doc.styles.get(lineKey(line));
      const start = ends?.[part - 1] ?? 0, end = ends?.[part] ?? line.text.length;
      if (!pieces) return div().flex_none().whitespace_nowrap().child(hard(line.text.slice(start, end)) || "\u00a0");
      if (ends) pieces = gutter.clipPieces(pieces, start, end);
      return h_flex().flex_none().children(pieces.map(p => div().flex_none().whitespace_nowrap()
        .text_color(p.tone ? toneColor[p.tone] : t.foreground)
        .when(Boolean(p.match), el => el.bg(strong).rounded(2))
        .child(hard(p.text) || "\u00a0")));
    };

    const renderGap = row => {
      const hide = row.action === "hide", rem = row.count - row.showing;
      const count = hide ? row.showing : Math.min(rem, core.GAP_LINES);
      const label = `${count}${!hide && count < rem ? ` of ${rem}` : ""} unchanged ${count === 1 ? "line" : "lines"}`;
      const busy = !hide && gd.gapBusy === row.hunk;
      return h_flex().w_full().h(rowH).flex_none().px(10).gap(6).items_center().bg(t.surface)
        .text_size(11).text_color(doc.oldBlob ? t.accent : t.dim)
        .child(hide ? "▴" : "▾")
        .child(doc.oldBlob ? (busy ? "Reading context…" : `${hide ? "Hide" : "Show"} ${label}`) : label);
    };

    const renderHunk = row => {
      const canStage = Boolean(doc.stage?.patches?.[row.hunk]);
      const busy = gd.hunkBusy === row.hunk;
      return h_flex().w_full().h(rowH).flex_none().px(10).gap(8).items_center().bg(t.raised)
        .border_t(1).border_color(t.border).text_size(11)
        .when(canStage, el => el.child(div().flex_none().px(7).rounded(4).bg(t.surface)
          .text_color(busy ? t.muted : t.foreground).child(busy ? "Updating…" : doc.stage.staged ? "Unstage hunk" : "Stage hunk")))
        .child(div().flex_none().text_color(t.dim).child(`@@ ${row.old} → ${row.next}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(hard(row.note || "")));
    };

    const numCell = n => div().w(numW).flex_none().pr(8).text_right().text_color(t.dim).child(n == null ? "" : String(n));
    const textWidth = Math.ceil((doc.widest + 2) * charWidth(size));
    const scrollSplit = isSplit && !d.wrap && codeRoom > 0 && textWidth > codeRoom;

    const renderRow = row => {
      if (row.kind === "gap") return renderGap(row);
      if (row.kind === "hunk") return renderHunk(row);
      if (isSplit) {
        const half = (cell, ends) => {
          const el = h_flex().flex_1().flex_basis(0).min_w(0).h_full().overflow_hidden().items_center();
          if (!cell) return el.bg(tint(t.raised, "60"));
          const bg = lineBg(cell.kind);
          const content = renderText(cell, row.part, ends);
          const code = scrollSplit
            ? h_flex().flex_1().min_w(0).h_full().items_center().overflow_scroll().track_scroll(gd.splitScroll)
                .child(div().w(0).flex_none()).child(content.w(textWidth))
            : content;
          return el.when(Boolean(bg), e => e.bg(bg)).child(numCell(row.part ? null : cell.n)).child(code);
        };
        return h_flex().w_full().h(rowH).flex_none()
          .child(half(row.left, row.ends?.[0]))
          .child(div().w(1).h_full().flex_none().bg(t.border))
          .child(half(row.right, row.ends?.[1]));
      }
      const bg = lineBg(row.kind);
      return h_flex().w_full().h(rowH).flex_none().items_center()
        .when(Boolean(bg), e => e.bg(bg))
        .child(numCell(row.part ? null : row.old))
        .child(numCell(row.part ? null : row.next))
        .child(div().w(signW).flex_none().text_color(row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : t.dim)
          .child(row.part || row.kind === " " ? "" : row.kind === "-" ? "−" : "+"))
        .child(renderText(row, row.part, row.ends));
    };

    const listId = `fe-gd-list-${d.n}`;
    const list = v_virtual_list(listId, rows.length, rowH, i => String(i), range => {
      const out = [];
      for (let i = range.start; i < range.end; i++) out.push(renderRow(rows[i]));
      return out;
    }).track_scroll(gd.scroll).flex_1().min_h(0)
      .on_item_click((key, cx) => {
        const row = rows[parseInt(key, 10)];
        if (!row) return;
        if (row.kind === "gap") expandGap(d, row, host, cx);
        else if (row.kind === "hunk") stageHunk(d, row.hunk, host, cx);
      });

    const minW = numW * 2 + signW + textWidth + 24;
    body = v_flex().flex_1().min_h(0).min_w(0).font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .child(v_flex().flex_1().min_h(0).min_w(0).relative()
        .child(isSplit || d.wrap ? list
          : div().id(`fe-gd-x-${d.n}`).flex_1().min_h(0).w_full().overflow_x_scrollbar()
              .child(v_flex().w_full().min_w(minW).h_full().min_h(0).child(list)))
        .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0())
        .when(doc.cut, el => el.child(div().absolute().bottom(8).right(16).px(8).py(3).rounded(6).bg(t.raised)
          .text_size(11).text_color(t.muted).child(`Only the first ${core.MOST} lines are shown`))))
      .when(scrollSplit, el => el.child(h_flex().id(`fe-gd-sx-${d.n}`).w_full().h(12).flex_none()
        .overflow_x_scrollbar().mode("always").track_scroll(gd.splitScroll)
        .child(div().w(0).flex_none()).child(div().w(viewW + textWidth - codeRoom).h(1).flex_none())));
  }

  return v_flex().id(`fe-gd-wrap-${d.n}`).flex_1().min_w(0).min_h(0).h_full()
    .on_size_change((sz, cx) => {
      const w = Math.floor(sz.width / (settings().zoom || 1));
      if (w > 0 && Math.abs(w - (side.viewWidth || 0)) >= 4) { side.viewWidth = w; cx.notify(); }
    })
    .child(header)
    .when(Boolean(gd.actionError), el => el.child(h_flex().flex_none().px(10).py(4).gap(8).items_center().bg(t.surface)
      .border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.ansi1).child(gd.actionError))
      .child(div().id(`fe-gd-err-x-${d.n}`).cursor_pointer().text_color(t.dim)
        .on_click((_e, cx) => { gd.actionError = null; cx.notify(); }).child("×"))))
    .child(body);
}

export function statusItems(d) {
  const gd = d?.gitDiff;
  if (!gd) return [];
  const out = [];
  if (gd.doc?.counts) {
    out.push([`+${gd.doc.counts.add} −${gd.doc.counts.del}`, "Added and deleted lines"]);
  }
  const mode = effectiveMode(gd, d.side?.viewWidth);
  out.push([mode === "split" ? "Split Diff" : "Unified Diff", "Press S to toggle Split/Unified, W for Whole file, O to open file"]);
  return out;
}
