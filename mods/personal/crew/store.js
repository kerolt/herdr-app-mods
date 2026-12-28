// 数据持久化层：管理角色预设（presets.json）、编制运行时状态（state.json）与结构化事件流（events.jsonl）。
// 所有状态落盘在 ~/.config/herdr-app/data/crew/ 下，并通过 shared("crew.rev") 通知多个 mod 副本实时同步。
import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from "fs/promises";
import { appHome, setShared } from "herdr";

export function crewDataRoot() {
  return `${appHome()}/data/crew`;
}

export function presetsPath() {
  return `${crewDataRoot()}/presets.json`;
}

export function crewsDir() {
  return `${crewDataRoot()}/crews`;
}

export function crewDirOf(crewId) {
  return `${crewsDir()}/${crewId}`;
}

export function crewCtlPath() {
  return `${appHome()}/mods/crew/bin/crew-ctl`;
}

export const DEFAULT_PRESETS = {
  version: 1,
  defaults: {
    isolation: "worktree",
    workerDisplay: "background", // "background" (默认按需 Peek) | "tab" (同时打开可见 Tab)
  },
  roles: [
    {
      id: "arch-gemini",
      name: "架构师 · Gemini",
      role: "lead",
      tier: "premium",
      harness: "agy",
      provider: "",
      model: "gemini-4-neon-high",
      thinking: "",
      extraArgs: [],
      prompt:
        "你担任项目架构师与负责人（Lead）。先充分阅读仓库结构和需求，将任务拆解为边界清晰、互不冲突的小模块；优先把具体编码、测试和机械改动派发给额度充裕的编码牛马执行，你聚焦于架构设计、派单验收与严格 Code Review。",
    },
    {
      id: "arch-gpt",
      name: "架构师 · GPT",
      role: "lead",
      tier: "premium",
      harness: "codex",
      provider: "magpie",
      model: "codex/gpt-6.2-sol",
      thinking: "",
      extraArgs: [],
      prompt:
        "你担任项目技术负责人与严苛审阅官（Lead）。负责制定清晰接口契约、拆分互不重叠的文件范围并派单给编码牛马；收到汇报后务必核查 diff 与测试结果，不达标则明确指出问题打回返工。",
    },
    {
      id: "arch-gpt-pi",
      name: "架构师 · Pi GPT",
      role: "lead",
      tier: "premium",
      harness: "pi",
      provider: "magpie",
      model: "codex/gpt-6.3-astra",
      thinking: "high",
      extraArgs: [],
      prompt:
        "你担任项目架构师（Lead），使用高质量推理规划整体方案、把控关键接口并审阅编码牛马交付的代码。",
    },
    {
      id: "coder-ds-pi",
      name: "编码牛马 · DeepSeek",
      role: "worker",
      tier: "abundant",
      harness: "pi",
      provider: "magpie",
      model: "oc/deepseek-v4.1-flash",
      thinking: "medium",
      extraArgs: [],
      prompt:
        "你担任专注高效的编码执行者（Worker）。严格按架构师下发的任务书和允许路径范围编写代码并运行验证命令；不要擅自扩大修改面，完成后立即通过 crew-ctl report 向架构师汇报。",
    },
    {
      id: "coder-kimi-pi",
      name: "编码牛马 · Kimi",
      role: "worker",
      tier: "abundant",
      harness: "pi",
      provider: "magpie",
      model: "kimi/k3.2-flash",
      thinking: "medium",
      extraArgs: [],
      prompt:
        "你担任专注高效的编码执行者（Worker），擅长按规范实现组件、重构与补全测试。严格遵守文件范围限制，完成后立刻使用 crew-ctl report 汇报结果与改动文件。",
    },
    {
      id: "coder-oc-ds",
      name: "编码牛马 · OpenCode",
      role: "worker",
      tier: "abundant",
      harness: "opencode",
      provider: "",
      model: "opencode/deepseek-v4.1-flash-free",
      thinking: "",
      extraArgs: [],
      prompt:
        "你担任编码执行者（Worker）。严格按任务书执行，严禁与其他编码成员交互，完成或阻塞时使用 crew-ctl report 向架构师汇报。",
    },
  ],
  templates: [
    {
      id: "tpl-standard",
      name: "标准小队（1 架构师 + 2 牛马）",
      description: "Gemini 负责规划与审阅，DeepSeek + Kimi 并行干活",
      leadRoleId: "arch-gemini",
      workerRoleIds: ["coder-ds-pi", "coder-kimi-pi"],
    },
    {
      id: "tpl-light",
      name: "轻量双人（1 架构师 + 1 牛马）",
      description: "Gemini 规划审阅 + DeepSeek 单线高效执行",
      leadRoleId: "arch-gemini",
      workerRoleIds: ["coder-ds-pi"],
    },
    {
      id: "tpl-gpt",
      name: "GPT 强控小队（1 GPT + 2 牛马）",
      description: "Codex GPT 统筹把关 + DeepSeek & Kimi 并行实现",
      leadRoleId: "arch-gpt",
      workerRoleIds: ["coder-ds-pi", "coder-kimi-pi"],
    },
  ],
};

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export function bumpCrewRevision() {
  setShared("crew.rev", Date.now());
}

