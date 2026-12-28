// 编排核心引擎：封装 Herdr Core (hc) 终端拉起、Git Worktree / Scope Lock 双模式隔离、角色协议生成与实时状态对账。
import { writeFile, mkdir } from "fs/promises";
import {
  agents, appHome, exec, hc, home, notify, panes, readTextFile, run, spaces, terminals,
} from "herdr";
import { buildHarnessArgv } from "./harnesses.js";
import {
  appendCrewEvent, crewCtlPath, crewDirOf, deleteCrewData, loadCrew, saveCrew,
} from "./store.js";

function shortId(prefix = "cr") {
  return `${prefix}_${Math.random().toString(16).slice(2, 8)}`;
}

function sanitizeTermName(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30) || "crew-agent";
}

function localSpaceId(spaceId) {
  if (!spaceId) return "";
  const idx = spaceId.indexOf("/");
  return idx >= 0 ? spaceId.slice(idx + 1) : spaceId;
}

export function activeSpaceFolder(space) {
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const live = panes().find((p) => tabIds.has(p.tab) && p.cwd);
  return live?.cwd || space.folder || null;
}

async function git(cwd, args, on = null, timeout = 15000) {
  const r = await exec("git", args, { cwd, on, timeout });
  return {
    ok: r.code === 0,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? r.stdout ?? "").trim(),
  };
}

export async function detectGitRepo(folder, on = null) {
  if (!folder) return { isGit: false };
  try {
    const [top, common, branch] = await Promise.all([
      git(folder, ["rev-parse", "--show-toplevel"], on),
      git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on),
      git(folder, ["rev-parse", "--abbrev-ref", "HEAD"], on),
    ]);
    if (!top.ok) return { isGit: false };
    const main = common.ok && common.out.endsWith("/.git") ? common.out.slice(0, -5) : top.out;
    const parts = main.split("/");
    const name = parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1);
    return {
      isGit: true,
      top: top.out,
      main,
      name: name || "repo",
      branch: branch.ok && branch.out !== "HEAD" ? branch.out : "HEAD",
    };
  } catch {
    return { isGit: false };
  }
}

async function worktreeRootDir(on = null) {
  let dir = "~/.herdr/worktrees";
  try {
    const raw = await readTextFile(`${appHome()}/settings.json`);
    const cfg = raw ? JSON.parse(raw) : {};
    if (typeof cfg?.worktrees?.directory === "string" && cfg.worktrees.directory.trim()) {
      dir = cfg.worktrees.directory.trim();
    }
  } catch {}
  let userHome = home();
  if (on) {
    try {
      const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 8000 });
      if (r.code === 0 && r.stdout.trim()) userHome = r.stdout.trim();
    } catch {}
  }
  if (dir === "~" || dir.startsWith("~/")) {
    dir = userHome.replace(/\/$/, "") + dir.slice(1);
  }
  return dir.replace(/\/+$/, "");
}

export async function createWorkerWorktree(repo, crewId, memberId, baseRef, on = null) {
  const root = await worktreeRootDir(on);
  const short = crewId.replace(/^cr_/, "").slice(0, 6);
  const slug = sanitizeTermName(`crew-${short}-${memberId}`);
  const branch = `crew/${short}/${memberId}`;
  const path = `${root}/${repo.name}/${slug}`;

  await exec("mkdir", ["-p", `${root}/${repo.name}`], { on, timeout: 8000 });
  const r = await git(repo.main, ["worktree", "add", "-b", branch, path, baseRef || "HEAD"], on, 30000);
  if (!r.ok) {
    throw new Error(`创建 Git Worktree 失败：${r.err || "未知错误"}`);
  }
  return { path, branch };
}

export async function removeWorkerWorktree(repoMain, wtPath, branch, on = null) {
  if (!repoMain || !wtPath) return;
  await git(repoMain, ["worktree", "remove", "--force", wtPath], on, 20000).catch(() => {});
  if (branch) {
    await git(repoMain, ["branch", "-D", branch], on, 10000).catch(() => {});
  }
}

