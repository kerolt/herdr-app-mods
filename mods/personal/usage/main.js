// Token 用量与 Codex、Gemini 订阅额度面板。
// 主机列表来自 ~/.config/herdr-app/data/usage/hosts.json 的 hosts 数组，省略 machine 的条目表示本机。
// 每个主机的用量由 collect.py 汇总：magpie 网关的 /v1/magpie/usage、未走 magpie 的
// codex 直连会话日志（~/.codex/sessions）、agy 会话日志（~/.gemini/antigravity*/brain）。
// Codex 额度使用本机 ~/.codex/auth.json 调用 OpenAI 的 /backend-api/codex/usage；
// Gemini 额度使用本机的 Antigravity CLI（agy usage）。
import { mkdir, writeFile } from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  exec,
  readTextFile,
  home,
  appHome,
  theme,
  props,
  window as appWindow,
  machines,
  checking,
  nextCommand,
  run,
  shared,
  setShared,
  layout,
  watchFolder
} from "herdr";

const PERIODS = [
  ["today", "今日"],
  ["7d", "7 日"],
  ["30d", "30 日"]
];
const PERIOD_KEYS = PERIODS.map(([key]) => key);
const ALL_HOST = "all";
const STORE = "view";
const REFRESH_MS = { magpie: 30000, codex: 300000, gemini: 300000 };
const ICON = {
  refresh: "mods/usage/refresh.svg",
  close: "mods/usage/x.svg",
  collapsed: "mods/workspace-chrome/chevron-right.svg",
  expanded: "mods/workspace-chrome/chevron-down.svg"
};

function findNode(node, id) {
  if (!node || !id) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const match = findNode(child, id);
    if (match) return match;
  }
  return null;
}

function clip(text, most = 140) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return value.length > most ? `${value.slice(0, most)}…` : value;
}

function errorText(error) {
  return clip(error?.message ?? error ?? "未知错误");
}

function fmtTokens(value) {
  const n = Number(value) || 0;
  if (n >= 1e9)
    return `${(n / 1e9)
      .toFixed(2)
      .replace(/\.00$/, "")
      .replace(/(\.\d)0$/, "$1")}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(n));
}

function fmtPercent(value) {
  const p = Math.max(0, Math.min(100, Number(value) || 0));
  if (p >= 10) return `${p.toFixed(0)}%`;
  return `${p.toFixed(1).replace(/\.0$/, "")}%`;
}

function fmtReset(iso) {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const diff = at - Date.now();
  if (diff <= 0) return "即将重置";
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟后重置`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return `${hours} 小时${restMinutes ? ` ${restMinutes} 分钟` : ""}后重置`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return `${days} 天${restHours ? ` ${restHours} 小时` : ""}后重置`;
}

function mapGroupName(name) {
  return (
    {
      "Gemini Models": "Gemini 模型",
      "Claude and GPT models": "Claude 与 GPT 模型"
    }[name] ?? name
  );
}

function mapBucketName(bucket) {
  if (bucket.window === "weekly") return "每周";
  if (bucket.window === "5h") return "5 小时";
  return bucket.name ?? bucket.id ?? "额度";
}

function fmtWindowSeconds(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return "";
  if (s === 18000) return "5 小时";
  if (s === 604800) return "7 天";
  if (s % 604800 === 0) return `${s / 604800} 天`;
  if (s % 3600 === 0) return `${s / 3600} 小时`;
  if (s % 60 === 0) return `${s / 60} 分钟`;
  return `${s} 秒`;
}

function resetIsoFromWindow(w) {
  if (Number.isFinite(Number(w?.reset_at))) return new Date(Number(w.reset_at) * 1000).toISOString();
  if (Number.isFinite(Number(w?.reset_after_seconds)))
    return new Date(Date.now() + Number(w.reset_after_seconds) * 1000).toISOString();
  return null;
}

function codexWindows(data) {
  const rl = data?.rate_limit;
  const windows = [];
  if (rl?.primary_window) {
    const w = rl.primary_window;
    windows.push({
      label: fmtWindowSeconds(w.limit_window_seconds) || "5 小时",
      pct: w.used_percent,
      resetIso: resetIsoFromWindow(w)
    });
  }
  if (rl?.secondary_window) {
    const w = rl.secondary_window;
    windows.push({
      label: fmtWindowSeconds(w.limit_window_seconds) || "7 天",
      pct: w.used_percent,
      resetIso: resetIsoFromWindow(w)
    });
  }
  return windows;
}

