import test from "node:test";
import assert from "node:assert/strict";
import {
  createNoteObject,
  deriveNoteExcerpt,
  deriveNoteTitle,
  filterNotes,
  formatRelativeTime,
  normalizeWorkspaceDoc,
  noteToMarkdown,
  parseNoteMarkdown,
  pickSpaceTerminal,
  sortNotes,
  workspaceFileKey
} from "./helpers.js";

test("workspaceFileKey produces safe injective keys for local and remote spaces", () => {
  const localKey = workspaceFileKey("sp052fb9d3db11ba18ef85469ff249441f");
  const remoteKey = workspaceFileKey("fedora/spbecb96ebd83bd65a46386d0422a75342");
  const underscoreKey = workspaceFileKey("fedora_s_spbecb96ebd83bd65a46386d0422a75342");

  assert.equal(localKey, "sp052fb9d3db11ba18ef85469ff249441f");
  assert.equal(remoteKey, "fedora_s_spbecb96ebd83bd65a46386d0422a75342");
  assert.notEqual(remoteKey, underscoreKey);
  assert.ok(!/[\\/:*?"<>|]/.test(remoteKey));
});

test("deriveNoteTitle prefers explicit title, then first markdown heading/line", () => {
  assert.equal(deriveNoteTitle({ title: "部署清单", content: "# 其他标题" }), "部署清单");
  assert.equal(deriveNoteTitle({ title: "", content: "\n# **实验** 记录\n正文" }), "实验 记录");
  assert.equal(deriveNoteTitle({ title: "", content: "- [x] 修复远端同步" }), "修复远端同步");
  assert.equal(deriveNoteTitle({ title: "", content: "   \n   " }), "无标题笔记");
});

test("deriveNoteExcerpt strips markdown syntax and avoids repeating derived title", () => {
  const note = {
    title: "",
    content: "# 实验记录\n\n- **指标**: [MAE 0.0142](https://example.com)\n- `make pdf` 编译通过"
  };
  const excerpt = deriveNoteExcerpt(note);
  assert.ok(!excerpt.startsWith("实验记录"));
  assert.ok(excerpt.includes("指标: MAE 0.0142"));
  assert.ok(excerpt.includes("make pdf 编译通过"));

  const withTitle = {
    title: "自定义标题",
    content: "# 第一行也保留\n第二行内容"
  };
  assert.ok(deriveNoteExcerpt(withTitle).includes("第一行也保留"));

  const withSameTitle = {
    title: "实验记录",
    content: "# 实验记录\n第二行内容"
  };
  assert.equal(deriveNoteExcerpt(withSameTitle), "第二行内容");
});

test("formatRelativeTime handles recent and older timestamps", () => {
  const now = new Date(2026, 11, 31, 10, 30, 0).getTime();
  assert.equal(formatRelativeTime(now - 20_000, now), "刚刚");
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5 分钟前");
  assert.equal(formatRelativeTime(new Date(2026, 11, 31, 8, 5, 0).getTime(), now), "08:05");
  assert.equal(formatRelativeTime(new Date(2026, 11, 30, 21, 15, 0).getTime(), now), "昨天 21:15");
  assert.equal(formatRelativeTime(new Date(2025, 5, 1, 9, 0, 0).getTime(), now), "2025-06-01");
});

test("filterNotes and sortNotes order by updatedAt desc and match title/content", () => {
  const a = createNoteObject({ title: "Alpha", content: "docker compose", now: 1000 });
  const b = createNoteObject({ title: "Beta", content: "latex thesis", now: 2000 });
  assert.deepEqual(
    sortNotes([a, b]).map(n => n.id),
    [b.id, a.id]
  );
  assert.deepEqual(
    filterNotes([a, b], "DOCKER").map(n => n.id),
    [a.id]
  );
  assert.deepEqual(
    filterNotes([a, b], "beta").map(n => n.id),
    [b.id]
  );
});

test("noteToMarkdown and parseNoteMarkdown round-trip title, timestamps and body", () => {
  const note = {
    id: "note_abc_1",
    title: '部署 "清单"',
    content: "# 步骤\n\n---\n保留分隔线\n",
    createdAt: 1767225600000,
    updatedAt: 1767229200000
  };

  const markdown = noteToMarkdown(note);
  assert.ok(markdown.startsWith('---\nid: "note_abc_1"\n'));
  assert.deepEqual(parseNoteMarkdown(markdown), note);

  const empty = { id: "n2", title: "", content: "", createdAt: 10, updatedAt: 10 };
  assert.deepEqual(parseNoteMarkdown(noteToMarkdown(empty)), empty);
});

test("parseNoteMarkdown keeps markdown without front matter intact", () => {
  const parsed = parseNoteMarkdown("# 纯文本笔记\n内容", "note_fallback");
  assert.equal(parsed.id, "note_fallback");
  assert.equal(parsed.content, "# 纯文本笔记\n内容");
  assert.equal(parsed.title, "");
});

test("pickSpaceTerminal prefers focused terminal, then agent, then tab panes", () => {
  const spaceId = "sp1";
  const spaces = [
    {
      id: spaceId,
      tabs: [
        { id: "t2", index: 2, active: false },
        { id: "t1", index: 1, active: true }
      ]
    }
  ];
  const panes = [
    { tab: "t1", terminal: null },
    { tab: "t2", terminal: "t9" }
  ];

  assert.equal(
    pickSpaceTerminal({ focused: { space: spaceId, terminal: "t3", agent: null }, agents: [], spaces, panes }, spaceId),
    "t3"
  );
  assert.equal(
    pickSpaceTerminal(
      {
        focused: { space: spaceId, terminal: null, agent: null },
        agents: [{ address: "t7", space: spaceId, focused: false }],
        spaces,
        panes
      },
      spaceId
    ),
    "t7"
  );
  assert.equal(
    pickSpaceTerminal({ focused: { space: "other", terminal: "t1" }, agents: [], spaces, panes }, spaceId),
    "t9"
  );
  assert.equal(
    pickSpaceTerminal({ focused: null, agents: [], spaces, panes: [{ tab: "t1", terminal: null }] }, spaceId),
    null
  );
});

test("normalizeWorkspaceDoc sanitizes malformed input", () => {
  const doc = normalizeWorkspaceDoc(
    {
      notes: [{ id: "n1", title: "T", content: "C", createdAt: 100, updatedAt: 200 }, { id: "", title: "bad" }, null]
    },
    { id: "fedora/sp1", name: "thesis", machine: "fedora", folder: "/home/u/thesis" }
  );
  assert.equal(doc.spaceId, "fedora/sp1");
  assert.equal(doc.machine, "fedora");
  assert.equal(doc.notes.length, 1);
  assert.equal(doc.notes[0].id, "n1");
});
