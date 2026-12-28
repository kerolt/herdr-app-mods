// Herdr App Agent 编排 Mod（crew）主入口。
// 负责根据 props 路由到：后台热键监听（keys）、右侧抽屉（drawer）、独立指挥台（board）与各类弹窗（roles/action/review）。
import { View, div } from "gpui-kit";
import { InputState, TextareaState } from "gpui-base";
import {
  checking, focused, layout, nextCommand, notify, openOverlay, props, run,
  setShared, shared, spaces, terminals, watchFolder,
} from "herdr";
import {
  activeSpace, activeSpaceFolder, adoptTerminalAsLead, askLeadToReview, detectGitRepo,
  getWorkerDiff, interruptMember, launchCrew, pauseAllWorkers, sendInstructionToLead, stopWorker,
} from "./orchestrator.js";
import {
  crewDirOf, findCrewForSpace, listCrews, loadCrewEvents, loadPresets,
} from "./store.js";
import { MOD_ID } from "./ui.js";
import { renderDrawer } from "./views/drawer.js";
import { renderBoard } from "./views/board.js";
import { RolesDialogController } from "./views/roles-dialog.js";
import { ActionDialogController } from "./views/action-dialog.js";
import { ReviewDialogController } from "./views/review-dialog.js";

function findNode(node, id) {
  if (!node || !id) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const match = findNode(child, id);
    if (match) return match;
  }
  return null;
}