function tokenTotal(row) {
  return (Number(row.input) || 0) + (Number(row.output) || 0);
}

function mergeAgents(datasets) {
  const agents = new Map();
  for (const { state } of datasets) {
    for (const item of Array.isArray(state.data.agents) ? state.data.agents : []) {
      if (!item?.id) continue;
      const row = agents.get(item.id) ?? {
        id: item.id,
        calls: 0,
        input: 0,
        output: 0,
        cache_read: 0,
        cache_write: 0,
        reasoning: 0,
        models: new Map()
      };
      for (const field of ["calls", "input", "output", "cache_read", "cache_write", "reasoning"]) {
        row[field] += Number(item[field]) || 0;
      }
      for (const model of Array.isArray(item.models) ? item.models : []) {
        if (!model?.id) continue;
        const target = row.models.get(model.id) ?? {
          id: model.id,
          calls: 0,
          input: 0,
          output: 0,
          cache_read: 0,
          cache_write: 0,
          reasoning: 0
        };
        for (const field of ["calls", "input", "output", "cache_read", "cache_write", "reasoning"]) {
          target[field] += Number(model[field]) || 0;
        }
        row.models.set(model.id, target);
      }
      agents.set(item.id, row);
    }
  }
  return [...agents.values()]
    .map(row => ({ ...row, models: [...row.models.values()].sort((a, b) => tokenTotal(b) - tokenTotal(a)) }))
    .sort((a, b) => tokenTotal(b) - tokenTotal(a));
}

function loadView() {
  const view = { period: "today", host: ALL_HOST };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      if (PERIOD_KEYS.includes(saved.period)) view.period = saved.period;
      if (typeof saved.host === "string" && saved.host) view.host = saved.host;
    }
  } catch {}
  return view;
}

function parseHostsConfig(text, localLabel) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("hosts.json 无法解析");
  }
  const entries = raw?.hosts;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("hosts.json 需要非空的 hosts 数组");
  const seen = new Set();
  const list = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("hosts.json 的 hosts 条目必须是对象");
    }
    const machine = entry.machine ?? null;
    if (machine !== null && (typeof machine !== "string" || !machine.trim())) {
      throw new Error("hosts.json 的 machine 必须是非空字符串");
    }
    const key = machine ? machine.trim() : "local";
    if (seen.has(key)) throw new Error(`hosts.json 中主机重复：${key}`);
    seen.add(key);
    const label = entry.label === undefined || entry.label === null ? "" : String(entry.label).trim();
    list.push({ key, machine: key === "local" ? null : key, label: label || (key === "local" ? localLabel : key) });
  }
  return list;
}

async function readCodexUsage() {
  const text = await readTextFile(`${home()}/.codex/auth.json`);
  if (!text) throw new Error("未找到 Codex 登录凭证");
  let auth;
  try {
    auth = JSON.parse(text);
  } catch {
    throw new Error("Codex 登录凭证无法解析");
  }
  const tokens = auth?.tokens;
  const accessToken = tokens?.access_token;
  if (!accessToken) throw new Error("Codex 未登录 ChatGPT 账号");
  const headers = { authorization: `Bearer ${accessToken}` };
  if (tokens.account_id) headers["chatgpt-account-id"] = tokens.account_id;
  const response = await fetch("https://chatgpt.com/backend-api/codex/usage", { headers });
  const body = await response.text();
  let data = null;
  try {
    data = JSON.parse(body);
  } catch {}
  if (!response.ok) {
    const message = data?.error?.message ?? data?.detail ?? data?.message ?? body.trim();
    throw new Error(`OpenAI HTTP ${response.status}${message ? `：${clip(message, 120)}` : ""}`);
  }
  if (!data || typeof data !== "object") throw new Error("OpenAI 返回了无法解析的内容");
  return data;
}

async function readAgyUsage() {
  const result = await exec(`${home()}/.local/bin/agy`, ["usage", "--json"], { timeout: 25000 });
  if (result.code !== 0) throw new Error(clip(result.stderr || result.stdout || `agy 退出码 ${result.code}`));
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("agy 返回了无法解析的内容");
  }
  const groups = parsed?.command?.data?.groups;
  if (!Array.isArray(groups)) throw new Error(clip(parsed?.response || "agy 没有返回额度数据"));
  return groups;
}