async function writeLeadBrief(crew) {
  const dir = crewDirOf(crew.id);
  const briefsDir = `${dir}/briefs`;
  await mkdir(briefsDir, { recursive: true });
  const ctl = crewCtlPath();
  const workerLines = (crew.workers ?? []).map((w) => {
    const iso = w.isolation === "worktree" ? `worktree（分支 ${w.branch}，目录 ${w.cwd}）` : `同目录（路径范围限制）`;
    return `- \`${w.memberId}\` · ${w.name}（${w.harness} / ${w.model}）· ${iso}`;
  });
  const text = [
    `# 项目架构师（Lead）角色协议 · ${crew.id}`,
    "",
    `- 你的角色：**${crew.lead.name}**（\`lead\`，高能力规划与审阅层）`,
    `- 项目目录：\`${crew.folder}\``,
    `- 隔离模式：\`${crew.isolation}\``,
    `- 核心目标：${crew.goal || "（待用户给出具体目标）"}`,
    "",
    "## 你麾下的编码牛马（Workers）",
    ...(workerLines.length ? workerLines : ["- 暂未配置牛马，等待用户在面板添加"]),
    "",
    "## 协作方式（务必使用 `crew-ctl`，面板会实时同步）",
    `1. 查看牛马状态与列表：\`"${ctl}" roster\``,
    `2. 给牛马派活（任务要边界清晰、明确允许改动路径与验收命令）：`,
    `   \`"${ctl}" dispatch <workerId> --title "任务标题" --scope "src/foo/**,tests/foo/**" --verify "测试命令" --msg "详细步骤与接口要求"\``,
    `3. 等待牛马汇报或主动检查输出：`,
    `   \`"${ctl}" wait --any\` 或 \`"${ctl}" read <workerId> --lines 100\``,
    `4. 收到牛马完工汇报后，必须先审查改动与越界检查：`,
    `   \`"${ctl}" diff <workerId>\``,
    `5. 给出审阅结论（不达标则打回返工，系统会自动通知牛马）：`,
    `   \`"${ctl}" review <workerId> --verdict approve --msg "审阅通过原因"\``,
    `   \`"${ctl}" review <workerId> --verdict rework --msg "需要修正的具体问题"\``,
    "",
    "## 铁律",
    "- 你的额度珍贵：先规划、拆清接口与文件边界，把重复编码和测试实现派给牛马，不要自己包揽大段机械编码。",
    "- 牛马之间彼此不可见且禁止交流，所有任务衔接和冲突协调由你统一统筹。",
    "",
    ...(crew.lead.prompt ? ["## 自定义角色指令", crew.lead.prompt, ""] : []),
  ].join("\n");
  const filePath = `${briefsDir}/lead.md`;
  await writeFile(filePath, text, "utf8");
  return filePath;
}

