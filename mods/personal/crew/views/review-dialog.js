// 牛马 Diff 审阅弹窗：查看改动文件、Scope Lock 越界检查、完整 Diff，并支持验收通过 / 打回返工 / 交 Lead 审 / 合并 Worktree。
import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { closeOverlay, notify, props, run, theme } from "herdr";
import {
  askLeadToReview, getWorkerDiff, mergeWorkerWorktree, reviewWorker,
} from "../orchestrator.js";
import { loadCrew } from "../store.js";
import { ICONS, actionPill, iconBtn } from "../ui.js";

export class ReviewDialogController {
  constructor(cx) {
    const p = props() ?? {};
    this.crewId = p.crewId;
    this.workerId = p.workerId;
    this.crew = null;
    this.diff = null;
    this.loading = true;
    this.busy = false;
    this.error = "";
    this.notesInput = TextareaState.new({ placeholder: "审阅批注（打回返工时建议写明具体修正点）…" });
    this.load(cx);
  }

  release() {
    this.notesInput.release();
  }

  load(cx) {
    this.loading = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.crew = await loadCrew(this.crewId);
        if (!this.crew) throw new Error("找不到编制记录。");
        this.diff = await getWorkerDiff(this.crew, this.workerId);
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  runAction(fn, cx) {
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await fn();
        closeOverlay(props()?.overlay);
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
    const worker = this.diff?.worker ?? this.crew?.workers?.find((w) => w.memberId === this.workerId);
    const isWt = worker?.isolation === "worktree";
    const changed = this.diff?.changedFiles ?? [];
    const oos = this.diff?.outOfScopeFiles ?? [];

    const header = h_flex()
      .h(44)
      .px(16)
      .gap(8)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(14)
          .font_semibold()
          .child(`审阅改动 · ${worker?.name ?? this.workerId}`),
      )
      .when(Boolean(worker?.terminal), (el) =>
        el.child(
          actionPill(t, "rev-peek", "Peek 终端", () => run("terminal.peek", { terminal: worker.terminal }), {
            small: true,
          }),
        ),
      )
      .child(actionPill(t, "rev-reload", "刷新", (_e, cx) => this.load(cx), { small: true }))
      .child(iconBtn(t, "rev-close", ICONS.close, "关闭", () => closeOverlay(overlay)));

    return v_flex()
      .id("crew-review-dialog")
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .child(header)
      .when(Boolean(this.error), (el) =>
        el.child(div().px(16).py(6).bg(t.surface).text_size(11.5).text_color(t.ansi1).child(this.error)),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .p(14)
          .gap(10)
          .when(this.loading, (el) =>
            el.child(div().text_size(12).text_color(t.dim).child("正在获取 Git Diff 与范围校验…")),
          )
          .when(!this.loading && Boolean(this.diff), (el) =>
            el
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .px(7)
                      .py(3)
                      .rounded(5)
                      .bg(t.selected)
                      .text_size(11)
                      .text_color(t.muted)
                      .child(isWt ? `⎇ ${worker.branch}` : "同目录范围模式"),
                  )
                  .child(
                    div()
                      .text_size(11.5)
                      .text_color(t.muted)
                      .child(`改动 ${changed.length} 个文件`),
                  )
                  .when(oos.length > 0, (el2) =>
                    el2.child(
                      div()
                        .px(7)
                        .py(3)
                        .rounded(5)
                        .bg(t.surface)
                        .border_1()
                        .border_color(t.ansi1)
                        .text_size(11)
                        .text_color(t.ansi1)
                        .child(`⚠ ${oos.length} 个文件超出允许范围`),
                    ),
                  )
                  .when(oos.length === 0 && (worker?.allowedPaths?.length ?? 0) > 0, (el2) =>
                    el2.child(
                      div()
                        .px(7)
                        .py(3)
                        .rounded(5)
                        .bg(t.selected)
                        .text_size(11)
                        .text_color(t.ansi2)
                        .child("✓ 改动全部在允许范围内"),
                    ),
                  ),
              )
              .when(oos.length > 0, (el2) =>
                el2.child(
                  div()
                    .px(10)
                    .py(6)
                    .rounded(7)
                    .bg(t.surface)
                    .border_1()
                    .border_color(t.ansi1)
                    .text_size(11.5)
                    .text_color(t.ansi1)
                    .child(`越界路径：${oos.join(", ")}`),
                ),
              )
              .child(
                v_flex()
                  .id("rev-diff-scroll")
                  .flex_1()
                  .min_h(0)
                  .overflow_y_scrollbar()
                  .p(10)
                  .rounded(8)
                  .bg(t.background)
                  .border_1()
                  .border_color(t.border)
                  .gap(6)
                  .when(changed.length > 0, (el2) =>
                    el2.child(div().text_size(11).text_color(t.dim).child(`文件清单：${changed.join(", ")}`)),
                  )
                  .child(
                    div()
                      .text_size(11)
                      .text_color(t.foreground)
                      .child(this.diff.patch || this.diff.stat || "当前没有检测到未提交或未合并的 Git Diff。"),
                  ),
              )
              .child(
                Textarea.new(this.notesInput)
                  .h(64)
                  .px(9)
                  .py(6)
                  .rounded(7)
                  .border_1()
                  .border_color(t.input)
                  .bg(t.background)
                  .text_size(12)
                  .text_color(t.foreground),
              ),
          ),
      )
      .child(
        h_flex()
          .px(14)
          .py(10)
          .gap(7)
          .border_t(1)
          .border_color(t.border)
          .items_center()
          .child(
            actionPill(
              t,
              "rev-ask-lead",
              "交由架构师审阅",
              (_e, cx) =>
                this.runAction(async () => {
                  await askLeadToReview(this.crew, this.workerId);
                  notify({ title: "已通知架构师审阅", body: worker?.name ?? this.workerId, level: "info" });
                }, cx),
              { accent: true, disabled: this.busy || !this.crew },
            ),
          )
          .when(isWt, (el) =>
            el.child(
              actionPill(
                t,
                "rev-merge",
                "合并回主分支",
                (_e, cx) =>
                  this.runAction(async () => {
                    await mergeWorkerWorktree(this.crewId, this.workerId, false);
                  }, cx),
                { disabled: this.busy },
              ),
            ),
          )
          .child(div().flex_1())
          .child(
            actionPill(
              t,
              "rev-rework",
              "打回返工",
              (_e, cx) =>
                this.runAction(async () => {
                  await reviewWorker(this.crewId, this.workerId, {
                    verdict: "rework",
                    notes: this.notesInput.value().trim() || "请按要求修改后重新汇报。",
                  });
                  notify({ title: "已打回返工", body: worker?.name ?? this.workerId, level: "warning" });
                }, cx),
              { danger: true, disabled: this.busy },
            ),
          )
          .child(
            actionPill(
              t,
              "rev-approve",
              "验收通过",
              (_e, cx) =>
                this.runAction(async () => {
                  await reviewWorker(this.crewId, this.workerId, {
                    verdict: "approve",
                    notes: this.notesInput.value().trim() || "审阅通过。",
                  });
                  notify({ title: "审阅通过", body: worker?.name ?? this.workerId, level: "success" });
                }, cx),
              { primary: true, disabled: this.busy },
            ),
          ),
      );
  }
}
