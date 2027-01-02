import test from "node:test";
import assert from "node:assert/strict";
import * as core from "./git-diff-core.js";

const SAMPLE = [
  "diff --git a/src/app.js b/src/app.js",
  "index 1234567..89abcdef 100644",
  "--- a/src/app.js",
  "+++ b/src/app.js",
  "@@ -10,4 +10,5 @@ function run()",
  " const a = 1;",
  "-const b = oldName(a);",
  "+const b = newName(a);",
  "+const c = b + 1;",
  " return b;",
].join("\n");

test("parseDiff parses hunks, counts, oldBlob, and stageable hunk patch", () => {
  const parsed = core.parseDiff(SAMPLE, true);
  assert.equal(parsed.hunks.length, 1);
  assert.equal(parsed.oldBlob, "1234567");
  assert.deepEqual(core.diffCounts(parsed), { add: 2, del: 1 });
  const patch = core.hunkPatch(parsed, 0);
  assert.ok(patch && patch.includes("@@ -10,4 +10,5 @@"));
});

test("unifiedRows and splitRows pair deleted and added lines for word diff", () => {
  const parsed = core.parseDiff(SAMPLE);
  const uni = core.unifiedRows(parsed);
  const delRow = uni.find(r => r.kind === "-");
  const addRow = uni.find(r => r.kind === "+");
  assert.equal(delRow.pair, "const b = newName(a);");
  assert.equal(addRow.pair, "const b = oldName(a);");

  const spans = core.wordDiff(addRow.text, addRow.pair);
  assert.deepEqual(spans, [[10, 17]]);
  assert.equal(addRow.text.slice(10, 17), "newName");

  const sp = core.splitRows(parsed);
  const paired = sp.find(r => r.left?.kind === "-" && r.right?.kind === "+");
  assert.ok(paired);
  assert.equal(paired.left.n, 11);
  assert.equal(paired.right.n, 11);
});

test("diffTabId and diffTabLabel produce distinct VS Code-style tab identities and labels", () => {
  const unstaged = { root: "/repo", on: null, source: { kind: "work" }, path: "src/app.js", group: "unstaged" };
  const staged = { root: "/repo", on: null, source: { kind: "work" }, path: "src/app.js", group: "staged" };
  const commit = { root: "/repo", on: null, source: { kind: "commit", sha: "abcdef1234567" }, path: "src/app.js" };
  assert.notEqual(core.diffTabId(unstaged), core.diffTabId(staged));
  assert.notEqual(core.diffTabId(unstaged), core.diffTabId(commit));
  assert.equal(core.diffTabLabel(unstaged).label, "app.js (Diff)");
  assert.equal(core.diffTabLabel(staged).label, "app.js (Staged)");
  assert.equal(core.diffTabLabel(commit).label, "app.js (abcdef1)");
});

test("parseHistoryLog parses commit metadata and renamed paths", () => {
  const log = "\x1eabcdef1234567\x00parent1234567\x00Alice\x001700000000\x00Rename file\x00R100\x00old.js\x00new.js\x00";
  const steps = core.parseHistoryLog(log);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].sha, "abcdef1234567");
  assert.equal(steps[0].mark, "R");
  assert.equal(steps[0].from, "old.js");
  assert.equal(steps[0].path, "new.js");
});