async function writeWorkerBrief(crew, worker) {
  const dir = crewDirOf(crew.id);
  const briefsDir = `${dir}/briefs`;
  await mkdir(briefsDir, { recursive: true });
  const ctl = crewCtlPath();
  const isoDesc =
    worker.isolation === "worktree"
      ? `独立 Git Worktree（分支 \`${worker.branch}\`，目录 \`${worker.cwd}\`）`
      : `共享项目目录（允许路径：${worker.allowedPaths?.length ? worker.allowedPaths.join(", ") : "以架构师派单为准"}）`;

  // 严格信息盲化：绝不在 Worker brief 中出现任何其他 Worker 的名称或终端 ID
  const text = [
    `# 编码牛马（Worker）角色协议 · ${worker.memberId}`,
    "",
    `- 你的身份：**${worker.name}**（\`${worker.memberId}\`，执行层）`,
    `- 工作目录：\`${worker.cwd}\``,
    `- 隔离方式：${isoDesc}`,
    "",
    "## 工作流与通信铁律（硬门禁生效中）",
    "1. 你只需要等待并严格执行架构师（Lead）派发给你的任务；可运行以下命令查看当前任务书：",
    `   \`"${ctl}" my-task\``,
    "2. **严禁与其他任何编码成员交流**，严禁运行 `hc ls` / `hc send` / `hc run` 或拉起子 Agent；越权调用会被系统拦截并记录告警。",
    "3. 严禁修改任务书允许范围以外的文件。",
    "4. 完成任务或遇到无法自行解决的阻塞时，**必须**用以下命令向架构师单线汇报：",
    `   - 完工待审：\`"${ctl}" report --status done --msg "改动摘要 + 验证结果"\``,
    `   - 进度同步：\`"${ctl}" report --status progress --msg "当前进展"\``,
    `   - 阻塞求助：\`"${ctl}" report --status blocked --msg "阻塞原因与需要架构师确认的问题"\``,
    "",
    ...(worker.prompt ? ["## 自定义角色指令", worker.prompt, ""] : []),
    "现在请先简短回复「就绪，等待架构师派单」，然后保持待命，不要擅自改动仓库。",
    "",
  ].join("\n");
  const filePath = `${briefsDir}/${worker.memberId}.md`;
  await writeFile(filePath, text, "utf8");
  return filePath;
}

async function spawnHcTerminal({
  name, cwd, machine, parent, spaceId, labels, envVars, argv,
}) {
  const args = ["run", "--json", "--bg", "--keep", "--name", name];
  if (cwd) args.push("--cwd", cwd);
  if (machine) args.push("--on", machine);
  if (parent) args.push("--parent", parent);
  if (spaceId) args.push("--label", `herdr.space=${localSpaceId(spaceId)}`);
  for (const [k, v] of Object.entries(labels ?? {})) {
    if (v !== undefined && v !== null && v !== "") args.push("--label", `${k}=${v}`);
  }
  const envPrefix = ["env"];
  for (const [k, v] of Object.entries(envVars ?? {})) {
    envPrefix.push(`${k}=${v}`);
  }
  args.push("--", ...envPrefix, ...argv);

  const res = await hc(args);
  if (res.code !== 0) {
    throw new Error(`启动终端失败 (${name})：${(res.stderr || res.stdout || "").trim()}`);
  }
  let parsed = null;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {}
  const address = parsed?.address ?? parsed?.id ?? parsed?.terminal ?? name;
  return { address, raw: parsed };
}

async function deliverInitialBrief(terminal, message) {
  try {
    await hc(["wait", "--timeout", "25", terminal]);
  } catch {}
  const res = await hc(["send", terminal, message]);
  return res.code === 0;
}