export default class CrewView extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.keysOnly = p.keys === true;
    this.bare = p.bare === true;
    this.panelId = p.panel ?? null;
    this.mode = p.mode ?? "drawer";
    this.dialogKind = p.dialog ?? null;

    // 1. 0px 隐藏热键与面板注册监听器（复刻 usage mod 接入模式）
    if (this.keysOnly) {
      if (!checking() && p.show?.child) {
        const listed = shared("workspace.panels");
        if (Array.isArray(listed) && !listed.includes(p.show.child)) {
          setShared("workspace.panels", [...listed, p.show.child]);
        }
      }
      if (!checking()) {
        cx.spawn(async () => {
          for (;;) {
            const cmd = await nextCommand();
            if (cmd === "toggle") this.toggleDrawer(p.show);
            else if (cmd === "popout") this.openBoardWindow();
            else if (cmd === "roles") {
              openOverlay({
                mod: MOD_ID,
                kind: "dialog",
                width: 760,
                height: 560,
                props: { dialog: "roles" },
              });
            }
          }
        });
      }
      return;
    }

    // 2. 弹窗路由
    if (this.dialogKind === "roles") {
      this.dialog = new RolesDialogController(cx);
      return;
    }
    if (["add-worker", "dispatch", "send-lead", "disband"].includes(this.dialogKind)) {
      this.dialog = new ActionDialogController(cx);
      return;
    }
    if (this.dialogKind === "review") {
      this.dialog = new ReviewDialogController(cx);
      return;
    }

    // 3. 主视图（右侧抽屉 / 独立指挥台大窗 / 全宽 Tab）状态
    this.presets = null;
    this.crews = [];
    this.events = [];
    this.repoInfo = null;
    this.lastSpaceKey = null;
    this.lastRev = null;
    this.watchHandle = null;
    this.watchedCrewId = null;

    this.tab = "overview"; // overview | feed | tasks
    this.feedFilter = "all";
    this.boardRightTab = "feed"; // feed | diff
    this.selectedWorkerId = null;
    this.boardDiff = null;
    this.boardDiffLoading = false;

    // 引导页配置项（默认 Worktree + 后台按需 Peek）
    this.setupTemplateId = "tpl-standard";
    this.setupIsolation = "worktree";
    this.setupWorkerDisplay = "background";
    this.busy = false;
    this.error = "";

    this.goalInput = TextareaState.new({ placeholder: "描述当前需求或留空直接启动架构师…" });
    this.goalFocused = false;
    this.goalInput.on("focus", (_e, cx) => { this.goalFocused = true; cx.notify(); });
    this.goalInput.on("blur", (_e, cx) => { this.goalFocused = false; cx.notify(); });

    this.quickLeadText = "";
    this.quickLeadFocused = false;
    this.quickLeadInput = InputState.new({ placeholder: "给架构师发指令（回车发送）…" });
    this.quickLeadInput.on("change", (_e, cx) => { this.quickLeadText = this.quickLeadInput.value(); cx.notify(); });
    this.quickLeadInput.on("focus", (_e, cx) => { this.quickLeadFocused = true; cx.notify(); });
    this.quickLeadInput.on("blur", (_e, cx) => { this.quickLeadFocused = false; cx.notify(); });
    this.quickLeadInput.on("submit", (_e, cx) => {
      const crew = this.activeCrew();
      if (crew) this.submitQuickLead(crew, cx);
    });

    if (!checking()) {
      this.reloadAll(cx);
    }
  }

  async close() {
    this.watchHandle?.cancel();
    this.watchHandle = null;
    this.dialog?.release?.();
    this.goalInput?.release?.();
    this.quickLeadInput?.release?.();
  }

  toggleDrawer(show) {
    if (!show?.panel || !show?.stack || !show?.child) return;
    const root = layout();
    const panel = findNode(root, show.panel);
    const body = findNode(root, show.stack);
    const open = panel && !panel.hidden && body?.active === show.child;
    if (open) {
      run("layout.hide", { id: show.panel });
    } else {
      run("layout.select", { stack: show.stack, child: show.child });
      run("layout.show", { id: show.panel });
    }
  }

  currentSpace() {
    return activeSpace();
  }

  activeCrew() {
    const sp = this.currentSpace();
    if (!sp) return null;
    return findCrewForSpace(this.crews, sp.id, activeSpaceFolder(sp));
  }

  reloadAll(cx) {
    cx.spawn(async (cx) => {
      try {
        const [presets, crews] = await Promise.all([loadPresets(), listCrews()]);
        this.presets = presets;
        this.crews = crews;
        if (presets?.defaults) {
          if (!this.setupTemplateId && presets.templates?.[0]) this.setupTemplateId = presets.templates[0].id;
        }
        const sp = this.currentSpace();
        const folder = activeSpaceFolder(sp);
        if (folder) {
          this.repoInfo = await detectGitRepo(folder, sp?.machine ?? null);
        } else {
          this.repoInfo = { isGit: false };
        }
        const crew = this.activeCrew();
        this.events = crew ? await loadCrewEvents(crew.id, 120) : [];
        this.syncWatcher(crew?.id ?? null, cx);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  // 通过 watchFolder 监听 crew-ctl 写入的 state.json 与 events.jsonl，无需高频轮询
  syncWatcher(crewId, cx) {
    if (this.watchedCrewId === crewId) return;
    this.watchHandle?.cancel();
    this.watchHandle = null;
    this.watchedCrewId = crewId;
    if (!crewId || checking()) return;

    const dir = crewDirOf(crewId);
    cx.spawn(async (cx) => {
      while (this.watchedCrewId === crewId) {
        let handle;
        try {
          handle = watchFolder(dir);
          this.watchHandle = handle;
          const changed = await handle;
          if (this.watchedCrewId !== crewId || !changed || changed.length === 0) break;
          const [crews, events] = await Promise.all([listCrews(), loadCrewEvents(crewId, 120)]);
          this.crews = crews;
          this.events = events;
          cx.notify();
        } catch {
          break;
        }
      }
    });
  }

  openBoardWindow() {
    openOverlay({
      mod: MOD_ID,
      kind: "window",
      key: "crew-board-window",
      width: 900,
      height: 600,
      props: { mode: "board" },
    });
  }

  openBoardTab() {
    run("tab.new", { name: "编排指挥台", mod: MOD_ID, props: { mode: "board" } });
  }

  openReviewDialog(crewId, workerId) {
    openOverlay({
      mod: MOD_ID,
      kind: "dialog",
      width: 720,
      height: 560,
      props: { dialog: "review", crewId, workerId },
    });
  }

  launchFromSetup(tpl, leadRole, workerRoles, cx) {
    const sp = this.currentSpace();
    if (!sp || !leadRole) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await launchCrew({
          space: sp,
          leadPreset: leadRole,
          workerPresets: workerRoles,
          isolation: this.repoInfo?.isGit ? this.setupIsolation : "scope",
          workerDisplay: this.setupWorkerDisplay,
          goal: this.goalInput.value(),
        });
        this.goalInput.set_value("");
        notify({ title: "编制已启动", body: tpl?.name ?? leadRole.name, level: "success" });
        this.reloadAll(cx);
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  adoptFocusedTerminal(cx) {
    const sp = this.currentSpace();
    const f = focused();
    const term = f?.terminal ? terminals().find((t) => t.address === f.terminal) : null;
    if (!sp || !term) {
      this.error = "请先点击聚焦一个运行中的终端，再将其绑定为架构师。";
      cx.notify();
      return;
    }
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await adoptTerminalAsLead({
          space: sp,
          terminalInfo: term,
          isolation: this.repoInfo?.isGit ? this.setupIsolation : "scope",
          workerDisplay: this.setupWorkerDisplay,
          goal: this.goalInput.value(),
        });
        notify({ title: "已绑定架构师", body: term.name || term.address, level: "success" });
        this.reloadAll(cx);
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  submitQuickLead(crew, cx) {
    const text = this.quickLeadText.trim();
    if (!text) return;
    this.quickLeadText = "";
    this.quickLeadInput.set_value("");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await sendInstructionToLead(crew, text);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  triggerLeadReview(crew, workerId, cx) {
    cx.spawn(async (cx) => {
      try {
        await askLeadToReview(crew, workerId);
        notify({ title: "已催请架构师审阅", body: workerId, level: "info" });
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  interruptTerminal(terminal, cx) {
    cx.spawn(async (cx) => {
      await interruptMember(terminal);
      cx.notify();
    });
  }

  pauseAll(crew, cx) {
    cx.spawn(async (cx) => {
      await pauseAllWorkers(crew);
      notify({ title: "已中断所有牛马当前回合", level: "info" });
      cx.notify();
    });
  }

  removeWorker(crewId, workerId, cx) {
    cx.spawn(async (cx) => {
      try {
        await stopWorker(crewId, workerId, { removeWorktree: false });
        this.reloadAll(cx);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  loadBoardDiff(crew, workerId, cx) {
    this.boardDiffLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.boardDiff = await getWorkerDiff(crew, workerId);
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.boardDiffLoading = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    if (this.keysOnly) return div().id("crew-keys");
    if (this.dialog) return this.dialog.render(cx);

    // 监听 Space 切换与全局数据版本号变更，自动同步当前 Space 的编制与事件流
    const sp = this.currentSpace();
    const spaceKey = sp ? `${sp.id}|${activeSpaceFolder(sp) ?? ""}` : "";
    const rev = shared("crew.rev");
    if (!checking() && (spaceKey !== this.lastSpaceKey || rev !== this.lastRev)) {
      this.lastSpaceKey = spaceKey;
      this.lastRev = rev;
      this.reloadAll(cx);
    }

    if (this.mode === "board") return renderBoard(this, cx);
    return renderDrawer(this, cx);
  }
}