export default class Usage extends View {
  init(_props, cx) {
    const p = props();

    // 放在常显的零高块里的副本：只接收命令，负责显示或收起右侧面板。
    if (p?.keys) {
      this.keysOnly = true;
      if (checking()) return;
      cx.spawn(async () => {
        const listed = shared("workspace.panels");
        if (p.show?.child && Array.isArray(listed) && !listed.includes(p.show.child)) {
          setShared("workspace.panels", [...listed, p.show.child]);
        }
        for (;;) {
          const name = await nextCommand();
          if (name === "open") this.showPanel(p.show);
          else if (name === "toggle") this.togglePanel(p.show);
        }
      });
      return;
    }

    this.view = loadView();
    this.hostList = [];
    this.configError = null;
    this.usages = new Map();
    this.reqSeq = new Map();
    this.expanded = false;
    this.collectScript = null;
    this.scriptError = null;
    this.codex = { loading: true, error: null, data: null };
    this.gemini = { loading: true, error: null, groups: null };
    this.codexSeq = 0;
    this.geminiSeq = 0;
    this.timers = { magpie: null, codex: null, gemini: null };

    if (checking()) return;

    cx.spawn(async cx => {
      await this.loadHosts(cx);
      this.watchHosts(cx);
      try {
        const script = await readTextFile(`${appHome()}/mods/usage/collect.py`);
        if (!script) throw new Error("缺少 collect.py");
        this.collectScript = script;
      } catch (error) {
        this.scriptError = errorText(error);
        cx.notify();
        return;
      }
      this.runRefresh("magpie", cx);
      this.runRefresh("codex", cx);
      this.runRefresh("gemini", cx);
      this.schedule("magpie", cx);
      this.schedule("codex", cx);
      this.schedule("gemini", cx);
    });
  }

  // ---- 面板显示与收起 ----

  showPanel(show) {
    if (!show) return;
    if (show.stack && show.child) run("layout.select", { stack: show.stack, child: show.child });
    if (show.panel) run("layout.show", { id: show.panel });
  }

  togglePanel(show) {
    if (!show) return;
    const root = layout();
    const stack = findNode(root, show.stack);
    const panel = findNode(root, show.panel);
    if (stack?.active === show.child && panel && !panel.hidden) {
      if (show.panel) run("layout.hide", { id: show.panel });
      return;
    }
    this.showPanel(show);
  }

  // ---- 主机配置与时间范围 ----

  localLabel() {
    return appWindow()?.platform === "macos" ? "Mac" : "本机";
  }

  configPath() {
    return `${appHome()}/data/usage/hosts.json`;
  }

  // 配置文件缺失时写入默认内容：本机加当前全部远程主机。
  async loadHosts(cx) {
    const path = this.configPath();
    try {
      let text = await readTextFile(path);
      if (text === null) {
        const hosts = [
          { label: this.localLabel() },
          ...machines()
            .filter(machine => machine.name)
            .map(machine => ({ machine: machine.name, label: machine.name }))
        ];
        text = `${JSON.stringify({ hosts }, null, 2)}\n`;
        await mkdir(`${appHome()}/data/usage`, { recursive: true });
        await writeFile(path, text);
      }
      this.hostList = parseHostsConfig(text, this.localLabel());
      this.configError = null;
    } catch (error) {
      this.hostList = [];
      this.configError = errorText(error);
    }
    if (this.view.host !== ALL_HOST && !this.hostList.some(host => host.key === this.view.host)) {
      this.view.host = ALL_HOST;
    }
    if (this.collectScript) this.refreshUsageAll(cx);
    cx.notify();
  }

  watchHosts(cx) {
    cx.spawn(async cx => {
      const dir = `${appHome()}/data/usage`;
      for (;;) {
        const changed = await watchFolder(dir);
        if (!changed.some(file => file === dir || file.endsWith("hosts.json"))) continue;
        await this.loadHosts(cx);
      }
    });
  }

  selectedHost() {
    const host = this.view.host;
    return host !== ALL_HOST && this.hostList.some(item => item.key === host) ? host : ALL_HOST;
  }

  selectPeriod(period, cx) {
    if (!PERIOD_KEYS.includes(period) || period === this.view.period) return;
    this.view.period = period;
    this.persistView();
    this.refreshUsageAll(cx);
    cx.notify();
  }