export async function launchCrew({
  space,
  leadPreset,
  workerPresets,
  isolation = "worktree",
  workerDisplay = "background",
  goal = "",
}) {
  if (!space) throw new Error("请先选择一个工作区（Space）。");
  const folder = activeSpaceFolder(space);
  if (!folder) throw new Error("无法确定当前 Space 的工作目录。");
  const machine = space.machine ?? null;
  const repo = await detectGitRepo(folder, machine);
  const effectiveIsolation = isolation === "worktree" && repo.isGit ? "worktree" : "scope";

  const crewId = shortId("cr");
  const short = crewId.replace(/^cr_/, "");
  const dir = crewDirOf(crewId);
  await mkdir(`${dir}/briefs`, { recursive: true });

  const leadArgv = buildHarnessArgv(leadPreset);
  const leadTermName = sanitizeTermName(`crew-${short}-lead`);
  const leadEnv = {
    CREW_ID: crewId,
    CREW_DIR: dir,
    CREW_MEMBER: "lead-1",
    CREW_ROLE: "lead",
    CREW_CTL: crewCtlPath(),
  };

  const leadSpawn = await spawnHcTerminal({
    name: leadTermName,
    cwd: folder,
    machine,
    parent: null,
    spaceId: space.id,
    labels: {
      "crew.id": crewId,
      "crew.member": "lead-1",
      "crew.role": "lead",
      "crew.preset": leadPreset.id,
    },
    envVars: leadEnv,
    argv: leadArgv,
  });

  // 架构师始终作为可见 Tab/Pane 展示，方便直接对话
  run("terminal.keep", { terminal: leadSpawn.address, place: "tab" });

  const crew = {
    id: crewId,
    spaceId: space.id,
    folder,
    machine,
    isGit: repo.isGit,
    repoMain: repo.main ?? null,
    repoName: repo.name ?? null,
    baseRef: repo.branch ?? null,
    goal: goal.trim(),
    isolation: effectiveIsolation,
    workerDisplay,
    createdAt: Date.now(),
    lead: {
      memberId: "lead-1",
      presetId: leadPreset.id,
      name: leadPreset.name,
      harness: leadPreset.harness,
      provider: leadPreset.provider ?? "",
      model: leadPreset.model,
      tier: leadPreset.tier ?? "premium",
      prompt: leadPreset.prompt ?? "",
      terminal: leadSpawn.address,
      termName: leadTermName,
    },
    workers: [],
    tasks: [],
  };

  let idx = 1;
  for (const wp of workerPresets) {
    const memberId = `w-${idx++}`;
    let workerCwd = folder;
    let branch = null;
    if (effectiveIsolation === "worktree" && repo.isGit) {
      const wt = await createWorkerWorktree(repo, crewId, memberId, repo.branch, machine);
      workerCwd = wt.path;
      branch = wt.branch;
    }
    const wTermName = sanitizeTermName(`crew-${short}-${memberId}`);
    const wEnv = {
      CREW_ID: crewId,
      CREW_DIR: dir,
      CREW_MEMBER: memberId,
      CREW_ROLE: "worker",
      CREW_CTL: crewCtlPath(),
    };
    const wSpawn = await spawnHcTerminal({
      name: wTermName,
      cwd: workerCwd,
      machine,
      parent: leadSpawn.address,
      // background 模式不打 herdr.space，使其保持为 Lead 下属的干净后台子终端（按需 Peek）
      spaceId: workerDisplay === "tab" ? space.id : null,
      labels: {
        "crew.id": crewId,
        "crew.member": memberId,
        "crew.role": "worker",
        "crew.preset": wp.id,
      },
      envVars: wEnv,
      argv: buildHarnessArgv(wp),
    });
    if (workerDisplay === "tab") {
      run("terminal.keep", { terminal: wSpawn.address, place: "tab" });
    }
    crew.workers.push({
      memberId,
      presetId: wp.id,
      name: `${wp.name.replace(/^编码牛马\s*[·・]?\s*/, "") ? wp.name : `牛马 ${idx - 1}`}`,
      harness: wp.harness,
      provider: wp.provider ?? "",
      model: wp.model,
      tier: wp.tier ?? "abundant",
      prompt: wp.prompt ?? "",
      terminal: wSpawn.address,
      termName: wTermName,
      isolation: effectiveIsolation,
      workerDisplay,
      cwd: workerCwd,
      branch,
      allowedPaths: [],
      taskId: null,
    });
  }

  await saveCrew(crew);
  const leadBrief = await writeLeadBrief(crew);
  const workerBriefs = [];
  for (const w of crew.workers) {
    const wb = await writeWorkerBrief(crew, w);
    workerBriefs.push({ worker: w, path: wb });
  }

  await appendCrewEvent(crew.id, {
    type: "lifecycle",
    from: "user",
    to: "crew",
    summary: `已组建编制：1 架构师（${crew.lead.name}）+ ${crew.workers.length} 牛马 · ${effectiveIsolation === "worktree" ? "Worktree 隔离" : "同目录范围模式"} · ${workerDisplay === "tab" ? "可见 Tab" : "后台按需 Peek"}`,
  });

  // 后台异步投递初始角色协议，不阻塞面板交互
  (async () => {
    const leadMsg = crew.goal
      ? `请先阅读架构师角色协议 ${leadBrief}。本次核心目标：${crew.goal}。请先分析仓库并制定拆解规划，再使用 crew-ctl dispatch 给牛马派单。`
      : `请先阅读架构师角色协议 ${leadBrief}，确认麾下牛马后回复「架构师就绪，请给出项目目标」。`;
    await deliverInitialBrief(crew.lead.terminal, leadMsg);
    await Promise.all(
      workerBriefs.map(({ worker, path }) =>
        deliverInitialBrief(worker.terminal, `请先阅读你的角色协议 ${path} 并严格遵守协作铁律，回复就绪后等待架构师派单。`),
      ),
    );
  })().catch(() => {});

  return crew;
}

