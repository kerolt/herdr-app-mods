// 独立悬浮指挥台大窗 & 全宽 Tab 视图：左栏展示 Lead ↔ Workers 星型拓扑，右栏展示消息流与选中牛马实时 Diff。
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { closeOverlay, openOverlay, props, run, theme } from "herdr";
import {
  ICONS, MOD_ID, actionPill, iconBtn, renderEventRow, renderMemberCard, segmented,
} from "../ui.js";
import { reconcileMemberLive } from "../orchestrator.js";

export function renderBoard(view, cx) {
  const t = theme();
  const p = props() ?? {};
  const isOverlay = Boolean(p.overlay);
  const crew = view.activeCrew();
  const space = view.currentSpace();
  const events = view.events ?? [];

  const topbar = h_flex()
    .h(40)
    .px(14)
    .gap(8)
    .flex_none()
    .items_center()
    .bg(t.surface)
    .border_b(1)
    .border_color(t.border)
    .child(svg(ICONS.crew).size(15).flex_none().text_color(t.accent))
    .child(div().font_semibold().text_size(13.5).text_color(t.foreground).child("编排指挥台"))
    .when(Boolean(space?.name), (el) =>
      el.child(div().text_size(12).text_color(t.muted).child(`· ${space.name}`)),
    )
    .when(Boolean(crew), (el) =>
      el.child(
        div()
          .h(20)
          .px(7)
          .flex()
          .items_center()
          .rounded(5)
          .bg(t.selected)
          .text_size(11)
          .text_color(t.muted)
          .child(crew.isolation === "worktree" ? "Worktree 隔离" : "同目录范围分工"),
      ),
    )
    .child(div().flex_1())
    .when(Boolean(crew), (el) =>
      el.child(
        actionPill(
          t,
          "board-add-worker",
          "+ 加牛马",
          () =>
            openOverlay({
              mod: MOD_ID,
              kind: "dialog",
              width: 480,
              height: 410,
              props: { dialog: "add-worker", crewId: crew.id },
            }),
          { small: true, accent: true },
        ),
      ),
    )
    .child(
      actionPill(
        t,
        "board-roles",
        "角色工坊",
        () =>
          openOverlay({
            mod: MOD_ID,
            kind: "dialog",
            width: 760,
            height: 560,
            props: { dialog: "roles" },
          }),
        { small: true },
      ),
    )
    .when(isOverlay, (el) =>
      el.child(iconBtn(t, "board-close", ICONS.close, "关闭窗口", () => closeOverlay(p.overlay))),
    );

  if (!crew) {
    return v_flex()
      .id("crew-board-empty")
      .size_full()
      .bg(t.background)
      .text_color(t.foreground)
      .child(topbar)
      .child(
        v_flex()
          .flex_1()
          .items_center()
          .justify_center()
          .gap(10)
          .child(div().text_size(14).font_medium().child("当前工作区尚未启动 Agent 编制"))
          .child(div().text_size(12).text_color(t.muted).child("可在右侧「编排」抽屉中选择团队模板并一键启动。"))
          .child(
            actionPill(t, "board-open-drawer", "打开右侧编排面板", () => {
              run("layout.select", { stack: "panel-body", child: "crew" });
              run("layout.show", { id: "panel" });
            }, { primary: true }),
          ),
      );
  }

  const leadLive = reconcileMemberLive(crew.lead);
  const taskById = new Map((crew.tasks ?? []).map((tk) => [tk.id, tk]));
  const selectedWorker =
    (crew.workers ?? []).find((w) => w.memberId === view.selectedWorkerId) ?? crew.workers?.[0] ?? null;

  const leftCol = v_flex()
    .w("44%")
    .min_w(280)
    .h_full()
    .border_r(1)
    .border_color(t.border)
    .child(
      v_flex()
        .id("board-left-scroll")
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .p(12)
        .gap(10)
        .child(div().text_size(11).font_semibold().text_color(t.dim).child("负责人 · LEAD"))
        .child(
          renderMemberCard(t, {
            member: crew.lead,
            role: "lead",
            live: leadLive,
            task: crew.goal ? { title: crew.goal } : null,
            actions: [
              actionPill(t, "b-lead-peek", "Peek", () => run("terminal.peek", { terminal: crew.lead.terminal }), { small: true, disabled: !leadLive.alive }),
              actionPill(t, "b-lead-go", "跳转终端", () => run("agent.focus", { terminal: crew.lead.terminal }), { small: true, disabled: !leadLive.alive }),
            ],
          }),
        )
        .child(
          h_flex()
            .py(2)
            .gap(8)
            .items_center()
            .child(div().h(1).flex_1().bg(t.border))
            .child(div().text_size(10.5).text_color(t.dim).child("↓ 星型派单 · 禁止牛马互聊"))
            .child(div().h(1).flex_1().bg(t.border)),
        )
        .child(div().text_size(11).font_semibold().text_color(t.dim).child(`编码牛马 · WORKERS (${(crew.workers ?? []).length})`))
        .children(
          (crew.workers ?? []).map((w) => {
            const wLive = reconcileMemberLive(w);
            const tk = w.taskId ? taskById.get(w.taskId) : null;
            const selected = selectedWorker?.memberId === w.memberId;
            return renderMemberCard(t, {
              member: w,
              role: "worker",
              live: wLive,
              task: tk,
              selected,
              onSelect: (_e, cx) => {
                view.selectedWorkerId = w.memberId;
                view.boardRightTab = "diff";
                view.loadBoardDiff(crew, w.memberId, cx);
                cx.notify();
              },
              actions: [
                actionPill(t, `b-peek-${w.memberId}`, "Peek", () => run("terminal.peek", { terminal: w.terminal }), { small: true, disabled: !wLive.alive }),
                actionPill(
                  t,
                  `b-disp-${w.memberId}`,
                  "派单",
                  () =>
                    openOverlay({
                      mod: MOD_ID,
                      kind: "dialog",
                      width: 520,
                      height: 420,
                      props: { dialog: "dispatch", crewId: crew.id, workerId: w.memberId },
                    }),
                  { small: true, disabled: !wLive.alive },
                ),
                actionPill(t, `b-rev-${w.memberId}`, "审阅弹窗", () => view.openReviewDialog(crew.id, w.memberId), {
                  small: true,
                  accent: tk?.status === "in_review",
                }),
              ],
            });
          }),
        ),
    );

  const rightBody =
    view.boardRightTab === "diff" && selectedWorker
      ? renderBoardDiffPane(view, t, crew, selectedWorker, cx)
      : v_flex()
          .id("board-feed-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(12)
          .gap(6)
          .when(events.length === 0, (el) =>
            el.child(div().p(12).text_size(12).text_color(t.dim).child("暂无沟通事件。")),
          )
          .children(
            events
              .slice()
              .reverse()
              .map((ev) =>
                renderEventRow(t, ev, crew, {
                  onReviewWorker: (wid) => {
                    view.selectedWorkerId = wid;
                    view.boardRightTab = "diff";
                    view.loadBoardDiff(crew, wid, cx);
                    cx.notify();
                  },
                }),
              ),
          );

  const rightCol = v_flex()
    .flex_1()
    .min_w(0)
    .h_full()
    .child(
      h_flex()
        .px(12)
        .py(8)
        .gap(8)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(
          div()
            .w(240)
            .child(
              segmented(
                t,
                "board-rtab",
                [
                  { value: "feed", label: `消息流 (${events.length})` },
                  { value: "diff", label: selectedWorker ? `Diff · ${selectedWorker.memberId}` : "Diff" },
                ],
                view.boardRightTab,
                (v, cx) => {
                  view.boardRightTab = v;
                  if (v === "diff" && selectedWorker) view.loadBoardDiff(crew, selectedWorker.memberId, cx);
                  cx.notify();
                },
              ),
            ),
        )
        .child(div().flex_1())
        .when(view.boardRightTab === "diff" && Boolean(selectedWorker), (el) =>
          el.child(
            actionPill(t, "board-diff-refresh", "刷新 Diff", (_e, cx) => view.loadBoardDiff(crew, selectedWorker.memberId, cx), {
              small: true,
            }),
          ),
        ),
    )
    .child(rightBody)
    .child(
      h_flex()
        .px(12)
        .py(9)
        .gap(8)
        .border_t(1)
        .border_color(t.border)
        .items_center()
        .child(
          Input.new(view.quickLeadInput)
            .flex_1()
            .h(30)
            .px(9)
            .rounded(7)
            .border_1()
            .border_color(view.quickLeadFocused ? t.accent : t.input)
            .bg(t.surface)
            .text_size(12.2)
            .text_color(t.foreground),
        )
        .child(
          actionPill(t, "board-send-lead", "发送给架构师", (_e, cx) => view.submitQuickLead(crew, cx), {
            primary: true,
            disabled: !leadLive.alive || !view.quickLeadText.trim(),
          }),
        ),
    );

  return v_flex()
    .id("crew-board")
    .size_full()
    .min_h(0)
    .bg(t.background)
    .text_color(t.foreground)
    .child(topbar)
    .child(h_flex().flex_1().min_h(0).child(leftCol).child(rightCol));
}

function renderBoardDiffPane(view, t, crew, worker, cx) {
  const diff = view.boardDiff;
  const loading = view.boardDiffLoading;

  return v_flex()
    .flex_1()
    .min_h(0)
    .p(12)
    .gap(8)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(div().flex_1().text_size(12.5).font_semibold().child(`${worker.name}（${worker.memberId}）`))
        .child(
          actionPill(t, "b-ask-lead", "交 Lead 审阅", (_e, cx) => view.triggerLeadReview(crew, worker.memberId, cx), {
            small: true,
            accent: true,
          }),
        )
        .child(
          actionPill(t, "b-full-review", "完整审阅 / 合并", () => view.openReviewDialog(crew.id, worker.memberId), {
            small: true,
            primary: true,
          }),
        ),
    )
    .when(loading, (el) => el.child(div().text_size(12).text_color(t.dim).child("正在加载改动信息…")))
    .when(!loading && Boolean(diff?.outOfScopeFiles?.length), (el) =>
      el.child(
        div()
          .px(9)
          .py(6)
          .rounded(7)
          .bg(t.surface)
          .border_1()
          .border_color(t.ansi1)
          .text_size(11.5)
          .text_color(t.ansi1)
          .child(`⚠ 检测到 ${diff.outOfScopeFiles.length} 个越界文件：${diff.outOfScopeFiles.join(", ")}`),
      ),
    )
    .when(!loading && Boolean(diff), (el) =>
      el.child(
        v_flex()
          .id("board-diff-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(10)
          .rounded(8)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .gap(6)
          .child(
            div()
              .text_size(11.5)
              .text_color(t.muted)
              .child(
                diff.changedFiles?.length
                  ? `改动文件 (${diff.changedFiles.length})：${diff.changedFiles.join(", ")}`
                  : "当前暂无未合并/未提交的文件改动。",
              ),
          )
          .when(Boolean(diff.patch || diff.stat), (el2) =>
            el2.child(
              div()
                .text_size(11)
                .text_color(t.foreground)
                .child(diff.patch || diff.stat),
            ),
          ),
      ),
    );
}