  selectHost(host, cx) {
    if (host === this.selectedHost()) return;
    this.view.host = host;
    this.persistView();
    cx.notify();
  }

  persistView() {
    if (!checking()) localStorage.setItem(STORE, JSON.stringify(this.view));
  }

  // ---- 数据刷新 ----

  schedule(kind, cx) {
    const old = this.timers[kind];
    if (old) old.cancel();
    const ms = REFRESH_MS[kind];
    this.timers[kind] = cx.timer.after(ms, cx => {
      this.timers[kind] = null;
      if (!appWindow() || appWindow().visible === false) {
        this.schedule(kind, cx);
        return;
      }
      this.runRefresh(kind, cx);
      this.schedule(kind, cx);
    });
  }

  runRefresh(kind, cx) {
    if (kind === "magpie") this.refreshUsageAll(cx);
    else if (kind === "codex") this.refreshCodex(cx);
    else if (kind === "gemini") this.refreshGemini(cx);
  }

  manualRefresh(kind, cx) {
    this.runRefresh(kind, cx);
    this.schedule(kind, cx);
  }

  refreshUsageAll(cx) {
    const period = this.view.period;
    for (const host of this.hostList) this.refreshUsage(host, cx, period);
  }

  refreshUsage(host, cx, period) {
    if (!this.collectScript) return;
    const key = host.key;
    const token = (this.reqSeq.get(key) ?? 0) + 1;
    this.reqSeq.set(key, token);
    const prev = this.usages.get(key) ?? {};
    // 切换时间范围后，旧范围的数据不再参与聚合。
    const data = prev.period === period ? prev.data : null;
    this.usages.set(key, { ...prev, period, data, loading: true, error: null });

    cx.spawn(async cx => {
      try {
        const options = { timeout: 20000 };
        if (host.machine) options.on = host.machine;
        const result = await exec("python3", ["-c", this.collectScript, period], options);
        if (this.reqSeq.get(key) !== token) return;
        if (result.code !== 0) throw new Error(clip(result.stderr || `采集用量失败（退出码 ${result.code}）`));
        let parsed;
        try {
          parsed = JSON.parse(result.stdout);
        } catch {
          throw new Error("用量采集返回了无法解析的内容");
        }
        this.usages.set(key, { data: parsed, period, error: null, loading: false, at: Date.now() });
      } catch (error) {
        if (this.reqSeq.get(key) !== token) return;
        this.usages.set(key, { ...(this.usages.get(key) ?? {}), error: errorText(error), loading: false });
      }
      cx.notify();
    });
  }

  aggregate() {
    const period = this.view.period;
    const hostKey = this.selectedHost();
    const entries = this.hostList
      .filter(host => hostKey === ALL_HOST || host.key === hostKey)
      .map(host => ({ host, state: this.usages.get(host.key) ?? {} }));
    const datasets = entries.filter(({ state }) => state.period === period && state.data);
    const total = { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, calls: 0 };
    for (const { state } of datasets) {
      for (const field of Object.keys(total)) total[field] += Number(state.data.total?.[field]) || 0;
    }
    const errors = entries
      .filter(({ state }) => state.period === period && state.error)
      .map(({ host, state }) => ({ label: host.label, message: state.error, hasData: Boolean(state.data) }));
    if (this.configError) errors.unshift({ label: "hosts.json", message: this.configError, hasData: false });
    if (this.scriptError) errors.unshift({ label: "采集脚本", message: this.scriptError, hasData: false });
    const label =
      hostKey === ALL_HOST ? "全部主机" : (this.hostList.find(host => host.key === hostKey)?.label ?? hostKey);
    return {
      label,
      hasData: datasets.length > 0,
      loading: entries.some(({ state }) => state.loading),
      errors,
      total,
      agents: mergeAgents(datasets)
    };
  }

  refreshCodex(cx) {
    const token = ++this.codexSeq;
    this.codex = { ...this.codex, loading: true };

    cx.spawn(async cx => {
      try {
        const data = await readCodexUsage();
        if (this.codexSeq !== token) return;
        this.codex = { loading: false, error: null, data };
      } catch (error) {
        if (this.codexSeq !== token) return;
        this.codex = { ...this.codex, loading: false, error: errorText(error) };
      }
      cx.notify();
    });
  }

