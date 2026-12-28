// 工作区笔记本地持久化层。
// 所有笔记均保存在本机 ~/.config/herdr-app/data/notes/workspaces/ 下，绝不写入本地或远端工作区目录。
import { mkdir, readFile, writeFile } from "fs/promises";
import { appHome, checking, setShared } from "herdr";
import {
  createNoteObject,
  normalizeWorkspaceDoc,
  sortNotes,
  workspaceFileKey,
} from "./helpers.mjs";

const writeQueues = new Map();

export function notesWorkspacesDir() {
  return `${appHome()}/data/notes/workspaces`;
}

export function workspaceNotesPath(spaceId) {
  return `${notesWorkspacesDir()}/${workspaceFileKey(spaceId)}.json`;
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

async function readDocRaw(spaceId, spaceMeta) {
  const path = workspaceNotesPath(spaceId);
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text);
    return normalizeWorkspaceDoc(parsed, spaceMeta);
  } catch {
    return normalizeWorkspaceDoc(null, spaceMeta);
  }
}

async function writeDocRaw(spaceId, doc) {
  if (checking()) return;
  await mkdir(notesWorkspacesDir(), { recursive: true });
  const path = workspaceNotesPath(spaceId);
  const payload = JSON.stringify(doc, null, 2) + "\n";
  await writeFile(path, payload);
}

export async function loadWorkspaceNotes(space) {
  const spaceId = typeof space === "string" ? space : space?.id;
  if (!spaceId) return [];
  const meta = typeof space === "object" && space ? space : { id: spaceId };
  const doc = await readDocRaw(spaceId, meta);
  return doc.notes;
}

export function createWorkspaceNote(space, { title = "", content = "" } = {}) {
  const spaceId = typeof space === "string" ? space : space?.id;
  if (!spaceId) return Promise.resolve(null);
  const meta = typeof space === "object" && space ? space : { id: spaceId };

  return enqueue(spaceId, async () => {
    const doc = await readDocRaw(spaceId, meta);
    const note = createNoteObject({ title, content });
    doc.notes = sortNotes([note, ...doc.notes]);
    await writeDocRaw(spaceId, doc);
    bumpNotesRevision({ spaceId, noteId: note.id, op: "create" });
    return note;
  });
}

export function updateWorkspaceNote(space, noteId, patch) {
  const spaceId = typeof space === "string" ? space : space?.id;
  if (!spaceId || !noteId) return Promise.resolve(null);
  const meta = typeof space === "object" && space ? space : { id: spaceId };

  return enqueue(spaceId, async () => {
    const doc = await readDocRaw(spaceId, meta);
    const idx = doc.notes.findIndex((n) => n.id === noteId);
    if (idx < 0) return null;
    const prev = doc.notes[idx];
    const nextTitle = patch.title !== undefined ? String(patch.title) : prev.title;
    const nextContent = patch.content !== undefined ? String(patch.content) : prev.content;
    if (nextTitle === prev.title && nextContent === prev.content) {
      return prev;
    }
    const updated = {
      ...prev,
      title: nextTitle,
      content: nextContent,
      updatedAt: Date.now(),
    };
    const nextNotes = [...doc.notes];
    nextNotes[idx] = updated;
    doc.notes = sortNotes(nextNotes);
    await writeDocRaw(spaceId, doc);
    bumpNotesRevision({ spaceId, noteId, op: "update" });
    return updated;
  });
}

export function deleteWorkspaceNote(space, noteId) {
  const spaceId = typeof space === "string" ? space : space?.id;
  if (!spaceId || !noteId) return Promise.resolve(false);
  const meta = typeof space === "object" && space ? space : { id: spaceId };

  return enqueue(spaceId, async () => {
    const doc = await readDocRaw(spaceId, meta);
    const before = doc.notes.length;
    doc.notes = doc.notes.filter((n) => n.id !== noteId);
    if (doc.notes.length === before) return false;
    await writeDocRaw(spaceId, doc);
    bumpNotesRevision({ spaceId, noteId, op: "delete" });
    return true;
  });
}