export async function ensureDirs() {
  await mkdir(crewsDir(), { recursive: true });
}

export async function loadPresets() {
  try {
    const raw = await readFile(presetsPath(), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.roles) && Array.isArray(parsed.templates)) {
      return {
        version: parsed.version ?? 1,
        defaults: {
          isolation: parsed.defaults?.isolation ?? "worktree",
          workerDisplay: parsed.defaults?.workerDisplay ?? "background",
        },
        roles: parsed.roles,
        templates: parsed.templates,
      };
    }
  } catch {}
  const initial = clone(DEFAULT_PRESETS);
  try {
    await savePresets(initial, false);
  } catch {}
  return initial;
}

export async function savePresets(presets, notify = true) {
  await ensureDirs();
  await writeFile(presetsPath(), JSON.stringify(presets, null, 2), "utf8");
  if (notify) bumpCrewRevision();
}

export async function listCrews() {
  await ensureDirs();
  let entries = [];
  try {
    entries = await readdir(crewsDir());
  } catch {
    return [];
  }
  const out = [];
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    try {
      const raw = await readFile(`${crewsDir()}/${name}/state.json`, "utf8");
      const state = JSON.parse(raw);
      if (state && state.id) out.push(state);
    } catch {}
  }
  return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export async function loadCrew(crewId) {
  if (!crewId) return null;
  try {
    const raw = await readFile(`${crewDirOf(crewId)}/state.json`, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function saveCrew(state, notify = true) {
  const dir = crewDirOf(state.id);
  await mkdir(`${dir}/briefs`, { recursive: true });
  await writeFile(`${dir}/state.json`, JSON.stringify(state, null, 2), "utf8");
  if (notify) bumpCrewRevision();
}

export async function appendCrewEvent(crewId, event, notify = true) {
  const dir = crewDirOf(crewId);
  await mkdir(dir, { recursive: true });
  const ev = {
    id: `ev_${Math.random().toString(16).slice(2, 10)}`,
    at: Date.now(),
    ...event,
  };
  let existing = "";
  try {
    existing = await readFile(`${dir}/events.jsonl`, "utf8");
  } catch {}
  await writeFile(`${dir}/events.jsonl`, `${existing}${JSON.stringify(ev)}\n`, "utf8");
  if (notify) bumpCrewRevision();
  return ev;
}

export async function loadCrewEvents(crewId, limit = 120) {
  if (!crewId) return [];
  try {
    const raw = await readFile(`${crewDirOf(crewId)}/events.jsonl`, "utf8");
    const lines = raw.split("\n").filter((l) => l.trim());
    const slice = lines.slice(-limit);
    const out = [];
    for (const line of slice) {
      try {
        out.push(JSON.parse(line));
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

// 递归删除编制目录（Herdr 内置 fs/promises 提供 unlink / rmdir，不含 rm）
async function removeDirRecursive(dir) {
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      await removeDirRecursive(full);
    } else {
      await unlink(full).catch(() => {});
    }
  }
  await rmdir(dir).catch(() => {});
}

export async function deleteCrewData(crewId) {
  if (!crewId) return;
  await removeDirRecursive(crewDirOf(crewId));
  bumpCrewRevision();
}

export function findCrewForSpace(crews, spaceId, folder) {
  if (!Array.isArray(crews) || !crews.length) return null;
  const bySpace = crews.find((c) => c.spaceId && c.spaceId === spaceId && !c.archived);
  if (bySpace) return bySpace;
  if (folder) {
    const byFolder = crews.find((c) => c.folder && c.folder === folder && !c.archived);
    if (byFolder) return byFolder;
  }
  return null;
}