export async function adoptTerminalAsLead({
  space,
  terminalInfo,
  isolation = "worktree",
  workerDisplay = "background",
  goal = "",
}) {
  if (!space || !terminalInfo) throw new Error("请选择要绑定为架构师的终端。");
  const folder = activeSpaceFolder(space) || terminalInfo.cwd;
  const machine = space.machine ?? null;
  const repo = await detectGitRepo(folder, machine);
  const effectiveIsolation = isolation === "worktree" && repo.isGit ? "worktree" : "scope";

  const crewId = shortId("cr");
  const dir = crewDirOf(crewId);
  await mkdir(`${dir}/briefs`, { recursive: true });

  await hc([
    "label",
    terminalInfo.address,
    `crew.id=${crewId}`,
    "crew.member=lead-1",
    "crew.role=lead",
  ]).catch(() => {});

  const crew = {
    id: crewId,
    spaceId: space.id,
    folder,
    machine,
    isGit: repo.isGit,
    repoMain: repo.main ?? null,
    repoName: repo.name ?? null,
    baseRef: repo.branch ?? null,
    goal: goal.trim(),
    isolation: effectiveIsolation,
    workerDisplay,
    createdAt: Date.now(),
    lead: {
      memberId: "lead-1",
      presetId: "adopted",
      name: terminalInfo.name || terminalInfo.program?.name || "架构师（已有终端）",
      harness: terminalInfo.program?.key || "custom",
      provider: "",
      model: terminalInfo.title || terminalInfo.program?.name || "live",
      tier: "premium",
      prompt: "",
      terminal: terminalInfo.address,
      termName: terminalInfo.name || terminalInfo.address,
      adopted: true,
    },
    workers: [],
    tasks: [],
  };

  await saveCrew(crew);
  const briefPath = await writeLeadBrief(crew);
  await appendCrewEvent(crew.id, {
    type: "lifecycle",
    from: "user",
    to: "lead-1",
    summary: `已将现有终端 ${terminalInfo.address} 绑定为架构师（Lead）`,
  });

  // 给已有终端提示如何携带 env 调用 crew-ctl
  const ctl = crewCtlPath();
  await hc([
    "send",
    terminalInfo.address,
    `[Crew 已绑定你为项目架构师] 请阅读协议 ${briefPath}。由于你是已有终端，调用中继时请加前缀：CREW_DIR="${dir}" CREW_ID="${crewId}" CREW_MEMBER="lead-1" CREW_ROLE="lead" "${ctl}" <subcmd>`,
  ]).catch(() => {});

  return crew;
}

