import test from "node:test";
import assert from "node:assert/strict";
import * as pdfMeta from "./pdf-meta.js";

const SAMPLE_XML = `<!DOCTYPE html>
<html><body><doc>
  <page width="600" height="800">
    <flow>
      <block xMin="60" yMin="80" xMax="540" yMax="140">
        <line xMin="60" yMin="80" xMax="400" yMax="100">
          <word xMin="60" yMin="80" xMax="100" yMax="100">面向</word>
          <word xMin="110" yMin="80" xMax="230" yMax="100">Kubernetes</word>
          <word xMin="240" yMin="80" xMax="400" yMax="100">的负载预测</word>
        </line>
        <line xMin="60" yMin="110" xMax="300" yMax="130">
          <word xMin="60" yMin="110" xMax="140" yMax="130">Hello</word>
          <word xMin="150" yMin="110" xMax="260" yMax="130">world&amp;all</word>
        </line>
      </block>
    </flow>
  </page>
</doc></body></html>`;

test("parseBboxLayout normalizes coordinates and unescapes XML entities", () => {
  const layout = pdfMeta.parseBboxLayout(SAMPLE_XML);
  assert.equal(layout.width, 600);
  assert.equal(layout.height, 800);
  assert.equal(layout.lines.length, 2);
  assert.equal(layout.lines[0].words[0].text, "面向");
  assert.ok(Math.abs(layout.lines[0].words[0].x0 - 0.1) < 1e-6);
  assert.equal(layout.lines[1].words[1].text, "world&all");
});

test("buildCharStream subdivides CJK words and supports character-level drag selection", () => {
  const stream = pdfMeta.buildCharStream(pdfMeta.parseBboxLayout(SAMPLE_XML));
  // "面向" (2) + "Kubernetes" (10) + "的负载预测" (5) + "Hello" (5) + "world&all" (9) = 31
  assert.equal(stream.chars.length, 31);

  // Select inside "的负载预测" (indices 13..15 -> "负载预")
  const sub = pdfMeta.selectRange(stream, 13, 15);
  assert.equal(sub.text, "负载预");
  assert.equal(sub.rects.length, 1);

  // Select across words and lines (reverse drag order should still produce reading-order text)
  const cross = pdfMeta.selectRange(stream, 21, 2);
  assert.equal(cross.text, "Kubernetes 的负载预测\nHello");
  assert.equal(cross.rects.length, 2);
});

test("hitTestChar finds exact character under pointer and handles word/line selection", () => {
  const stream = pdfMeta.buildCharStream(pdfMeta.parseBboxLayout(SAMPLE_XML));
  // Center of "Hello" on line 1 (xMin=60..140 -> 0.1..0.233, yMin=110..130 -> 0.1375..0.1625)
  const hit = pdfMeta.hitTestChar(stream, 0.16, 0.15);
  assert.ok(hit >= 17 && hit <= 21);
  const word = pdfMeta.selectWordAt(stream, hit);
  assert.equal(pdfMeta.selectRange(stream, word.start, word.end).text, "Hello");
  const line = pdfMeta.selectLineAt(stream, hit);
  assert.equal(pdfMeta.selectRange(stream, line.start, line.end).text, "Hello world&all");
});

test("buildSelection handles multi-page text selection and merges text cleanly", () => {
  const s1 = pdfMeta.buildCharStream(pdfMeta.parseBboxLayout(SAMPLE_XML));
  const s2 = pdfMeta.buildCharStream(pdfMeta.parseBboxLayout(SAMPLE_XML));
  const map = new Map([[1, s1], [2, s2]]);
  const sel = pdfMeta.buildSelection({ page: 1, char: 22 }, { page: 2, char: 1 }, p => map.get(p));
  assert.equal(sel.text, "world&all\n\n面向");
  assert.equal(sel.byPage.get(1).length, 1);
  assert.equal(sel.byPage.get(2).length, 1);
});

test("outline normalization, collapsing, and active section tracking", () => {
  const items = pdfMeta.normalizeOutline([
    { title: "1. 引言", page: 3, depth: 0 },
    { title: "1.1 背景", page: 3, depth: 1 },
    { title: "1.2 架构", page: 5, depth: 1 },
    { title: "2. 实验", page: 8, depth: 0 },
  ]);
  assert.equal(items[0].hasChildren, true);
  assert.equal(items[1].hasChildren, false);
  assert.equal(items[3].hasChildren, false);

  const folded = pdfMeta.visibleOutline(items, new Set([0]));
  assert.deepEqual(folded.map(i => i.title), ["1. 引言", "2. 实验"]);

  assert.equal(pdfMeta.activeOutlineId(items, 1), null);
  assert.equal(pdfMeta.activeOutlineId(items, 3), 1);
  assert.equal(pdfMeta.activeOutlineId(items, 6), 2);
  assert.equal(pdfMeta.activeOutlineId(items, 10), 3);
});

test("parseMutoolOutline parses tab-indented outline lines", () => {
  const out = pdfMeta.parseMutoolOutline(`"Chapter 1" #page=2\n\t"Section 1.1" #page=3\n"Chapter 2" #page=10\n`);
  assert.equal(out.length, 3);
  assert.equal(out[0].hasChildren, true);
  assert.equal(out[1].depth, 1);
  assert.equal(out[1].page, 3);
});

test("RecentCache retains at most 3 entries in LRU order and returns evicted items", () => {
  const cache = new pdfMeta.RecentCache(3);
  assert.deepEqual(cache.stash("a", { dir: "/a" }), []);
  assert.deepEqual(cache.stash("b", { dir: "/b" }), []);
  assert.deepEqual(cache.stash("c", { dir: "/c" }), []);
  assert.equal(cache.size, 3);

  // Take "a" and re-stash it so "b" becomes the oldest.
  assert.deepEqual(cache.take("a"), { dir: "/a" });
  assert.equal(cache.take("a"), null);
  assert.deepEqual(cache.stash("a", { dir: "/a2" }), []);

  // Adding "d" evicts "b" (oldest), keeping c, a, d.
  assert.deepEqual(cache.stash("d", { dir: "/d" }), [{ dir: "/b" }]);
  assert.equal(cache.size, 3);
  assert.equal(cache.take("b"), null);

  // Replacing an existing key returns the replaced entry.
  assert.deepEqual(cache.stash("c", { dir: "/c2" }), [{ dir: "/c" }]);

  // removeMatching removes matching entries cleanly.
  assert.deepEqual(cache.removeMatching(k => k === "d"), [{ dir: "/d" }]);
  assert.equal(cache.size, 2);

  // clear drains remaining entries.
  assert.deepEqual(cache.clear().map(e => e.dir).sort(), ["/a2", "/c2"]);
  assert.equal(cache.size, 0);
});
