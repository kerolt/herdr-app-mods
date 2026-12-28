// 轻量高频操作弹窗：添加牛马（含隔离模式 + Peek/Tab 开关）、派单、给架构师发指令、解散确认。
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { closeOverlay, notify, props, theme } from "herdr";
import {
  addWorkerToCrew, disbandCrew, dispatchTask, sendInstructionToLead,
} from "../orchestrator.js";
import { loadCrew, loadPresets } from "../store.js";
import { ICONS, actionPill, harnessIcon, iconBtn, segmented } from "../ui.js";

export class ActionDialogController {
  constructor(cx) {
    const p = props() ?? {};
    this.kind = p.dialog;
    this.crewId = p.crewId;
    this.workerId = p.workerId;
    this.crew = null;
    this.presets = null;
    this.busy = false;
    this.error = "";

    // 添加牛马字段
    this.selectedRoleId = null;
    this.isolation = "worktree";
    this.workerDisplay = "background"; // 默认后台运行，按需 Peek

    // 解散确认选项
    this.killTerminals = true;
    this.removeWorktrees = false;

    // 文本输入状态
    this.titleInput = InputState.new({ placeholder: "例如：实现 JWT 鉴权中间件" });
    this.scopeInput = InputState.new({ placeholder: "允许改动路径（逗号分隔，如 src/auth/**, tests/auth/**）" });
    this.verifyInput = InputState.new({ placeholder: "验收命令（可选，如 npm test）" });
    this.bodyInput = TextareaState.new({
      placeholder:
        this.kind === "send-lead"
          ? "输入要交给架构师规划或调整的目标…"
          : "输入清晰的执行要求、接口约束与注意事项…",
    });

    this.load(cx);
  }

  release() {
    this.titleInput.release();
    this.scopeInput.release();
    this.verifyInput.release();
    this.bodyInput.release();
  }

  load(cx) {
    cx.spawn(async (cx) => {
      const [crew, presets] = await Promise.all([loadCrew(this.crewId), loadPresets()]);
      this.crew = crew;
      this.presets = presets;
      if (crew) {
        this.isolation = crew.isGit ? (crew.isolation ?? "worktree") : "scope";
        this.workerDisplay = crew.workerDisplay ?? "background";
      }
      const workers = (presets?.roles ?? []).filter((r) => r.role !== "lead");
      this.selectedRoleId = workers[0]?.id ?? presets?.roles?.[0]?.id ?? null;
      cx.notify();
    });
  }

