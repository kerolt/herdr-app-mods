// Pure helpers for the annotated code view with VS Code-style left line-number Git gutter:
// line splitting with exact UTF-16 offsets, Git gutter mapping (added/changed/deleted + HEAD
// lines for inline hunk peeks), lightweight syntax highlighting, Find-match overlay, and
// cluster-aware soft wrapping for GPUI's v_virtual_list.
// Nothing here touches the app, so it runs directly under `node --test`.

const ASCII = /^[\x20-\x7e]*$/;
const WIDE = /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}\p{Emoji_Presentation}\uFE0F\u20E3]/u;
const EXTEND = /[\p{Grapheme_Extend}\p{Emoji_Modifier}]/u;
const CLUSTER = /(?:\p{Regional_Indicator}{2}|[^\u200d][\p{Grapheme_Extend}\p{Emoji_Modifier}]*(?:\u200d[^\u200d][\p{Grapheme_Extend}\p{Emoji_Modifier}]*)*|\u200d)/gu;

const cells = glyph => (WIDE.test(glyph) ? 2 : EXTEND.test(glyph[0]) || glyph === "\u200d" ? 0 : 1);

export const PEEK_MAX_LINES = 24;

// Split text into lines with exact UTF-16 start/end offsets (excluding trailing \r/\n).
export function splitLines(text) {
  const out = [];
  if (text == null) return out;
  let start = 0;
  for (;;) {
    const nl = text.indexOf("\n", start);
    const rawEnd = nl < 0 ? text.length : nl;
    const end = rawEnd > start && text[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
    out.push({ text: text.slice(start, end), start, end });
    if (nl < 0) break;
    start = nl + 1;
  }
  return out;
}

// Expand literal tabs to tab stops and return a UTF-16 offset mapper for find highlights.
export function expandTabs(raw, tabSize = 2) {
  if (!raw.includes("\t")) return { display: raw, map: null };
  const step = Math.max(1, Math.min(16, Math.floor(Number(tabSize) || 2)));
  const map = new Int32Array(raw.length + 1);
  let display = "", col = 0;
  for (let i = 0; i < raw.length; i++) {
    map[i] = display.length;
    if (raw[i] === "\t") {
      const pad = step - (col % step);
      display += " ".repeat(pad);
      col += pad;
    } else {
      display += raw[i];
      col += 1;
    }
  }
  map[raw.length] = display.length;
  return { display, map };
}

// Align highlight/syntax cut boundaries so multi-code-unit grapheme clusters are never split.
export function alignStyleCuts(text, cuts) {
  if (cuts.size <= 2 || ASCII.test(text)) return;
  for (const match of text.matchAll(CLUSTER)) {
    const start = match.index, end = start + match[0].length;
    for (let i = start + 1; i < end; i++) {
      if (cuts.delete(i)) {
        cuts.add(start);
        cuts.add(end);
      }
    }
  }
}

export function measureWidth(text) {
  if (!text) return 0;
  if (ASCII.test(text)) return text.length;
  let width = 0;
  for (const [glyph] of text.matchAll(CLUSTER)) width += cells(glyph);
  return width;
}

export function wrapEnds(text, columns) {
  const cols = Math.max(8, Math.floor(columns));
  if (!text || text.length <= cols / 2) return null;
  const ends = [];
  if (ASCII.test(text)) {
    let start = 0;
    while (text.length - start > cols) {
      const limit = start + cols;
      const space = text.lastIndexOf(" ", limit - 1);
      start = space + 1 >= start + cols / 2 ? space + 1 : limit;
      ends.push(start);
    }
  } else {
    let start = 0, used = 0, space = 0, atSpace = 0;
    for (const match of text.matchAll(CLUSTER)) {
      const glyph = match[0], at = match.index;
      const width = cells(glyph);
      if (used + width > cols && at > start) {
        const keep = space > start && atSpace >= cols / 2 && used - atSpace + width <= cols;
        start = keep ? space : at;
        used = keep ? used - atSpace : 0;
        ends.push(start);
      }
      used += width;
      if (glyph === " ") { space = at + 1; atSpace = used; }
    }
  }
  if (!ends.length) return null;
  ends.push(text.length);
  return ends;
}

export function clipPieces(pieces, start, end) {
  const out = [];
  let at = 0;
  for (const piece of pieces) {
    const next = at + piece.text.length;
    if (at >= end) break;
    if (next > start) out.push({ ...piece, text: piece.text.slice(Math.max(start - at, 0), end - at) });
    at = next;
  }
  return out;
}

// Compute the marks for an untracked / newly staged file in a Git repository.
export function untrackedMarks(text) {
  const lines = splitLines(text).length;
  if (!text) return { marks: [], lines: Math.max(1, lines) };
  return { marks: [{ kind: "added", line: 0, count: lines, gone: 0 }], lines };
}

// Extract the original HEAD lines replaced or deleted by each mark.
// Because marks are ordered and non-overlapping, tracking cumulative (count - gone)
// maps every mark's `line` in `after` to its exact starting index in `head`.
export function buildGutterMap(marks, lineCount, headText) {
  const count = Math.max(0, lineCount);
  const lineMarks = new Array(count).fill(null);
  const deletedBefore = new Array(count).fill(null);
  let deletedAfterLast = null;
  const headLines = typeof headText === "string" ? splitLines(headText).map(l => l.text) : null;
  const hunkHeadLines = [];
  let delta = 0;

  for (let index = 0; index < (marks?.length ?? 0); index++) {
    const m = marks[index];
    const headStart = Math.max(0, m.line - delta);
    const gone = Math.max(0, m.gone || 0);
    hunkHeadLines.push(headLines && gone > 0 ? headLines.slice(headStart, headStart + gone) : []);
    delta += (m.count || 0) - gone;

    if (m.kind === "deleted") {
      const entry = { mark: m, index, gone };
      if (m.line < count) deletedBefore[m.line] = entry;
      else deletedAfterLast = entry;
    } else if (m.kind === "added" || m.kind === "changed") {
      const entry = { mark: m, index, kind: m.kind };
      const from = Math.max(0, m.line);
      const to = Math.min(count, m.line + (m.count || 0));
      for (let line = from; line < to; line++) lineMarks[line] = entry;
    }
  }
  return { lineMarks, deletedBefore, deletedAfterLast, hunkHeadLines };
}

// Lightweight per-line syntax highlighting (no multi-line state required for virtualized rows).
const SLASH = String.raw`\/\/.*|\/\*.*?(?:\*\/|$)`;
const HASH = "#.*";
const MARKUP = "<!--.*?(?:-->|$)";
const STRING = String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'` + '|`(?:\\\\.|[^`\\\\])*`';
const NUMBER = String.raw`\b(?:0[xob][0-9a-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d[\d_]*)?)\b`;
const IDENTIFIER = "[a-z_][a-z0-9_]*";
const COMMON = "as break case catch class const continue default do else enum export extends false finally for foreach from function if import in let new null private public return static super switch this throw true try type undefined var void while yield";

function grammar(comments, keywords) {
  return {
    kind: "code",
    pattern: new RegExp("(" + comments + ")|(" + STRING + ")|(" + NUMBER + ")|(" + IDENTIFIER + ")", "gi"),
    words: new Set(keywords.split(" ")),
  };
}

const slash = grammar(SLASH, COMMON + " async await interface implements instanceof of readonly require use namespace struct fn func go defer mut pub use match impl self");
const php = grammar(SLASH + "|#(?!\\[).*", COMMON + " abstract array echo endif final isset namespace null parent self unset use");
const hash = grammar(HASH, COMMON + " and async await def elif end except fi lambda None not or pass print raise require then with");
const css = grammar(String.raw`\/\*.*?(?:\*\/|$)`, "important inherit initial revert unset");
const data = grammar(HASH, "true false null yes no");
const json = grammar(SLASH, "true false null");
const markup = grammar(MARKUP, "");
const sql = grammar(String.raw`--.*|\/\*.*?(?:\*\/|$)`, "alter and as by create delete distinct drop exists from group insert into join limit not null on order select table union update values where");
const latex = {
  kind: "latex",
  pattern: /(%.*)|(\\[a-zA-Z@]+\*?)|(\$[^$\n]*\$)|(\{|\})/g,
};
const markdown = {
  kind: "markdown",
  pattern: /(^ {0,3}#{1,6}\s.*$)|(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(https?:\/\/[^\s)<>]+)/g,
};

const SUFFIXES = new Map();
for (const [kind, endings] of [
  [slash, "js jsx ts tsx mjs cjs mts cts java kt kts cs go rs c cc cpp h hpp swift dart vue svelte zig scala proto gradle groovy"],
  [php, "php phtml"],
  [hash, "py rb sh bash zsh fish pl pm nix tf hcl r ex exs cr jl"],
  [css, "css scss less"],
  [data, "yml yaml toml ini conf cfg env properties"],
  [json, "json jsonc json5"],
  [markup, "html htm xml svg"],
  [sql, "sql"],
  [latex, "tex sty cls bib ltx"],
  [markdown, "md markdown mdx"],
]) {
  for (const ending of endings.split(" ")) SUFFIXES.set(ending, kind);
}
const NAMED = { dockerfile: hash, makefile: hash, gnumakefile: hash, gemfile: hash, rakefile: hash, justfile: hash, brewfile: hash };

export function language(path) {
  if (!path) return null;
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (NAMED[name]) return NAMED[name];
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? SUFFIXES.get(name.slice(dot + 1)) ?? null : null;
}

export function spans(text, lang) {
  if (!lang || !text) return [];
  const result = [];
  if (lang.kind === "latex") {
    for (const m of text.matchAll(lang.pattern)) {
      const tone = m[1] ? "comment" : m[2] ? "keyword" : m[3] ? "string" : m[4] ? "number" : null;
      if (tone) result.push({ start: m.index, end: m.index + m[0].length, tone });
    }
    return result;
  }
  if (lang.kind === "markdown") {
    for (const m of text.matchAll(lang.pattern)) {
      const tone = m[1] ? "keyword" : m[2] ? "string" : m[3] ? "number" : m[4] ? "function" : null;
      if (tone) result.push({ start: m.index, end: m.index + m[0].length, tone });
    }
    return result;
  }
  for (const m of text.matchAll(lang.pattern)) {
    const tone = m[1] ? "comment"
      : m[2] ? "string"
      : m[3] ? "number"
      : lang.words.has(m[0]) || (lang === sql && lang.words.has(m[0].toLowerCase())) ? "keyword"
      : null;
    if (tone) result.push({ start: m.index, end: m.index + m[0].length, tone });
  }
  return result;
}

// Overlay syntax token colors and Find-bar match highlights onto a line's display string.
// `matches`: [{ start, end, active }] in display-string UTF-16 coordinates.
export function colorPieces(text, matches, colors) {
  if (!text) return [{ text: "", tone: null, match: null }];
  if (!colors?.length && !matches?.length) return [{ text, tone: null, match: null }];
  const boundaries = new Set([0, text.length]);
  for (const m of matches ?? []) { boundaries.add(m.start); boundaries.add(m.end); }
  for (const c of colors ?? []) { boundaries.add(c.start); boundaries.add(c.end); }
  alignStyleCuts(text, boundaries);
  const cuts = Array.from(boundaries).sort((a, b) => a - b);
  let ci = 0, mi = 0;
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const start = cuts[i], end = cuts[i + 1];
    while (colors?.[ci]?.end <= start) ci++;
    while (matches?.[mi]?.end <= start) mi++;
    const color = colors?.[ci];
    const hit = matches?.[mi];
    out.push({
      text: text.slice(start, end),
      tone: color && color.start <= start ? color.tone : null,
      match: hit && hit.start <= start && hit.end >= end ? (hit.active ? "active" : "hit") : null,
    });
  }
  return out;
}

// Map global UTF-16 Find matches to per-line display-coordinate matches using a single linear walk.
export function lineMatches(lines, matches, activeIndex) {
  const byLine = new Map();
  if (!matches?.length || !lines.length) return byLine;
  let lineIdx = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    while (lineIdx < lines.length && lines[lineIdx].end < m.start) lineIdx++;
    for (let j = lineIdx; j < lines.length && lines[j].start <= m.end; j++) {
      const l = lines[j];
      const s = Math.max(m.start, l.start) - l.start;
      const e = Math.min(m.end, l.end) - l.start;
      if (e <= s) continue;
      if (!byLine.has(j)) byLine.set(j, []);
      byLine.get(j).push({ start: s, end: e, active: i === activeIndex });
    }
  }
  return byLine;
}

// Build the flat list of visual rows for v_virtual_list, combining wrapped code lines and
// an optional inline HEAD hunk peek.
export function buildVisualRows(lines, gutter, marks, options = {}) {
  const { wrap = false, columns = 80, tabSize = 2, peekIndex = null } = options;
  const rows = [];
  const lineToVisual = new Int32Array(lines.length);
  let widest = 0;

  const pushPeek = (markIndex) => {
    const m = marks?.[markIndex];
    if (!m) return;
    const headLines = gutter.hunkHeadLines[markIndex] ?? [];
    rows.push({ kind: "peek-head", markIndex, mark: m, total: headLines.length });
    if (headLines.length === 0) {
      rows.push({ kind: "peek-empty", markIndex, mark: m });
      return;
    }
    const shown = Math.min(headLines.length, PEEK_MAX_LINES);
    for (let k = 0; k < shown; k++) {
      const exp = expandTabs(headLines[k], tabSize);
      rows.push({ kind: "peek-line", markIndex, index: k, text: exp.display });
    }
    if (headLines.length > shown) {
      rows.push({ kind: "peek-more", markIndex, hidden: headLines.length - shown });
    }
  };

  const peekMark = peekIndex !== null && peekIndex >= 0 ? marks?.[peekIndex] ?? null : null;
  const peekAtEnd = peekMark && peekMark.kind === "deleted" && peekMark.line >= lines.length;

  for (let i = 0; i < lines.length; i++) {
    if (peekMark && !peekAtEnd && peekMark.line === i) pushPeek(peekIndex);
    lineToVisual[i] = rows.length;
    const raw = lines[i].text;
    const { display, map } = expandTabs(raw, tabSize);
    if (!wrap) widest = Math.max(widest, measureWidth(display));
    const ends = wrap ? wrapEnds(display, columns) : null;
    const mark = gutter.lineMarks[i];
    const delBefore = gutter.deletedBefore[i];
    const delAfter = i === lines.length - 1 ? gutter.deletedAfterLast : null;
    if (!ends) {
      rows.push({
        kind: "code", line: i, part: 0, start: 0, end: display.length,
        display, map, mark, delBefore, delAfter,
      });
    } else {
      let from = 0;
      for (let p = 0; p < ends.length; p++) {
        const to = ends[p];
        rows.push({
          kind: "code", line: i, part: p, start: from, end: to,
          display, map, mark,
          delBefore: p === 0 ? delBefore : null,
          delAfter: p === ends.length - 1 ? delAfter : null,
        });
        from = to;
      }
    }
  }
  if (peekAtEnd) pushPeek(peekIndex);
  return { rows, lineToVisual, widest };
}