  refreshGemini(cx) {
    const token = ++this.geminiSeq;
    this.gemini = { ...this.gemini, loading: true };

    cx.spawn(async cx => {
      try {
        const groups = await readAgyUsage();
        if (this.geminiSeq !== token) return;
        this.gemini = { loading: false, error: null, groups };
      } catch (error) {
        if (this.geminiSeq !== token) return;
        this.gemini = { ...this.gemini, loading: false, error: errorText(error) };
      }
      cx.notify();
    });
  }

  // ---- 界面 ----

  iconButton(t, id, icon, label, action) {
    return div()
      .id(id)
      .size(24)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .accessibility_label(label)
      .tooltip(label)
      .on_click((_e, cx) => action(cx))
      .child(svg(icon).size(14));
  }

  head(t, bare) {
    const p = props();
    return h_flex()
      .id("usage-head")
      .h(bare ? 32 : 42)
      .flex_none()
      .pl(14)
      .pr(8)
      .gap(2)
      .items_center()
      .when(!bare, el => el.border_b(1).border_color(t.border))
      .child((bare ? div().font_medium() : div().font_semibold()).child("用量"))
      .child(div().flex_1())
      .when(Boolean(p?.panel), el =>
        el.child(this.iconButton(t, "usage-close", ICON.close, "收起面板", () => run("layout.hide", { id: p.panel })))
      );
  }

  refreshIcon(t, id, label, action) {
    return div()
      .id(id)
      .size(22)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .accessibility_label(label)
      .tooltip(label)
      .on_click((_e, cx) => action(cx))
      .child(svg(ICON.refresh).size(12));
  }

  heading(t, title, right = null) {
    return h_flex()
      .h(26)
      .flex_none()
      .px(8)
      .items_center()
      .justify_between()
      .text_size(11.5)
      .font_medium()
      .text_color(t.dim)
      .child(div().child(title))
      .when(Boolean(right), el => el.child(right));
  }

  stat(t, label, value) {
    return v_flex()
      .flex_1()
      .min_w(0)
      .gap(1)
      .child(div().text_size(10).text_color(t.dim).child(label))
      .child(div().text_size(11.5).text_color(t.muted).truncate().child(value));
  }

  periodTabs(t, cx) {
    return h_flex()
      .p(2)
      .gap(1)
      .rounded(6)
      .bg(t.surface)
      .border_1()
      .border_color(t.border)
      .children(
        PERIODS.map(([key, label]) => {
          const active = this.view.period === key;
          return h_flex()
            .id(`usage-period-${key}`)
            .h(20)
            .px(6)
            .items_center()
            .rounded(4)
            .text_size(10.5)
            .cursor_pointer()
            .when(active, el => el.bg(t.selected).text_color(t.foreground).font_medium())
            .when(!active, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.selectPeriod(key, cx))
            .child(label);
        })
      );
  }

  hostTabs(t, cx) {
    const entries = [{ key: ALL_HOST, label: "全部" }, ...this.hostList];
    return h_flex()
      .id("usage-hosts")
      .flex_none()
      .flex_wrap()
      .gap(4)
      .px(8)
      .pb(2)
      .children(
        entries.map(host => {
          const active = this.selectedHost() === host.key;
          return h_flex()
            .id(`usage-host-${host.key}`)
            .flex_none()
            .max_w(150)
            .h(22)
            .px(8)
            .items_center()
            .rounded(6)
            .text_size(11)
            .cursor_pointer()
            .when(active, el => el.bg(t.selected).text_color(t.foreground).font_medium())
            .when(!active, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.selectHost(host.key, cx))
            .child(div().min_w(0).truncate().child(host.label));
        })
      );
  }

