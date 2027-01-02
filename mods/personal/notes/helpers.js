// Pure workspace note helpers (no Herdr host imports so Node tests can run directly).

export function workspaceFileKey(spaceId) {
  const raw = String(spaceId ?? "").trim();
  if (!raw) return "default";
  return raw.replace(/[^A-Za-z0-9.-]/g, ch => {
    if (ch === "_") return "__";
    if (ch === "/") return "_s_";
    return `_x${ch.charCodeAt(0).toString(16)}_`;
  });
}

function stripInlineMarkdown(line) {
  return String(line ?? "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function stripBlockPrefix(line) {
  return String(line ?? "")
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .trim();
}

function firstMeaningfulLineIndex(lines) {
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || /^```/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) continue;
    const clean = stripInlineMarkdown(stripBlockPrefix(trimmed));
    if (clean) return i;
  }
  return -1;
}

export function deriveNoteTitle(note) {
  const explicit = String(note?.title ?? "").trim();
  if (explicit) return explicit.length > 60 ? `${explicit.slice(0, 60)}…` : explicit;

  const lines = String(note?.content ?? "").split(/\r?\n/);
  const idx = firstMeaningfulLineIndex(lines);
  if (idx >= 0) {
    const clean = stripInlineMarkdown(stripBlockPrefix(lines[idx]));
    if (clean) return clean.length > 60 ? `${clean.slice(0, 60)}…` : clean;
  }
  return "无标题笔记";
}

export function deriveNoteExcerpt(note, maxLen = 110) {
  const explicitTitle = String(note?.title ?? "").trim();
  const lines = String(note?.content ?? "").split(/\r?\n/);
  const firstIdx = firstMeaningfulLineIndex(lines);
  let skipIdx = -1;
  if (!explicitTitle) {
    skipIdx = firstIdx;
  } else if (firstIdx >= 0) {
    const firstClean = stripInlineMarkdown(stripBlockPrefix(lines[firstIdx]));
    if (firstClean === explicitTitle) skipIdx = firstIdx;
  }

  const parts = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (i === skipIdx) continue;
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed)) continue;
    const cleaned = inFence ? trimmed : stripInlineMarkdown(stripBlockPrefix(trimmed));
    if (cleaned) parts.push(cleaned);
    if (parts.join(" ").length >= maxLen + 20) break;
  }

  const joined = parts.join(" · ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  return joined.length > maxLen ? `${joined.slice(0, maxLen).trimEnd()}…` : joined;
}

export function formatRelativeTime(ms, now = Date.now()) {
  const ts = Number(ms);
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const diff = Math.max(0, now - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;

  const d = new Date(ts);
  const n = new Date(now);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const sameYear = d.getFullYear() === n.getFullYear();
  const sameDay = sameYear && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  if (sameDay) return `${hh}:${mm}`;

  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${hh}:${mm}`;

  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  if (sameYear) return `${mo}-${day} ${hh}:${mm}`;
  return `${d.getFullYear()}-${mo}-${day}`;
}

export function sortNotes(notes) {
  return [...(notes ?? [])].sort((a, b) => {
    const ua = Number(a?.updatedAt) || 0;
    const ub = Number(b?.updatedAt) || 0;
    if (ub !== ua) return ub - ua;
    return (Number(b?.createdAt) || 0) - (Number(a?.createdAt) || 0);
  });
}

export function filterNotes(notes, query) {
  const q = String(query ?? "")
    .trim()
    .toLowerCase();
  if (!q) return sortNotes(notes);
  return sortNotes(notes).filter(n => {
    const title = deriveNoteTitle(n).toLowerCase();
    const rawTitle = String(n?.title ?? "").toLowerCase();
    const content = String(n?.content ?? "").toLowerCase();
    return title.includes(q) || rawTitle.includes(q) || content.includes(q);
  });
}

export function createNoteObject({ title = "", content = "", now = Date.now() } = {}) {
  const rand = Math.random().toString(16).slice(2, 8);
  return {
    id: `note_${now.toString(36)}_${rand}`,
    title: String(title ?? ""),
    content: String(content ?? ""),
    createdAt: now,
    updatedAt: now
  };
}

function parseFrontValue(raw) {
  if (raw.startsWith('"')) return JSON.parse(raw);
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

// 每篇笔记保存为一个带 front matter 的 Markdown 文件，正文原样保留。
export function noteToMarkdown(note) {
  const createdAt = Number(note?.createdAt) || 0;
  const updatedAt = Number(note?.updatedAt) || createdAt;
  const front = [
    "---",
    `id: ${JSON.stringify(String(note?.id ?? ""))}`,
    `title: ${JSON.stringify(String(note?.title ?? ""))}`,
    `createdAt: ${createdAt}`,
    `updatedAt: ${updatedAt}`,
    "---",
    ""
  ].join("\n");
  return `${front}${String(note?.content ?? "")}`;
}

export function parseNoteMarkdown(text, fallbackId = "") {
  const raw = String(text ?? "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!match) {
    const now = Date.now();
    return { id: String(fallbackId ?? ""), title: "", content: raw, createdAt: now, updatedAt: now };
  }

  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep < 0) continue;
    meta[line.slice(0, sep).trim()] = parseFrontValue(line.slice(sep + 1).trim());
  }

  const id = typeof meta.id === "string" && meta.id ? meta.id : String(fallbackId ?? "");
  const createdAt = Number(meta.createdAt) || 0;
  return {
    id,
    title: typeof meta.title === "string" ? meta.title : "",
    content: raw.slice(match[0].length),
    createdAt,
    updatedAt: Number(meta.updatedAt) || createdAt
  };
}

// 选择当前工作区用于接收笔记路径的终端：聚焦终端优先，其次工作区内的 agent，再其次标签页中的终端。
export function pickSpaceTerminal(target, spaceId) {
  const focus = target?.focused;
  if (focus?.space === spaceId) {
    const focusedTerminal = focus.terminal ?? focus.agent;
    if (focusedTerminal) return focusedTerminal;
  }
  const spaceAgents = (target?.agents ?? []).filter(agent => agent.space === spaceId);
  const agent = spaceAgents.find(item => item.focused) ?? spaceAgents[0];
  if (agent?.address) return agent.address;

  const space = (target?.spaces ?? []).find(item => item.id === spaceId);
  const tabs = [...(space?.tabs ?? [])].sort(
    (a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || (a.index ?? 0) - (b.index ?? 0)
  );
  for (const tab of tabs) {
    const pane = (target?.panes ?? []).find(item => item.tab === tab.id && item.terminal);
    if (pane) return pane.terminal;
  }
  return null;
}

export function normalizeWorkspaceDoc(raw, spaceMeta = {}) {
  const notes = Array.isArray(raw?.notes)
    ? raw.notes
        .filter(item => item && typeof item === "object" && typeof item.id === "string" && item.id)
        .map(item => {
          const createdAt = Number(item.createdAt) || Date.now();
          const updatedAt = Number(item.updatedAt) || createdAt;
          return {
            id: item.id,
            title: typeof item.title === "string" ? item.title : "",
            content: typeof item.content === "string" ? item.content : "",
            createdAt,
            updatedAt
          };
        })
    : [];

  return {
    version: 1,
    spaceId: spaceMeta.id ?? raw?.spaceId ?? "",
    spaceName: spaceMeta.name ?? raw?.spaceName ?? "",
    machine: spaceMeta.machine ?? raw?.machine ?? null,
    folder: spaceMeta.folder ?? raw?.folder ?? "",
    notes: sortNotes(notes)
  };
}