export async function addWorkerToCrew(crewId, preset, options = {}) {
  const crew = await loadCrew(crewId);
  if (!crew) throw new Error("找不到编制记录。");
  const dir = crewDirOf(crew.id);
  const short = crew.id.replace(/^cr_/, "");
  const nextNum =
    crew.workers.reduce((m, w) => {
      const n = Number(/^w-(\d+)$/.exec(w.memberId)?.[1] ?? 0);
      return Math.max(m, n);
    }, 0) + 1;
  const memberId = `w-${nextNum}`;

  const wantIso = options.isolation ?? crew.isolation ?? "scope";
  const wantDisplay = options.workerDisplay ?? crew.workerDisplay ?? "background";
  const effectiveIso = wantIso === "worktree" && crew.isGit ? "worktree" : "scope";

  let workerCwd = crew.folder;
  let branch = null;
  if (effectiveIso === "worktree" && crew.isGit) {
    const repo = { main: crew.repoMain, name: crew.repoName };
    const wt = await createWorkerWorktree(repo, crew.id, memberId, crew.baseRef, crew.machine);
    workerCwd = wt.path;
    branch = wt.branch;
  }

  const wTermName = sanitizeTermName(`crew-${short}-${memberId}`);
  const wSpawn = await spawnHcTerminal({
    name: wTermName,
    cwd: workerCwd,
    machine: crew.machine,
    parent: crew.lead?.terminal || null,
    spaceId: wantDisplay === "tab" ? crew.spaceId : null,
    labels: {
      "crew.id": crew.id,
      "crew.member": memberId,
      "crew.role": "worker",
      "crew.preset": preset.id,
    },
    envVars: {
      CREW_ID: crew.id,
      CREW_DIR: dir,
      CREW_MEMBER: memberId,
      CREW_ROLE: "worker",
      CREW_CTL: crewCtlPath(),
    },
    argv: buildHarnessArgv(preset),
  });

  if (wantDisplay === "tab") {
    run("terminal.keep", { terminal: wSpawn.address, place: "tab" });
  }

  const allowedPaths = Array.isArray(options.allowedPaths)
    ? options.allowedPaths.filter(Boolean)
    : typeof options.allowedPaths === "string"
      ? options.allowedPaths.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

  const worker = {
    memberId,
    presetId: preset.id,
    name: preset.name,
    harness: preset.harness,
    provider: preset.provider ?? "",
    model: preset.model,
    tier: preset.tier ?? "abundant",
    prompt: preset.prompt ?? "",
    terminal: wSpawn.address,
    termName: wTermName,
    isolation: effectiveIso,
    workerDisplay: wantDisplay,
    cwd: workerCwd,
    branch,
    allowedPaths,
    taskId: null,
  };

  crew.workers.push(worker);
  await saveCrew(crew);
  await writeLeadBrief(crew);
  const wBrief = await writeWorkerBrief(crew, worker);

  await appendCrewEvent(crew.id, {
    type: "lifecycle",
    from: "user",
    to: memberId,
    summary: `已增派 ${worker.name}（${effectiveIso === "worktree" ? `Worktree ${branch}` : "同目录范围"} · ${wantDisplay === "tab" ? "可见 Tab" : "后台 Peek"}）`,
  });

  deliverInitialBrief(
    worker.terminal,
    `请先阅读你的角色协议 ${wBrief} 并严格遵守协作铁律，回复就绪后等待架构师派单。`,
  ).catch(() => {});

  return { crew, worker };
}

export async function dispatchTask(crewId, workerId, { title, details, allowedPaths = "", verify = "" }) {
  const dir = crewDirOf(crewId);
  const args = [
    crewCtlPath(),
    "dispatch",
    workerId,
    "--title",
    title.trim() || "编码任务",
    "--msg",
    details.trim(),
  ];
  if (allowedPaths && allowedPaths.trim()) args.push("--scope", allowedPaths.trim());
  if (verify && verify.trim()) args.push("--verify", verify.trim());

  const res = await exec("env", [
    `CREW_DIR=${dir}`,
    `CREW_ID=${crewId}`,
    "CREW_MEMBER=lead-1",
    "CREW_ROLE=lead",
    ...args,
  ], { timeout: 20000 });

  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "派单失败").trim());
  }
  return res.stdout.trim();
}

export async function reviewWorker(crewId, workerId, { verdict, notes = "" }) {
  const dir = crewDirOf(crewId);
  const res = await exec("env", [
    `CREW_DIR=${dir}`,
    `CREW_ID=${crewId}`,
    "CREW_MEMBER=lead-1",
    "CREW_ROLE=lead",
    crewCtlPath(),
    "review",
    workerId,
    "--verdict",
    verdict,
    "--msg",
    notes,
  ], { timeout: 20000 });
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "审阅记录失败").trim());
  }
  return res.stdout.trim();
}