  usageCard(t, agg, cx) {
    const expanded = this.expanded;
    const data = agg.hasData ? agg.total : null;

    const header = h_flex()
      .gap(6)
      .items_center()
      .child(
        div()
          .id("usage-expand")
          .size(18)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(4)
          .text_color(t.dim)
          .child(svg(expanded ? ICON.expanded : ICON.collapsed).size(12))
      )
      .child(div().font_medium().text_size(13).min_w(0).truncate().child(agg.label))
      .child(div().flex_1())
      .when(Boolean(agg.loading) && !data, el => el.child(div().text_size(10.5).text_color(t.dim).child("刷新中…")));

    const body = [];
    if (data) {
      const total = tokenTotal(data);
      body.push(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().text_size(21).font_semibold().child(fmtTokens(total)))
          .child(div().text_size(11.5).text_color(t.dim).child("tokens"))
          .child(div().flex_1())
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(`${Number(data.calls) || 0} 次调用`)
          )
      );
      body.push(
        h_flex()
          .gap(6)
          .items_start()
          .child(this.stat(t, "输入", fmtTokens(data.input)))
          .child(this.stat(t, "输出", fmtTokens(data.output)))
          .child(this.stat(t, "缓存读", fmtTokens(data.cache_read)))
          .child(this.stat(t, "缓存写", fmtTokens(data.cache_write)))
          .child(this.stat(t, "推理", fmtTokens(data.reasoning)))
      );