  submit(cx) {
    const overlay = props()?.overlay;
    this.busy = true;
    this.error = "";
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        if (this.kind === "add-worker") {
          const role = (this.presets?.roles ?? []).find((r) => r.id === this.selectedRoleId);
          if (!role) throw new Error("请选择牛马角色预设。");
          await addWorkerToCrew(this.crewId, role, {
            isolation: this.isolation,
            workerDisplay: this.workerDisplay,
            allowedPaths: this.scopeInput.value(),
          });
          notify({ title: "已添加编码牛马", body: role.name, level: "success" });
        } else if (this.kind === "dispatch") {
          const title = this.titleInput.value().trim();
          const details = this.bodyInput.value().trim();
          if (!title || !details) throw new Error("请填写任务标题和任务详情。");
          await dispatchTask(this.crewId, this.workerId, {
            title,
            details,
            allowedPaths: this.scopeInput.value(),
            verify: this.verifyInput.value(),
          });
          notify({ title: "已派单", body: `${this.workerId} · ${title}`, level: "success" });
        } else if (this.kind === "send-lead") {
          const msg = this.bodyInput.value().trim();
          if (!msg) throw new Error("请输入指令内容。");
          await sendInstructionToLead(this.crew, msg);
          notify({ title: "已发送给架构师", level: "success" });
        } else if (this.kind === "disband") {
          await disbandCrew(this.crewId, {
            killTerminals: this.killTerminals,
            removeWorktrees: this.removeWorktrees,
          });
          notify({ title: "已解散编制", level: "info" });
        }
        closeOverlay(overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme();
    const overlay = props()?.overlay;
    const titles = {
      "add-worker": "添加编码牛马",
      dispatch: `向 ${this.workerId ?? "牛马"} 派发任务`,
      "send-lead": "向架构师下发目标 / 指令",
      disband: "解散当前 Agent 编制",
    };

    const header = h_flex()
      .h(42)
      .px(16)
      .gap(8)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_1().text_size(14).font_semibold().child(titles[this.kind] ?? "操作"))
      .child(iconBtn(t, "act-close", ICONS.close, "关闭", () => closeOverlay(overlay)));

    let content;
    if (this.kind === "add-worker") content = this.renderAddWorker(t);
    else if (this.kind === "dispatch") content = this.renderDispatch(t);
    else if (this.kind === "send-lead") content = this.renderSendLead(t);
    else content = this.renderDisband(t);

    const submitLabel = {
      "add-worker": this.busy ? "正在拉起…" : "启动并挂载牛马",
      dispatch: this.busy ? "派单中…" : "确认派单",
      "send-lead": this.busy ? "发送中…" : "发送给架构师",
      disband: this.busy ? "清理中…" : "确认解散",
    }[this.kind];

    return v_flex()
      .id(`crew-action-${this.kind}`)
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .child(header)
      .when(Boolean(this.error), (el) =>
        el.child(div().px(16).py(6).bg(t.surface).text_size(11.5).text_color(t.ansi1).child(this.error)),
      )
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(16).gap(12).child(content))
      .child(
        h_flex()
          .px(16)
          .py(11)
          .gap(8)
          .border_t(1)
          .border_color(t.border)
          .justify_end()
          .child(actionPill(t, "act-cancel", "取消", () => closeOverlay(overlay)))
          .child(
            actionPill(t, "act-submit", submitLabel, (_e, cx) => this.submit(cx), {
              primary: this.kind !== "disband",
              danger: this.kind === "disband",
              disabled: this.busy,
            }),
          ),
      );
  }

  renderAddWorker(t) {
    const workers = (this.presets?.roles ?? []).filter((r) => r.role !== "lead");
    const isGit = this.crew?.isGit === true;
    return v_flex()
      .gap(12)
      .child(
        v_flex()
          .gap(6)
          .child(div().text_size(11.5).text_color(t.muted).child("选择牛马角色预设（高配额执行层）"))
          .child(
            v_flex()
              .gap(5)
              .children(
                workers.map((r) => {
                  const active = r.id === this.selectedRoleId;
                  return h_flex()
                    .id(`aw-role-${r.id}`)
                    .px(10)
                    .py(8)
                    .gap(8)
                    .rounded(8)
                    .items_center()
                    .bg(active ? t.selected : t.raised)
                    .border_1()
                    .border_color(active ? t.accent : t.border)
                    .cursor_pointer()
                    .on_click((_e, cx) => {
                      this.selectedRoleId = r.id;
                      cx.notify();
                    })
                    .child(harnessIcon(r.harness, 15, t.foreground))
                    .child(
                      v_flex()
                        .flex_1()
                        .min_w(0)
                        .child(div().text_size(12.2).font_medium().child(r.name))
                        .child(div().text_size(11).text_color(t.dim).child(`${r.harness} · ${r.model}`)),
                    );
                }),
              ),
          ),
      )
      .child(
        v_flex()
          .gap(5)
          .child(div().text_size(11.5).text_color(t.muted).child("代码防冲突隔离"))
          .child(
            segmented(
              t,
              "aw-iso",
              [
                { value: "worktree", label: "独立 Worktree", disabled: !isGit },
                { value: "scope", label: "同目录按范围分工" },
              ],
              isGit ? this.isolation : "scope",
              (v, cx) => {
                this.isolation = v;
                cx.notify();
              },
            ),
          ),
      )
      .child(
        v_flex()
          .gap(5)
          .child(div().text_size(11.5).text_color(t.muted).child("牛马终端展示方式"))
          .child(
            segmented(
              t,
              "aw-display",
              [
                { value: "background", label: "后台 · 按需 Peek（默认）" },
                { value: "tab", label: "同时打开为 Tab" },
              ],
              this.workerDisplay,
              (v, cx) => {
                this.workerDisplay = v;
                cx.notify();
              },
            ),
          ),
      )
      .when(this.isolation === "scope" || !isGit, (el) =>
        el.child(
          v_flex()
            .gap(4)
            .child(div().text_size(11.5).text_color(t.muted).child("初始允许改动范围（可选）"))
            .child(
              Input.new(this.scopeInput)
                .h(32)
                .px(9)
                .rounded(7)
                .border_1()
                .border_color(t.input)
                .bg(t.background)
                .text_size(12)
                .text_color(t.foreground),
            ),
        ),
      );
  }

  renderDispatch(t) {
    return v_flex()
      .gap(10)
      .child(
        v_flex()
          .gap(4)
          .child(div().text_size(11.5).text_color(t.muted).child("任务标题"))
          .child(
            Input.new(this.titleInput)
              .h(32)
              .px(9)
              .rounded(7)
              .border_1()
              .border_color(t.input)
              .bg(t.background)
              .text_size(12.5)
              .text_color(t.foreground),
          ),
      )
      .child(
        v_flex()
          .gap(4)
          .child(div().text_size(11.5).text_color(t.muted).child("允许改动范围（Scope Lock，可选）"))
          .child(
            Input.new(this.scopeInput)
              .h(30)
              .px(9)
              .rounded(7)
              .border_1()
              .border_color(t.input)
              .bg(t.background)
              .text_size(12)
              .text_color(t.foreground),
          ),
      )
      .child(
        v_flex()
          .gap(4)
          .child(div().text_size(11.5).text_color(t.muted).child("验收命令（可选）"))
          .child(
            Input.new(this.verifyInput)
              .h(30)
              .px(9)
              .rounded(7)
              .border_1()
              .border_color(t.input)
              .bg(t.background)
              .text_size(12)
              .text_color(t.foreground),
          ),
      )
      .child(
        v_flex()
          .gap(4)
          .child(div().text_size(11.5).text_color(t.muted).child("详细任务要求"))
          .child(
            Textarea.new(this.bodyInput)
              .h(120)
              .px(9)
              .py(7)
              .rounded(7)
              .border_1()
              .border_color(t.input)
              .bg(t.background)
              .text_size(12)
              .text_color(t.foreground),
          ),
      );
  }

  renderSendLead(t) {
    return v_flex()
      .gap(6)
      .child(div().text_size(11.5).text_color(t.muted).child("消息会直接送达架构师终端并记录到编排时间线"))
      .child(
        Textarea.new(this.bodyInput)
          .h(110)
          .px(9)
          .py(7)
          .rounded(7)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          .text_size(12.2)
          .text_color(t.foreground),
      );
  }

  renderDisband(t) {
    const toggleRow = (id, label, value, onToggle) =>
      h_flex()
        .id(id)
        .px(10)
        .py(8)
        .gap(8)
        .rounded(7)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .items_center()
        .cursor_pointer()
        .on_click(onToggle)
        .child(
          div()
            .size(14)
            .rounded(4)
            .border_1()
            .border_color(value ? t.accent : t.dim)
            .when(value, (el) => el.bg(t.accent)),
        )
        .child(div().text_size(12).child(label));

    return v_flex()
      .gap(8)
      .child(div().text_size(12).text_color(t.muted).child("解散后会清除当前 Space 的编排记录与事件流。"))
      .child(
        toggleRow("disband-kill", "同时终止本次编排拉起的终端进程", this.killTerminals, (_e, cx) => {
          this.killTerminals = !this.killTerminals;
          cx.notify();
        }),
      )
      .child(
        toggleRow("disband-wt", "同时清理牛马的独立 Git Worktree 与临时分支", this.removeWorktrees, (_e, cx) => {
          this.removeWorktrees = !this.removeWorktrees;
          cx.notify();
        }),
      );
  }
}