export async function askLeadToReview(crew, workerId) {
  const worker = crew.workers.find((w) => w.memberId === workerId);
  if (!worker || !crew.lead?.terminal) throw new Error("缺少架构师或牛马终端。");
  const ctl = crewCtlPath();
  const prefix = crew.lead.adopted
    ? `CREW_DIR="${crewDirOf(crew.id)}" CREW_ID="${crew.id}" CREW_MEMBER="lead-1" CREW_ROLE="lead" "${ctl}"`
    : `"${ctl}"`;
  const msg = `[用户触发审阅] 请审阅 ${worker.memberId}（${worker.name}）的工作：先运行 ${prefix} diff ${worker.memberId} 检查改动与是否越界，再运行 ${prefix} review ${worker.memberId} --verdict approve|rework --msg "..." 给出审阅结论。`;
  const r = await hc(["send", crew.lead.terminal, msg]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "发送审阅指令失败").trim());
  await appendCrewEvent(crew.id, {
    type: "user_note",
    from: "user",
    to: "lead-1",
    summary: `已催请架构师审阅 ${worker.name}（${worker.memberId}）`,
  });
}

export async function sendInstructionToLead(crew, text) {
  const body = (text || "").trim();
  if (!body || !crew?.lead?.terminal) return;
  const r = await hc(["send", crew.lead.terminal, body]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "发送指令失败").trim());
  await appendCrewEvent(crew.id, {
    type: "user_note",
    from: "user",
    to: "lead-1",
    summary: body.slice(0, 240),
  });
}

export async function getWorkerDiff(crew, workerId) {
  const worker = crew.workers.find((w) => w.memberId === workerId);
  if (!worker) throw new Error("找不到该编码牛马。");
  const dir = crewDirOf(crew.id);
  const res = await exec("env", [
    `CREW_DIR=${dir}`,
    `CREW_ID=${crew.id}`,
    "CREW_MEMBER=lead-1",
    "CREW_ROLE=lead",
    crewCtlPath(),
    "diff",
    workerId,
    "--json",
  ], { timeout: 15000 });

  let meta = {
    changedFiles: [],
    allowedPaths: worker.allowedPaths ?? [],
    outOfScopeFiles: [],
    stat: "",
  };
  if (res.code === 0) {
    try {
      meta = JSON.parse(res.stdout);
    } catch {}
  }

  let patch = "";
  const cwd = worker.cwd || crew.folder;
  if (cwd && crew.isGit) {
    const isWt = worker.isolation === "worktree";
    const diffArgs = isWt && crew.baseRef ? ["diff", `${crew.baseRef}...HEAD`] : ["diff"];
    const d1 = await git(cwd, diffArgs, crew.machine, 15000);
    const d2 = isWt ? await git(cwd, ["diff"], crew.machine, 15000) : { ok: false, out: "" };
    patch = [d1.out, d2.out].filter(Boolean).join("\n\n").slice(0, 40000);
  }

  return { ...meta, patch, worker };
}

export async function mergeWorkerWorktree(crewId, workerId, cleanup = false) {
  const crew = await loadCrew(crewId);
  if (!crew) throw new Error("找不到编制。");
  const worker = crew.workers.find((w) => w.memberId === workerId);
  if (!worker || worker.isolation !== "worktree" || !worker.branch) {
    throw new Error("该牛马未使用独立 Worktree 分支。");
  }
  const cwd = crew.folder;
  const st = await git(worker.cwd, ["status", "--porcelain"], crew.machine);
  if (st.ok && st.out) {
    throw new Error(`牛马 Worktree 仍有未提交改动，请先让牛马或 Lead 提交到 ${worker.branch} 再合并。`);
  }
  const res = await git(cwd, ["merge", "--no-ff", worker.branch, "-m", `Merge ${worker.branch} (${worker.name})`], crew.machine, 30000);
  if (!res.ok) {
    throw new Error(`合并分支失败（可能存在冲突）：${res.err}`);
  }
  await appendCrewEvent(crew.id, {
    type: "lifecycle",
    from: "user",
    to: workerId,
    summary: `已将 ${worker.branch} 合并回主分支`,
  });
  if (cleanup) {
    await stopWorker(crew.id, workerId, { removeWorktree: true });
  }
  notify({ title: "已合并分支", body: `${worker.branch} 已合并到主分支`, level: "success" });
}