      if (expanded) {
        if (agg.agents.length > 0) body.push(this.agentGroup(t, agg.agents));
        else body.push(div().text_size(11.5).text_color(t.dim).child("暂无记录"));
      }
    }
    for (const err of agg.errors) {
      body.push(
        div()
          .text_size(11.5)
          .text_color(t.ansi1)
          .child(`${err.label} ${err.hasData ? "刷新失败" : "读取失败"}：${err.message}`)
      );
    }
    if (!data && agg.errors.length === 0) {
      body.push(div().text_size(11.5).text_color(t.dim).child("读取中…"));
    }

    return v_flex()
      .id("usage-host-card")
      .px(10)
      .py(9)
      .gap(6)
      .rounded(8)
      .bg(t.raised)
      .hover(s => s.bg(t.hover))
      .cursor_pointer()
      .accessibility_label(`${agg.label}用量，点击${expanded ? "收起" : "展开"}明细`)
      .tooltip(expanded ? "点击收起明细" : "点击展开明细")
      .on_click((_e, cx) => {
        this.expanded = !this.expanded;
        cx.notify();
      })
      .child(header)
      .children(body);
  }

  agentGroup(t, agents) {
    return v_flex()
      .gap(6)
      .pt(2)
      .children(
        agents.map(agent =>
          v_flex()
            .gap(2)
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .text_size(11)
                .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.muted).child(agent.id))
                .child(
                  div()
                    .flex_none()
                    .text_color(t.dim)
                    .child(`${fmtTokens(tokenTotal(agent))} tokens`)
                )
                .child(
                  div()
                    .flex_none()
                    .text_color(t.dim)
                    .child(`${Number(agent.calls) || 0} 次`)
                )
            )
            .children(
              agent.models.map(model =>
                h_flex()
                  .gap(6)
                  .items_center()
                  .pl(10)
                  .text_size(10.5)
                  .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(model.id))
                  .child(
                    div()
                      .flex_none()
                      .text_color(t.dim)
                      .child(`${fmtTokens(tokenTotal(model))} tokens`)
                  )
                  .child(
                    div()
                      .flex_none()
                      .text_color(t.dim)
                      .child(`${Number(model.calls) || 0} 次`)
                  )
              )
            )
        )
      );
  }

  hostsSection(t, cx) {
    const agg = this.aggregate();
    return v_flex()
      .flex_none()
      .child(
        this.heading(
          t,
          "Token 用量",
          h_flex()
            .gap(4)
            .items_center()
            .child(this.periodTabs(t, cx))
            .child(
              this.refreshIcon(t, "usage-refresh-magpie", "刷新 Token 用量", cx => this.manualRefresh("magpie", cx))
            )
        )
      )
      .child(this.hostTabs(t, cx))
      .child(
        v_flex()
          .px(6)
          .gap(6)
          .child(this.usageCard(t, agg, cx))
      );
  }

  progressRow(t, label, usedPercent, resetIso) {
    const pct =
      usedPercent === null || usedPercent === undefined ? null : Math.max(0, Math.min(100, Number(usedPercent)));
    const bar = div()
      .flex_1()
      .h(5)
      .rounded(3)
      .bg(t.selected)
      .child(
        div()
          .h(5)
          .rounded(3)
          .when(pct !== null, el => el.w(`${pct}%`).bg(pct >= 90 ? t.ansi1 : t.accent))
      );
    const reset = fmtReset(resetIso);
    return v_flex()
      .gap(3)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().w(52).flex_none().text_size(11.5).text_color(t.muted).child(label))
          .child(bar)
          .child(
            div()
              .w(58)
              .flex_none()
              .flex()
              .justify_end()
              .text_size(11)
              .text_color(t.muted)
              .child(pct === null ? "—" : `${fmtPercent(pct)} 已用`)
          )
      )
      .when(Boolean(reset), el => el.child(div().pl(60).text_size(10.5).text_color(t.dim).child(reset)));
  }

  codexCard(t) {
    const { data, error, loading } = this.codex;
    const plan = data?.plan_type;
    const badge = plan ? `ChatGPT ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : "ChatGPT";
    const header = h_flex()
      .gap(6)
      .items_center()
      .child(div().font_medium().text_size(13).child("Codex"))
      .child(
        div()
          .h(18)
          .px(6)
          .flex()
          .items_center()
          .rounded(4)
          .bg(t.selected)
          .text_size(10.5)
          .text_color(t.muted)
          .child(badge)
      )
      .child(div().flex_1())
      .child(this.refreshIcon(t, "usage-refresh-codex", "刷新 Codex 额度", cx => this.manualRefresh("codex", cx)));
    const body = [];
    if (data) {
      const windows = codexWindows(data);
      if (windows.length === 0) body.push(div().text_size(11.5).text_color(t.dim).child("暂无额度窗口"));
      for (const w of windows) body.push(this.progressRow(t, w.label, w.pct, w.resetIso));
    }
    if (error)
      body.push(
        div()
          .text_size(11.5)
          .text_color(t.ansi1)
          .child(`${data ? "刷新失败：" : "读取失败："}${error}`)
      );
    if (!data && !error)
      body.push(
        div()
          .text_size(11.5)
          .text_color(t.dim)
          .child(loading ? "读取中…" : "暂无数据")
      );

    return v_flex().id("usage-codex").px(10).py(9).gap(6).rounded(8).bg(t.raised).child(header).children(body);
  }

  geminiCard(t) {
    const { groups, error, loading } = this.gemini;
    const header = h_flex()
      .gap(6)
      .items_center()
      .child(div().font_medium().text_size(13).child("Gemini"))
      .child(
        div()
          .h(18)
          .px(6)
          .flex()
          .items_center()
          .rounded(4)
          .bg(t.selected)
          .text_size(10.5)
          .text_color(t.muted)
          .child("Google AI Pro")
      )
      .child(div().flex_1())
      .child(this.refreshIcon(t, "usage-refresh-gemini", "刷新 Gemini 额度", cx => this.manualRefresh("gemini", cx)));
    const body = [];
    if (Array.isArray(groups)) {
      for (const group of groups) {
        body.push(div().pt(2).text_size(11).font_medium().text_color(t.dim).child(mapGroupName(group.name)));
        const buckets = Array.isArray(group.buckets) ? group.buckets : [];
        for (const bucket of buckets) {
          const remaining = typeof bucket.remaining_fraction === "number" ? bucket.remaining_fraction : null;
          const pct = remaining === null ? null : (1 - remaining) * 100;
          body.push(this.progressRow(t, mapBucketName(bucket), pct, bucket.reset_time));
        }
      }
      if (groups.length === 0) body.push(div().text_size(11.5).text_color(t.dim).child("暂无额度数据"));
    }
    if (error)
      body.push(
        div()
          .text_size(11.5)
          .text_color(t.ansi1)
          .child(`${groups ? "刷新失败：" : "读取失败："}${error}`)
      );
    if (!groups && !error)
      body.push(
        div()
          .text_size(11.5)
          .text_color(t.dim)
          .child(loading ? "读取中…" : "暂无数据")
      );

    return v_flex().id("usage-gemini").px(10).py(9).gap(6).rounded(8).bg(t.raised).child(header).children(body);
  }

  subsSection(t) {
    return v_flex()
      .flex_none()
      .mt(6)
      .child(this.heading(t, "订阅"))
      .child(v_flex().px(6).gap(6).child(this.codexCard(t)).child(this.geminiCard(t)));
  }

  render(cx) {
    if (this.keysOnly) return div().id("usage-keys");
    const t = theme();
    const p = props();
    const bare = p?.bare === true;
    return v_flex()
      .id("usage-panel")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(this.head(t, bare))
      .child(
        v_flex()
          .id("usage-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .pb(12)
          .child(this.hostsSection(t, cx))
          .child(this.subsSection(t))
      );
  }
}
