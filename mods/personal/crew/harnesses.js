// Agent Harness 适配层：统一构造 agy / codex / pi / opencode / custom 启动命令，并支持自动探测本机已配置的真实模型。
import { exec, home, readTextFile } from "herdr";

export const HARNESS_LIST = [
  {
    id: "agy",
    label: "Antigravity (agy)",
    short: "agy",
    icon: "icons/antigravity.svg",
    tint: false,
    supportsProvider: false,
    supportsThinking: false,
    hint: "Gemini Pro / Claude 订阅（适合架构师）",
  },
  {
    id: "codex",
    label: "Codex CLI",
    short: "codex",
    icon: "icons/codex.svg",
    tint: false,
    supportsProvider: false,
    supportsThinking: false,
    hint: "自动注入 --no-daemon；支持 GPT Plus / magpie",
  },
  {
    id: "pi",
    label: "Pi Agent",
    short: "pi",
    icon: "icons/pi.svg",
    tint: true,
    supportsProvider: true,
    supportsThinking: true,
    hint: "支持 magpie 下的 DeepSeek / Kimi / GPT 模型",
  },
  {
    id: "opencode",
    label: "OpenCode",
    short: "opencode",
    icon: "icons/opencode.svg",
    tint: true,
    supportsProvider: false,
    supportsThinking: false,
    hint: "OpenCode Go / Free 模型通道",
  },
  {
    id: "custom",
    label: "自定义命令",
    short: "custom",
    icon: "icons/pi.svg",
    tint: true,
    supportsProvider: false,
    supportsThinking: false,
    hint: "自定义可执行文件与参数",
  },
];

export const THINKING_LEVELS = ["", "off", "minimal", "low", "medium", "high", "xhigh"];

export function harnessMeta(id) {
  return HARNESS_LIST.find((h) => h.id === id) ?? HARNESS_LIST[HARNESS_LIST.length - 1];
}

export function buildHarnessArgv(preset) {
  const extra = Array.isArray(preset.extraArgs)
    ? preset.extraArgs.filter((x) => typeof x === "string" && x.trim())
    : typeof preset.extraArgs === "string"
      ? preset.extraArgs.trim().split(/\s+/).filter(Boolean)
      : [];

  switch (preset.harness) {
    case "agy": {
      const argv = ["agy"];
      if (preset.model) argv.push("--model", preset.model);
      return [...argv, ...extra];
    }
    case "codex": {
      // Herdr Core 铁律：Codex 必须带 --no-daemon，避免脱离 hc 管理
      const argv = ["codex", "--no-daemon"];
      if (preset.model) argv.push("-m", preset.model);
      return [...argv, ...extra];
    }
    case "pi": {
      const argv = ["pi"];
      if (preset.provider) argv.push("--provider", preset.provider);
      if (preset.model) argv.push("--model", preset.model);
      if (preset.thinking) argv.push("--thinking", preset.thinking);
      return [...argv, ...extra];
    }
    case "opencode": {
      const argv = ["opencode"];
      if (preset.model) argv.push("-m", preset.model);
      return [...argv, ...extra];
    }
    default: {
      const raw = (preset.model || "").trim();
      const parts = raw ? raw.split(/\s+/) : ["zsh"];
      return [...parts, ...extra];
    }
  }
}

export function formatCommandPreview(preset) {
  return buildHarnessArgv(preset).join(" ");
}

export async function discoverModels(harness, on = null) {
  const items = [];
  if (harness === "pi") {
    try {
      const text = await readTextFile(`${home()}/.pi/agent/models.json`, { on });
      if (text) {
        const parsed = JSON.parse(text);
        const providers = parsed?.providers ?? {};
        for (const [provider, cfg] of Object.entries(providers)) {
          for (const m of cfg?.models ?? []) {
            if (m?.id) {
              items.push({
                id: m.id,
                provider,
                label: `${provider} / ${m.id}`,
              });
            }
          }
        }
      }
    } catch {}
    return items;
  }

  if (harness === "codex") {
    try {
      const text = await readTextFile(`${home()}/.codex/magpie-models.json`, { on });
      if (text) {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : parsed?.models ?? [];
        const seen = new Set();
        for (const m of list) {
          const id = m?.slug ?? m?.id;
          if (id && !seen.has(id)) {
            seen.add(id);
            items.push({ id, provider: "magpie", label: id });
          }
        }
      }
    } catch {}
    return items;
  }

  if (harness === "agy") {
    try {
      const res = await exec("agy", ["models"], { on, timeout: 12000 });
      if (res.code === 0) {
        const lines = (res.stdout ?? "").replace(/\r/g, "\n").split("\n");
        for (const line of lines) {
          const clean = line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").trim();
          const m = /^([a-z0-9][a-z0-9._-]+)\s+(.+)$/i.exec(clean);
          if (m && !m[1].startsWith("Fetching")) {
            items.push({ id: m[1], provider: "", label: `${m[2].trim()} (${m[1]})` });
          }
        }
      }
    } catch {}
    return items;
  }

  if (harness === "opencode") {
    try {
      const res = await exec("opencode", ["models"], { on, timeout: 12000 });
      if (res.code === 0) {
        for (const line of (res.stdout ?? "").split("\n")) {
          const id = line.trim();
          if (id && id.includes("/") && !id.includes(" ")) {
            items.push({ id, provider: "", label: id });
          }
        }
      }
    } catch {}
    return items;
  }

  return items;
}
