import test from "node:test";
import assert from "node:assert/strict";
import * as diff from "./diff.js";
import * as gutter from "./gutter.js";

test("splitLines preserves exact UTF-16 offsets across LF and CRLF", () => {
  const text = "alpha\r\nbeta\ngamma";
  const lines = gutter.splitLines(text);
  assert.deepEqual(lines, [
    { text: "alpha", start: 0, end: 5 },
    { text: "beta", start: 7, end: 11 },
    { text: "gamma", start: 12, end: 17 },
  ]);
  for (const l of lines) assert.equal(text.slice(l.start, l.end), l.text);
});

test("buildGutterMap maps added, changed, and deleted hunks plus exact HEAD lines", () => {
  const head = ["line1", "old2", "old3", "line4", "del5", "del6", "line7", "eof8"].join("\n");
  const cur = ["line1", "new2", "line4", "addedA", "addedB", "line7"].join("\n");
  const { marks, lines } = diff.compare(head, cur);
  const map = gutter.buildGutterMap(marks, lines, head);

  // line0 ("line1") unchanged
  assert.equal(map.lineMarks[0], null);
  // line1 ("new2") changed from ["old2", "old3"]
  assert.equal(map.lineMarks[1]?.kind, "changed");
  assert.deepEqual(map.hunkHeadLines[map.lineMarks[1].index], ["old2", "old3"]);
  // line2 ("line4") unchanged
  assert.equal(map.lineMarks[2], null);
  // line3..4 ("addedA", "addedB") replaced ["del5", "del6"] -> changed
  assert.equal(map.lineMarks[3]?.kind, "changed");
  assert.equal(map.lineMarks[4]?.kind, "changed");
  assert.deepEqual(map.hunkHeadLines[map.lineMarks[3].index], ["del5", "del6"]);
  // line5 ("line7") unchanged, with "eof8" deleted after last line
  assert.equal(map.lineMarks[5], null);
  assert.ok(map.deletedAfterLast);
  assert.equal(map.deletedAfterLast.gone, 1);
  assert.deepEqual(map.hunkHeadLines[map.deletedAfterLast.index], ["eof8"]);
});

test("buildGutterMap places mid-file deletion markers before the following line", () => {
  const head = ["a", "b", "c", "d"].join("\n");
  const cur = ["a", "d"].join("\n");
  const { marks, lines } = diff.compare(head, cur);
  const map = gutter.buildGutterMap(marks, lines, head);
  assert.equal(map.lineMarks[0], null);
  assert.equal(map.lineMarks[1], null);
  assert.ok(map.deletedBefore[1]);
  assert.equal(map.deletedBefore[1].gone, 2);
  assert.deepEqual(map.hunkHeadLines[map.deletedBefore[1].index], ["b", "c"]);
});

test("untrackedMarks marks every line of a new file as added", () => {
  const res = gutter.untrackedMarks("one\ntwo\nthree");
  assert.deepEqual(res, { marks: [{ kind: "added", line: 0, count: 3, gone: 0 }], lines: 3 });
  const map = gutter.buildGutterMap(res.marks, res.lines, null);
  assert.equal(map.lineMarks[0]?.kind, "added");
  assert.equal(map.lineMarks[1]?.kind, "added");
  assert.equal(map.lineMarks[2]?.kind, "added");
});

test("buildVisualRows inserts inline hunk peek and wraps long lines cleanly", () => {
  const head = ["keep", "removed1", "removed2", "end"].join("\n");
  const cur = ["keep", "this is a very long line that should wrap onto multiple visual rows"].join("\n");
  const { marks, lines: count } = diff.compare(head, cur);
  const lines = gutter.splitLines(cur);
  const map = gutter.buildGutterMap(marks, count, head);
  const built = gutter.buildVisualRows(lines, map, marks, { wrap: true, columns: 24, peekIndex: 0 });
  const peekKinds = built.rows.filter(r => r.kind.startsWith("peek")).map(r => r.kind);
  assert.deepEqual(peekKinds, ["peek-head", "peek-line", "peek-line", "peek-line"]);
  const codeRows = built.rows.filter(r => r.kind === "code" && r.line === 1);
  assert.ok(codeRows.length >= 2);
  assert.equal(codeRows[0].part, 0);
  assert.equal(codeRows[1].part, 1);
  // Every wrapped fragment retains its git gutter mark
  assert.equal(codeRows[0].mark?.kind, "changed");
  assert.equal(codeRows[1].mark?.kind, "changed");
});

test("expandTabs and lineMatches map UTF-16 find matches onto tab-expanded lines", () => {
  const text = "\tconst x = 1;\n\t\tconst y = 2;";
  const lines = gutter.splitLines(text);
  const matches = [
    { start: 1, end: 6 }, // "const" on line 0
    { start: 16, end: 21 }, // "const" on line 1
  ];
  const byLine = gutter.lineMatches(lines, matches, 1);
  const exp1 = gutter.expandTabs(lines[1].text, 4);
  assert.equal(exp1.display, "        const y = 2;");
  const m1 = byLine.get(1)[0];
  assert.equal(exp1.display.slice(exp1.map[m1.start], exp1.map[m1.end]), "const");
  assert.equal(m1.active, true);
});

test("language highlights JS and LaTeX tokens", () => {
  const jsSpans = gutter.spans("const n = 42; // hi", gutter.language("app.ts"));
  assert.deepEqual(jsSpans.map(s => s.tone), ["keyword", "number", "comment"]);
  const texSpans = gutter.spans("\\section{Intro} % note", gutter.language("chapter1.tex"));
  assert.equal(texSpans[0].tone, "keyword");
  assert.equal(texSpans.at(-1).tone, "comment");
});
