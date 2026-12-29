// Pure Git diff parser, word-level diff, unified/split row builder, and tab naming helpers.
// Zero Herdr/GPUI dependencies so everything runs directly under `node --test`.

import { measureWidth } from "./gutter.js";

export const MOST = 6000;
export const LONG = 2000;
export const GAP_LINES = 80;
export const EXPANDED_LINES = 640;

export const untab = text => (text.includes("\t")
  ? text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - ((s.length - 1) % 4) + 4))
  : text);
export const showLine = text => untab(text.length > LONG ? `${text.slice(0, LONG)}…` : text);

export function shortSha(sha) {
  return typeof sha === "string" && sha.length >= 7 ? sha.slice(0, 7) : String(sha ?? "");
}

export function baseName(path) {
  if (!path) return "";
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

export function dirName(path) {
  if (!path) return "";
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

// Stable unique tab ID for a Git diff request so clicking the same file/source reuses its tab.
export function diffTabId(req) {
  const s = req?.source ?? { kind: "work" };
  const on = req?.on ?? "";
  const root = req?.root ?? "";
  const path = req?.path ?? s.path ?? "";
  const group = req?.group ?? "";
  const tag = s.kind === "commit" ? `commit:${s.sha}`
    : s.kind === "compare" ? `compare:${s.from}..${s.to}`
    : s.kind === "branch" ? `branch:${s.base}..${s.branch}`
    : s.kind === "stash" ? `stash:${s.sha}`
    : s.kind === "history" ? `history:${s.path}`
    : `work:${group || "unstaged"}`;
  return `diff\n${on}\n${root}\n${tag}\n${path}`;
}

// Concise VS Code-style tab label + badge for a Git diff tab.
export function diffTabLabel(req, activePath) {
  const s = req?.source ?? { kind: "work" };
  const filePath = activePath ?? req?.path ?? s.path ?? "";
  const name = baseName(filePath) || (s.kind === "branch" ? `${s.branch} Diff` : "Git Diff");
  const suffix = s.kind === "work" ? (req?.group === "staged" ? "Staged" : "Diff")
    : s.kind === "commit" ? shortSha(s.sha)
    : s.kind === "compare" ? `${shortSha(s.from)}..${shortSha(s.to)}`
    : s.kind === "branch" ? `${s.branch}`
    : s.kind === "stash" ? "Stash"
    : s.kind === "history" ? "History"
    : "Diff";
  return { name, suffix, label: filePath ? `${name} (${suffix})` : name };
}

// Parse unified `git diff` output into structured hunks.
export function parseDiff(text, capture = false) {
  const out = { hunks: [], binary: false, cut: false, conflict: false, oldBlob: null, header: [] };
  if (!text) return out;
  let hunk = null, count = 0;
  for (const line of text.split("\n")) {
    const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (raw.startsWith("@@@")) { out.conflict = true; continue; }
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(raw);
      if (!m) continue;
      hunk = { old: Number(m[1]), oldCount: Number(m[2] ?? 1), next: Number(m[3]), nextCount: Number(m[4] ?? 1), note: m[5], lines: [] };
      if (capture) hunk.patch = [line];
      out.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (raw.startsWith("Binary files ") || raw.startsWith("GIT binary patch")) out.binary = true;
      const index = /^index ([a-f0-9]+)\.\.[a-f0-9]+/.exec(raw);
      if (index && /[1-9a-f]/.test(index[1])) out.oldBlob = index[1];
      if (capture && line) out.header.push(line);
      continue;
    }
    const kind = raw[0];
    if (line === "\\ No newline at end of file") hunk.patch?.push(line);
    if (kind !== " " && kind !== "+" && kind !== "-") continue;
    if (++count > MOST) { out.cut = true; break; }
    const body = raw.slice(1);
    hunk.patch?.push(line);
    hunk.lines.push({ kind, text: showLine(body) });
  }
  return out;
}

export function diffCounts(d) {
  let add = 0, del = 0;
  for (const h of d?.hunks ?? []) {
    for (const l of h.lines) {
      if (l.kind === "+") add++;
      else if (l.kind === "-") del++;
    }
  }
  return { add, del };
}

export function addedDiff(text) {
  if (!text) return { hunks: [], binary: false, cut: false, conflict: false, oldBlob: null, header: [] };
  const all = text.replace(/\r?\n$/, "").split(/\r?\n/);
  const lines = all.slice(0, MOST).map(l => ({ kind: "+", text: showLine(l) }));
  return {
    hunks: [{ old: 0, oldCount: 0, next: 1, nextCount: all.length, note: "", lines }],
    binary: false, cut: all.length > MOST, conflict: false, oldBlob: null, header: [],
  };
}

// Build a single-hunk patch suitable for `git apply --cached`.
export function hunkPatch(parsed, index) {
  const { hunks, cut, binary, conflict, header } = parsed;
  const hunk = hunks[index];
  if (cut || binary || conflict || !hunk?.patch?.length || !header[0]?.startsWith("diff --git ")) return null;
  const modes = header.flatMap(line => /^(?:(?:old|new|new file|deleted file) mode |index [a-f0-9]+\.\.[a-f0-9]+ )(\d{6})$/.exec(line)?.slice(1) ?? []);
  if (!modes.length || modes.some(mode => mode !== "100644" && mode !== "100755")) return null;
  const fileMode = header.find(line => /^(new|deleted) file mode /.test(line));
  if (fileMode && (hunks.length !== 1 || (hunk.oldCount && hunk.nextCount))) return null;
  const paths = header.filter(line => line.startsWith("--- ") || line.startsWith("+++ "));
  if (paths.length !== 2) return null;
  const patch = [header[0], ...(fileMode ? [fileMode] : []), ...paths, ...hunk.patch].join("\n") + "\n";
  return patch.length <= 20000 && !/[\0\ufffd]/.test(patch) ? patch : null;
}

function groups(hunk) {
  const out = [];
  let old = hunk.old, next = hunk.next, i = 0;
  const lines = hunk.lines;
  while (i < lines.length) {
    if (lines[i].kind === " ") {
      out.push({ same: { text: lines[i].text, old: old++, next: next++ } });
      i++;
      continue;
    }
    const del = [], add = [];
    while (i < lines.length && lines[i].kind === "-") del.push({ text: lines[i++].text, n: old++ });
    while (i < lines.length && lines[i].kind === "+") add.push({ text: lines[i++].text, n: next++ });
    out.push({ del, add });
  }
  return out;
}

function gap(hunks, i) {
  const hunk = hunks[i], before = hunks[i - 1];
  const old = before ? before.old + Math.max(1, before.oldCount) : 1;
  const next = before ? before.next + Math.max(1, before.nextCount) : 1;
  const count = Math.min(hunk.old + Number(hunk.oldCount === 0) - old, hunk.next + Number(hunk.nextCount === 0) - next);
  return count > 0 ? { kind: "gap", hunk: i, old, next, count } : null;
}

function heading(rows, hunks, i, expanded, same) {
  const area = gap(hunks, i);
  if (area) {
    const lines = expanded?.get(i) ?? [];
    if (lines.length < area.count) rows.push({ ...area, action: "show", showing: lines.length });
    if (lines.length) rows.push({ ...area, action: "hide", showing: lines.length });
    const skipped = area.count - lines.length;
    lines.forEach((text, j) => rows.push(same({ text, old: area.old + skipped + j, next: area.next + skipped + j })));
  }
  const { old, next, note } = hunks[i];
  rows.push({ kind: "hunk", hunk: i, old, next, note });
}

const unifiedSame = line => ({ kind: " ", ...line });
const splitSame = line => ({ left: { n: line.old, text: line.text, kind: " " }, right: { n: line.next, text: line.text, kind: " " } });

export function unifiedRows(d, expanded) {
  const rows = [];
  (d?.hunks ?? []).forEach((hunk, i) => {
    heading(rows, d.hunks, i, expanded, unifiedSame);
    for (const g of groups(hunk)) {
      if (g.same) { rows.push(unifiedSame(g.same)); continue; }
      g.del.forEach((l, k) => rows.push({ kind: "-", old: l.n, text: l.text, pair: g.add[k]?.text ?? null }));
      g.add.forEach((l, k) => rows.push({ kind: "+", next: l.n, text: l.text, pair: g.del[k]?.text ?? null }));
    }
  });
  return rows;
}

export function splitRows(d, expanded) {
  const rows = [];
  (d?.hunks ?? []).forEach((hunk, i) => {
    heading(rows, d.hunks, i, expanded, splitSame);
    for (const g of groups(hunk)) {
      if (g.same) { rows.push(splitSame(g.same)); continue; }
      for (let k = 0; k < Math.max(g.del.length, g.add.length); k++) {
        const a = g.del[k], b = g.add[k];
        rows.push({
          left: a ? { n: a.n, text: a.text, kind: "-", pair: b?.text ?? null } : null,
          right: b ? { n: b.n, text: b.text, kind: "+", pair: a?.text ?? null } : null,
        });
      }
    }
  });
  return rows;
}

export function widestLine(d) {
  let n = 0;
  for (const h of d?.hunks ?? []) {
    for (const l of h.lines) n = Math.max(n, measureWidth(l.text));
  }
  return n;
}

const TOKENS = /[A-Za-z0-9_]+|\s+|[^A-Za-z0-9_\s]/gu;
const MAX_WORD_TOKENS = 300;

// Highlight spans [[start, end]] for tokens in `text` not matching `other`.
export function wordDiff(text, other) {
  if (other === null || other === undefined || text === other) return null;
  const a = text.match(TOKENS) ?? [], b = other.match(TOKENS) ?? [];
  if (!a.length || !b.length || a.length > MAX_WORD_TOKENS || b.length > MAX_WORD_TOKENS) return null;
  const w = b.length + 1, table = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * w + j] = a[i] === b[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0, at = 0, kept = 0, total = 0;
  const mark = (from, to) => {
    const last = out[out.length - 1];
    if (last && last[1] === from) last[1] = to; else out.push([from, to]);
  };
  while (i < a.length) {
    const len = a[i].length, blank = !a[i].trim();
    if (j < b.length && a[i] === b[j]) { if (!blank) { kept += len; total += len; } i++; j++; }
    else if (j < b.length && table[i * w + j + 1] >= table[(i + 1) * w + j]) { j++; continue; }
    else { mark(at, at + len); if (!blank) total += len; i++; }
    at += len;
  }
  if (!total || kept / total < 0.3) return null;
  return out;
}

export function parseNumstat(text) {
  const out = {};
  for (const entry of (text ?? "").split("\0")) {
    const [add, del, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    out[parts.join("\t")] = { add: Number(add) || 0, del: Number(del) || 0, binary: add === "-" };
  }
  return out;
}

export function parseNameStatus(text) {
  const f = (text ?? "").split("\0"), out = [];
  for (let i = 0; i + 1 < f.length; i += 2) {
    if (f[i]) out.push({ mark: f[i][0] === "T" ? "M" : f[i][0], path: f[i + 1] });
  }
  return out;
}

// Parse `git log --format="%x1e%H%x00%P%x00%an%x00%at%x00%s%x00" --name-status -z --follow`.
export function parseHistoryLog(text) {
  const out = [];
  for (const record of (text ?? "").split("\x1e")) {
    if (!record.trim()) continue;
    const parts = record.split("\0");
    const sha = parts[0]?.trim();
    if (!sha || !/^[0-9a-f]{7,64}$/i.test(sha)) continue;
    const parents = (parts[1] ?? "").trim().split(/\s+/).filter(Boolean);
    const author = parts[2] ?? "";
    const time = Number(parts[3]) || 0;
    const subject = (parts[4] ?? "").trim();
    let mark = "M", from = null, path = null;
    for (let i = 5; i < parts.length; i++) {
      const tok = parts[i]?.trim();
      if (!tok) continue;
      if (/^[RC]\d+/.test(tok)) {
        mark = tok[0];
        from = parts[i + 1] ?? null;
        path = parts[i + 2] ?? null;
        break;
      }
      if (/^[AMDTU]/.test(tok)) {
        mark = tok[0] === "T" ? "M" : tok[0];
        path = parts[i + 1] ?? null;
        break;
      }
    }
    if (path) out.push({ id: sha, sha, parent: parents[0] ?? null, author, time, subject, mark, from, path });
  }
  return out;
}

export function relativeAge(unixSeconds) {
  if (!unixSeconds) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - unixSeconds);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 365) return `${Math.floor(s / (86400 * 30))}mo`;
  return `${Math.floor(s / (86400 * 365))}y`;
}