export async function interruptMember(terminal) {
  if (!terminal) return;
  await hc(["interrupt", terminal]).catch(() => {});
}

export async function pauseAllWorkers(crew) {
  if (!crew) return;
  await Promise.all((crew.workers ?? []).map((w) => interruptMember(w.terminal)));
  await appendCrewEvent(crew.id, {
    type: "lifecycle",
    from: "user",
    to: "workers",
    summary: "已中断所有编码牛马的当前回合",
  });
}

export async function stopWorker(crewId, workerId, { removeWorktree = false } = {}) {
  const crew = await loadCrew(crewId);
  if (!crew) return null;
  const idx = crew.workers.findIndex((w) => w.memberId === workerId);
  if (idx < 0) return crew;
  const [worker] = crew.workers.splice(idx, 1);
  if (worker.terminal) {
    run("terminal.kill", { terminal: worker.terminal });
    await hc(["kill", worker.terminal]).catch(() => {});
  }
  if (removeWorktree && worker.isolation === "worktree" && crew.repoMain) {
    await removeWorkerWorktree(crew.repoMain, worker.cwd, worker.branch, crew.machine);
  }
  await saveCrew(crew);
  await writeLeadBrief(crew);
  await appendCrewEvent(crew.id, {
    type: "lifecycle",
    from: "user",
    to: workerId,
    summary: `已移除 ${worker.name}${removeWorktree ? " 并清理 Worktree" : ""}`,
  });
  return crew;
}

export async function disbandCrew(crewId, { killTerminals = true, removeWorktrees = false } = {}) {
  const crew = await loadCrew(crewId);
  if (!crew) return;
  if (killTerminals) {
    for (const w of crew.workers ?? []) {
      if (w.terminal) {
        run("terminal.kill", { terminal: w.terminal });
        await hc(["kill", w.terminal]).catch(() => {});
      }
      if (removeWorktrees && w.isolation === "worktree" && crew.repoMain) {
        await removeWorkerWorktree(crew.repoMain, w.cwd, w.branch, crew.machine);
      }
    }
    if (crew.lead?.terminal && !crew.lead.adopted) {
      run("terminal.kill", { terminal: crew.lead.terminal });
      await hc(["kill", crew.lead.terminal]).catch(() => {});
    }
  }
  await deleteCrewData(crewId);
}

export function reconcileMemberLive(member) {
  if (!member) return { alive: false, status: "offline", hasPane: false };
  const allTerms = terminals();
  const allAgents = agents();
  const allPanes = panes();
  const term = allTerms.find((t) => t.address === member.terminal);
  const ag = allAgents.find((a) => a.address === member.terminal);
  const pane = allPanes.find((p) => p.terminal === member.terminal);
  const alive = Boolean(term && term.state !== "exited" && term.state !== "finished");
  const status = !alive ? "offline" : ag?.status ?? term?.status ?? "idle";
  return {
    alive,
    status,
    hasPane: Boolean(pane),
    focused: Boolean(ag?.focused || pane?.focused),
    since: ag?.since ?? null,
    program: ag?.program ?? term?.program ?? null,
    title: ag?.title ?? term?.title ?? "",
  };
}

export function activeSpace() {
  return spaces().find((s) => s.active) ?? spaces()[0] ?? null;
}
