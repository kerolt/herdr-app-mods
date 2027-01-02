// 工作区笔记持久化层。
// 每篇笔记保存为工作区所属机器配置目录下的一个 Markdown 文件：
//   <配置目录>/data/notes/workspaces/<spaceKey>/<noteId>.md
// 本机工作区读写 appHome()，远程工作区经 exec(..., { on: machine }) 读写该机器上的
// ${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app。front matter 保存 id、title 与时间戳。
import { mkdir, unlink, writeFile } from "fs/promises";
import { appHome, checking, exec, readTextFile, setShared } from "herdr";
import {
  createNoteObject,
  normalizeWorkspaceDoc,
  noteToMarkdown,
  parseNoteMarkdown,
  sortNotes,
  workspaceFileKey
} from "./helpers.js";

const writeQueues = new Map();
const remoteHomes = new Map();

// 远端文件操作经 sh 完成，内容与路径都走位置参数，避免拼接进脚本。
const REMOTE_HOME_COMMAND = 'printf %s "${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app"';
const LIST_SCRIPT = 'if [ -d "$1" ]; then ls -1 "$1"; fi';
const PART_SCRIPT = `
mkdir -p "$(dirname "$1")" || exit 1
if [ "$4" = 1 ]; then : > "$2" || exit 1; fi
printf %s "$3" >> "$2" || { rm -f "$2"; exit 1; }`;
const FINISH_SCRIPT = `
cat "$2" > "$1" || { rm -f "$2"; exit 1; }
rm -f "$2"`;
const REMOVE_SCRIPT = 'rm -f -- "$1"';

// 单个参数在 Linux 上约 128 KB 上限，按 UTF-16 单元切分且不切开代理对。
const PIECE = 30000;

export function notesWorkspacesDir() {
  return `${appHome()}/data/notes/workspaces`;
}

export function bumpNotesRevision(detail = {}) {
  if (checking()) return;
  setShared("notes.rev", { at: Date.now(), ...detail });
}

function enqueue(spaceId, fn) {
  const key = String(spaceId ?? "");
  const prev = writeQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  writeQueues.set(key, next);
  next.finally(() => {
    if (writeQueues.get(key) === next) writeQueues.delete(key);
  });
  return next;
}

function spaceContext(space) {
  const spaceId = typeof space === "string" ? space : space?.id;
  if (!spaceId) return null;
  const meta = typeof space === "object" && space ? space : { id: spaceId };
  return { spaceId, meta, machine: meta.machine ?? null, key: workspaceFileKey(spaceId) };
}

async function remoteAppHome(machine) {
  const cached = remoteHomes.get(machine);
  if (cached) return cached;
  const res = await exec("sh", ["-c", REMOTE_HOME_COMMAND], { on: machine, timeout: 8000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `无法读取 ${machine} 的配置目录`);
  const home = res.stdout.trim();
  if (!home) throw new Error(`无法读取 ${machine} 的配置目录`);
  remoteHomes.set(machine, home);
  return home;
}

async function workspaceDir(ctx) {
  if (ctx.machine) return `${await remoteAppHome(ctx.machine)}/data/notes/workspaces/${ctx.key}`;
  return `${notesWorkspacesDir()}/${ctx.key}`;
}

function legacyDocPath(ctx) {
  return `${notesWorkspacesDir()}/${ctx.key}.json`;
}

function splitPieces(text) {
  const out = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + PIECE);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(at, end));
    at = end;
  }
  return out.length ? out : [""];
}

async function listNoteFiles(ctx, dir) {
  const res = await exec("sh", ["-c", LIST_SCRIPT, "sh", dir], { on: ctx.machine, timeout: 20000 });
  if (res.code !== 0) {
    const where = ctx.machine ?? "本机";
    throw new Error(res.stderr.trim() || `无法列出${where}上的笔记目录`);
  }
  return res.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(name => name.endsWith(".md"))
    .sort();
}

async function readAllNotes(ctx) {
  const dir = await workspaceDir(ctx);
  const names = await listNoteFiles(ctx, dir);
  const notes = [];
  for (const name of names) {
    const text = await readTextFile(`${dir}/${name}`, { on: ctx.machine });
    if (text === null) continue;
    notes.push(parseNoteMarkdown(text, name.slice(0, -3)));
  }
  return sortNotes(notes);
}

async function writeRemoteText(machine, path, text) {
  const slash = path.lastIndexOf("/");
  const rand = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const beside = `${path.slice(0, slash + 1)}.${path.slice(slash + 1)}.herdr-${rand}`;
  const parts = splitPieces(text);
  let finished = false;
  try {
    for (let i = 0; i < parts.length; i++) {
      const res = await exec("sh", ["-c", PART_SCRIPT, "sh", path, beside, parts[i], i === 0 ? "1" : "0"], {
        on: machine,
        timeout: 60000
      });
      if (res.code !== 0) throw new Error(res.stderr.trim() || `无法写入 ${machine} 上的笔记文件`);
    }
    const res = await exec("sh", ["-c", FINISH_SCRIPT, "sh", path, beside], { on: machine, timeout: 60000 });
    if (res.code !== 0) throw new Error(res.stderr.trim() || `无法写入 ${machine} 上的笔记文件`);
    finished = true;
  } finally {
    if (!finished) {
      const res = await exec("sh", ["-c", REMOVE_SCRIPT, "sh", beside], { on: machine, timeout: 10000 });
      if (res.code !== 0) throw new Error(res.stderr.trim() || `无法清理 ${machine} 上的临时文件`);
    }
  }
}

async function removeRemotePath(machine, path) {
  const res = await exec("sh", ["-c", REMOVE_SCRIPT, "sh", path], { on: machine, timeout: 10000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `无法删除 ${machine} 上的笔记文件`);
}

async function writeNoteFile(ctx, note) {
  if (checking()) return;
  const dir = await workspaceDir(ctx);
  const path = `${dir}/${workspaceFileKey(note.id)}.md`;
  const text = noteToMarkdown(note);
  if (!ctx.machine) {
    await mkdir(dir, { recursive: true });
    await writeFile(path, text);
    return;
  }
  await writeRemoteText(ctx.machine, path, text);
}

async function readNote(ctx, noteId) {
  const dir = await workspaceDir(ctx);
  const text = await readTextFile(`${dir}/${workspaceFileKey(noteId)}.md`, { on: ctx.machine });
  if (text === null) return null;
  return parseNoteMarkdown(text, noteId);
}

// 旧版本把整空间笔记保存在本机 data/notes/workspaces/<spaceKey>.json。
async function migrateLegacyNotes(ctx) {
  const path = legacyDocPath(ctx);
  const raw = await readTextFile(path);
  if (raw === null) return null;
  const doc = normalizeWorkspaceDoc(JSON.parse(raw), ctx.meta);
  for (const note of doc.notes) await writeNoteFile(ctx, note);
  await unlink(path);
  return doc.notes;
}

export async function workspaceNotePath(space, noteId) {
  const ctx = spaceContext(space);
  if (!ctx || !noteId) return null;
  const dir = await workspaceDir(ctx);
  return `${dir}/${workspaceFileKey(noteId)}.md`;
}

export async function loadWorkspaceNotes(space) {
  const ctx = spaceContext(space);
  if (!ctx) return [];
  return enqueue(ctx.spaceId, async () => {
    const notes = await readAllNotes(ctx);
    if (notes.length > 0) return notes;
    const migrated = await migrateLegacyNotes(ctx);
    return migrated ?? [];
  });
}

export function createWorkspaceNote(space, { title = "", content = "" } = {}) {
  const ctx = spaceContext(space);
  if (!ctx) return Promise.resolve(null);

  return enqueue(ctx.spaceId, async () => {
    const note = createNoteObject({ title, content });
    await writeNoteFile(ctx, note);
    bumpNotesRevision({ spaceId: ctx.spaceId, noteId: note.id, op: "create" });
    return note;
  });
}

export function updateWorkspaceNote(space, noteId, patch) {
  const ctx = spaceContext(space);
  if (!ctx || !noteId) return Promise.resolve(null);

  return enqueue(ctx.spaceId, async () => {
    const prev = await readNote(ctx, noteId);
    if (!prev) return null;
    const nextTitle = patch.title !== undefined ? String(patch.title) : prev.title;
    const nextContent = patch.content !== undefined ? String(patch.content) : prev.content;
    if (nextTitle === prev.title && nextContent === prev.content) {
      return prev;
    }
    const updated = {
      ...prev,
      title: nextTitle,
      content: nextContent,
      updatedAt: Date.now()
    };
    await writeNoteFile(ctx, updated);
    bumpNotesRevision({ spaceId: ctx.spaceId, noteId, op: "update" });
    return updated;
  });
}

export function deleteWorkspaceNote(space, noteId) {
  const ctx = spaceContext(space);
  if (!ctx || !noteId) return Promise.resolve(false);

  return enqueue(ctx.spaceId, async () => {
    const dir = await workspaceDir(ctx);
    const path = `${dir}/${workspaceFileKey(noteId)}.md`;
    const existing = await readTextFile(path, { on: ctx.machine });
    if (existing === null) return false;
    if (!checking()) {
      if (ctx.machine) await removeRemotePath(ctx.machine, path);
      else await unlink(path);
    }
    bumpNotesRevision({ spaceId: ctx.spaceId, noteId, op: "delete" });
    return true;
  });
}
