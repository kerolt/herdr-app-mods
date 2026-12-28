// 右侧抽屉主视图（368px 窄版）：包含无编制时的「一键启队」引导态，以及运行态的「总览 / 消息流 / 任务」三段视图。
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, Textarea } from "gpui-base";
import { openOverlay, run, theme } from "herdr";
import {
  ICONS, MOD_ID, actionPill, iconBtn, renderEventRow, renderMemberCard, segmented,
} from "../ui.js";
import { reconcileMemberLive } from "../orchestrator.js";

export function renderDrawer(view, cx) {
  const t = theme();
  const bare = view.bare;
  const crew = view.activeCrew();
  const space = view.currentSpace();
  const events = view.events ?? [];
  const pendingReviewCount = (crew?.tasks ?? []).filter((tk) => tk.status === "in_review").length;
  const violationCount = events.filter((e) => e.type === "violation").length;

  const header = h_flex()
    .h(bare ? 32 : 36)
    .px(bare ? 12 : 10)
    .gap(6)
    .flex_none()
    .items_center()
    .when(!bare, (el) => el.border_b(1).border_color(t.border))
    .child(svg(ICONS.crew).size(14).flex_none().text_color(t.accent))
    .child(div().font_semibold().text_size(13).text_color(t.foreground).child("编排"))
    .when(Boolean(space?.name), (el) =>
      el.child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11.5)
          .text_color(t.dim)
          .child(`· ${space.name}`),
      ),
    )
    .when(!space?.name, (el) => el.child(div().flex_1()))
    .when(pendingReviewCount > 0, (el) =>
      el.child(
        div()
          .h(18)
          .px(6)
          .flex()
          .items_center()
          .rounded(9)
          .bg(t.selected)
          .text_size(10.5)
          .font_medium()
          .text_color(t.done)
          .child(`${pendingReviewCount} 待审`),
      ),
    )
    .child(
      iconBtn(t, "crew-open-roles", ICONS.sliders, "角色工坊（配置 Harness 与模型）", () =>
        openOverlay({
          mod: MOD_ID,
          kind: "dialog",
          width: 760,
          height: 560,
          props: { dialog: "roles" },
        }),
      ),
    )
    .child(
      iconBtn(t, "crew-popout-window", ICONS.popout, "弹出独立指挥台大窗", () =>
        view.openBoardWindow(),
      ),
    )
    .when(Boolean(view.panelId), (el) =>
      el.child(iconBtn(t, "crew-close-panel", ICONS.close, "关闭面板", () => run("layout.hide", { id: view.panelId }))),
    );

  const body = crew
    ? renderActiveCrew(view, t, crew, events, violationCount, cx)
    : renderSetupGuide(view, t, space, cx);

  return v_flex()
    .id("crew-drawer")
    .size_full()
    .min_h(0)
    .overflow_hidden()
    .text_color(t.foreground)
    .text_size(13)
    .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
    .child(header)
    .when(Boolean(view.error), (el) =>
      el.child(
        h_flex()
          .mx(8)
          .mb(4)
          .px(8)
          .py(6)
          .gap(6)
          .rounded(7)
          .bg(t.surface)
          .border_1()
          .border_color(t.ansi1)
          .items_center()
          .child(div().flex_1().text_size(11.5).text_color(t.ansi1).child(view.error))
          .child(iconBtn(t, "crew-clear-err", ICONS.close, "清除错误", (_e, cx) => { view.error = ""; cx.notify(); }, 20)),
      ),
    )
    .child(body);
}

function renderSetupGuide(view, t, space, cx) {
  const presets = view.presets;
  const templates = presets?.templates ?? [];
  const roles = presets?.roles ?? [];
  const selectedTpl = templates.find((x) => x.id === view.setupTemplateId) ?? templates[0];
  const isGit = view.repoInfo?.isGit === true;
  const leadRole = roles.find((r) => r.id === selectedTpl?.leadRoleId);
  const workerRoles = (selectedTpl?.workerRoleIds ?? []).map((id) => roles.find((r) => r.id === id)).filter(Boolean);

  return v_flex()
    .id("crew-setup-scroll")
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .px(10)
    .pt(6)
    .pb(14)
    .gap(12)
    .child(
      v_flex()
        .p(10)
        .gap(4)
        .rounded(9)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("组建当前项目的 Agent 编制"))
        .child(
          div()
            .text_size(11.5)
            .text_color(t.muted)
            .child("强模型担任架构师拆解任务与审阅，高配额模型作为牛马并行编码，牛马间隔离防互聊。"),
        )
        .when(Boolean(view.repoInfo?.branch), (el) =>
          el.child(
            div()
              .pt(2)
              .text_size(11)
              .text_color(t.dim)
              .child(`仓库：${view.repoInfo.name} · 分支 ${view.repoInfo.branch}`),
          ),
        ),
    )
    .child(
      v_flex()
        .gap(6)
        .child(
          h_flex()
            .items_center()
            .child(div().flex_1().text_size(11.5).font_medium().text_color(t.muted).child("团队模板"))
            .child(
              div()
                .id("crew-setup-edit-roles")
                .text_size(11)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((s) => s.opacity(0.8))
                .on_click(() =>
                  openOverlay({
                    mod: MOD_ID,
                    kind: "dialog",
                    width: 760,
                    height: 560,
                    props: { dialog: "roles" },
                  }),
                )
                .child("配置角色 / 模板 ↗"),
            ),
        )
        .children(
          templates.map((tpl) => {
            const active = tpl.id === selectedTpl?.id;
            return v_flex()
              .id(`tpl-${tpl.id}`)
              .px(10)
              .py(8)
              .gap(3)
              .rounded(8)
              .bg(active ? t.selected : t.raised)
              .border_1()
              .border_color(active ? t.accent : t.border)
              .cursor_pointer()
              .hover((s) => (!active ? s.bg(t.hover) : s))
              .on_click((_e, cx) => {
                view.setupTemplateId = tpl.id;
                cx.notify();
              })
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(
                    div()
                      .size(8)
                      .rounded(4)
                      .border_1()
                      .border_color(active ? t.accent : t.dim)
                      .when(active, (el) => el.bg(t.accent)),
                  )
                  .child(div().flex_1().text_size(12.2).font_medium().text_color(t.foreground).child(tpl.name)),
              )
              .when(Boolean(tpl.description), (el) =>
                el.child(div().pl(14).text_size(11).text_color(t.muted).child(tpl.description)),
              );
          }),
        ),
    )
    .child(
      v_flex()
        .gap(5)
        .child(div().text_size(11.5).font_medium().text_color(t.muted).child("代码防冲突隔离"))
        .child(
          segmented(
            t,
            "setup-iso",
            [
              {
                value: "worktree",
                label: "独立 Worktree",
                disabled: !isGit,
                tooltip: isGit ? "每个牛马独立分支目录，物理隔离零冲突" : "当前目录不是 Git 仓库",
              },
              {
                value: "scope",
                label: "同目录按范围分工",
                tooltip: "共享目录，派单划定路径白名单并在审阅时校验越界",
              },
            ],
            isGit ? view.setupIsolation : "scope",
            (v, cx) => {
              view.setupIsolation = v;
              cx.notify();
            },
          ),
        ),
    )
    .child(
      v_flex()
        .gap(5)
        .child(div().text_size(11.5).font_medium().text_color(t.muted).child("牛马终端展示方式"))
        .child(
          segmented(
            t,
            "setup-display",
            [
              {
                value: "background",
                label: "后台 · 按需 Peek",
                tooltip: "推荐：保持 Tab 栏清爽，点卡片随时 Peek 悬浮预览",
              },
              {
                value: "tab",
                label: "同时打开为 Tab",
                tooltip: "为每个牛马同步打开常驻可见 Tab",
              },
            ],
            view.setupWorkerDisplay,
            (v, cx) => {
              view.setupWorkerDisplay = v;
              cx.notify();
            },
          ),
        ),
    )
    .child(
      v_flex()
        .gap(5)
        .child(div().text_size(11.5).font_medium().text_color(t.muted).child("项目目标（可选，将直接交给架构师规划）"))
        .child(
          Textarea.new(view.goalInput)
            .h(76)
            .px(9)
            .py(7)
            .rounded(8)
            .border_1()
            .border_color(view.goalFocused ? t.accent : t.input)
            .bg(t.surface)
            .text_size(12)
            .text_color(t.foreground),
        ),
    )
    .child(
      v_flex()
        .gap(8)
        .child(
          actionPill(
            t,
            "crew-launch-btn",
            view.busy
              ? "正在拉起编制…"
              : `启动编制（1 架构师 + ${workerRoles.length} 牛马）`,
            (_e, cx) => view.launchFromSetup(selectedTpl, leadRole, workerRoles, cx),
            { primary: true, disabled: view.busy || !leadRole || !space },
          ),
        )
        .child(
          h_flex()
            .justify_between()
            .items_center()
            .child(
              div()
                .id("crew-adopt-lead")
                .text_size(11.5)
                .text_color(t.muted)
                .hover((s) => s.text_color(t.foreground))
                .cursor_pointer()
                .on_click((_e, cx) => view.adoptFocusedTerminal(cx))
                .child("将当前聚焦终端绑定为架构师 ↗"),
            )
            .child(
              div()
                .id("crew-open-board-tab-empty")
                .text_size(11.5)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .cursor_pointer()
                .on_click(() => view.openBoardTab())
                .child("新开全宽 Tab"),
            ),
        ),
    );
}

function renderActiveCrew(view, t, crew, events, violationCount, cx) {
  const tabs = [
    { value: "overview", label: "总览" },
    { value: "feed", label: `消息流 (${events.length})` },
    { value: "tasks", label: `任务 (${(crew.tasks ?? []).length})` },
  ];

  const leadLive = reconcileMemberLive(crew.lead);
  const taskById = new Map((crew.tasks ?? []).map((tk) => [tk.id, tk]));

  let content;
  if (view.tab === "feed") {
    const filtered = events
      .slice()
      .reverse()
      .filter((e) => view.feedFilter === "all" || e.type === view.feedFilter);
    content = v_flex()
      .flex_1()
      .min_h(0)
      .gap(6)
      .px(10)
      .pt(4)
      .child(
        h_flex()
          .gap(4)
          .flex_wrap()
          .children(
            [
              ["all", "全部"],
              ["dispatch", "派单"],
              ["report", "汇报"],
              ["review", "审阅"],
              ["violation", `告警${violationCount ? `(${violationCount})` : ""}`],
            ].map(([k, lbl]) => {
              const on = view.feedFilter === k;
              return div()
                .id(`feed-filter-${k}`)
                .px(7)
                .py(3)
                .rounded(5)
                .text_size(11)
                .bg(on ? t.selected : t.raised)
                .text_color(on ? t.foreground : t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  view.feedFilter = k;
                  cx.notify();
                })
                .child(lbl);
            }),
          ),
      )
      .child(
        v_flex()
          .id("crew-feed-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .pb(12)
          .gap(6)
          .when(filtered.length === 0, (el) =>
            el.child(div().p(12).text_size(11.5).text_color(t.dim).child("暂无沟通事件。架构师派单或牛马汇报后会实时显示在这里。")),
          )
          .children(
            filtered.map((ev) =>
              renderEventRow(t, ev, crew, {
                onReviewWorker: (wid) => view.openReviewDialog(crew.id, wid),
              }),
            ),
          ),
      );
  } else if (view.tab === "tasks") {
    const tasks = (crew.tasks ?? []).slice().reverse();
    content = v_flex()
      .id("crew-tasks-scroll")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .px(10)
      .pt(4)
      .pb(12)
      .gap(6)
      .when(tasks.length === 0, (el) =>
        el.child(div().p(12).text_size(11.5).text_color(t.dim).child("暂无任务记录。让架构师拆解派单，或点击牛马卡片上的「派单」。")),
      )
      .children(
        tasks.map((tk) => {
          const w = (crew.workers ?? []).find((x) => x.memberId === tk.workerId);
          const color =
            tk.status === "in_review"
              ? t.done
              : tk.status === "approved"
                ? t.ansi2
                : tk.status === "rework"
                  ? t.ansi3
                  : tk.status === "blocked"
                    ? t.blocked
                    : t.working;
          const label =
            tk.status === "in_review"
              ? "待审阅"
              : tk.status === "approved"
                ? "已通过"
                : tk.status === "rework"
                  ? "返工"
                  : tk.status === "blocked"
                    ? "阻塞"
                    : "进行中";
          return v_flex()
            .id(`task-row-${tk.id}`)
            .px(10)
            .py(8)
            .gap(4)
            .rounded(8)
            .bg(t.raised)
            .border_1()
            .border_color(tk.status === "in_review" ? t.done : t.border)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click(() => {
              if (w) view.openReviewDialog(crew.id, w.memberId);
            })
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(12.2).font_medium().child(tk.title))
                .child(div().text_size(10.5).font_medium().text_color(color).child(label)),
            )
            .child(
              div()
                .text_size(11)
                .text_color(t.muted)
                .child(`负责：${w ? w.name : tk.workerId}${tk.allowedPaths?.length ? ` · 范围：${tk.allowedPaths.join(", ")}` : ""}`),
            )
            .when(Boolean(tk.reviewNotes), (el) =>
              el.child(div().text_size(11).text_color(t.dim).child(`审阅：${tk.reviewNotes}`)),
            );
        }),
      );
  } else {
    content = v_flex()
      .id("crew-overview-scroll")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .px(10)
      .pt(4)
      .pb(12)
      .gap(8)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(10.8).font_semibold().text_color(t.dim).child("负责人 · LEAD"))
          .child(
            div()
              .text_size(10.5)
              .text_color(t.dim)
              .child(crew.isolation === "worktree" ? "Worktree 隔离" : "同目录范围"),
          ),
      )
      .child(
        renderMemberCard(t, {
          member: crew.lead,
          role: "lead",
          live: leadLive,
          task: crew.goal ? { title: crew.goal } : null,
          actions: [
            actionPill(t, "lead-peek", "Peek", () => run("terminal.peek", { terminal: crew.lead.terminal }), { small: true, disabled: !leadLive.alive }),
            actionPill(t, "lead-focus", "跳转", () => run("agent.focus", { terminal: crew.lead.terminal }), { small: true, disabled: !leadLive.alive }),
            actionPill(
              t,
              "lead-cmd",
              "发指令",
              () =>
                openOverlay({
                  mod: MOD_ID,
                  kind: "dialog",
                  width: 480,
                  height: 250,
                  props: { dialog: "send-lead", crewId: crew.id },
                }),
              { small: true, accent: true, disabled: !leadLive.alive },
            ),
          ],
        }),
      )
      .child(
        h_flex()
          .py(2)
          .px(4)
          .gap(6)
          .items_center()
          .child(div().h(1).flex_1().bg(t.border))
          .child(div().text_size(10.5).text_color(t.dim).child("↓ 仅 Lead 派单审阅 · 牛马间隔离"))
          .child(div().h(1).flex_1().bg(t.border)),
      )
      .child(
        h_flex()
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(10.8)
              .font_semibold()
              .text_color(t.dim)
              .child(`编码牛马 · WORKERS (${(crew.workers ?? []).length})`),
          )
          .child(
            actionPill(
              t,
              "crew-add-worker",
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
      .when((crew.workers ?? []).length === 0, (el) =>
        el.child(
          div()
            .p(10)
            .rounded(8)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .text_size(11.5)
            .text_color(t.dim)
            .child("暂无编码牛马，点击右上角「+ 加牛马」即可挂载高配额执行模型。"),
        ),
      )
      .children(
        (crew.workers ?? []).map((w) => {
          const wLive = reconcileMemberLive(w);
          const task = w.taskId ? taskById.get(w.taskId) : null;
          const actions = [
            actionPill(t, `w-peek-${w.memberId}`, "Peek", () => run("terminal.peek", { terminal: w.terminal }), {
              small: true,
              disabled: !wLive.alive,
            }),
            wLive.hasPane
              ? actionPill(t, `w-park-${w.memberId}`, "退回后台", () => run("terminal.park", { terminal: w.terminal }), {
                  small: true,
                  disabled: !wLive.alive,
                })
              : actionPill(t, `w-keep-${w.memberId}`, "转可见Tab", () => run("terminal.keep", { terminal: w.terminal, place: "tab" }), {
                  small: true,
                  disabled: !wLive.alive,
                }),
            actionPill(
              t,
              `w-disp-${w.memberId}`,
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
            actionPill(t, `w-diff-${w.memberId}`, "Diff/审阅", () => view.openReviewDialog(crew.id, w.memberId), {
              small: true,
              accent: task?.status === "in_review",
            }),
          ];
          if (task?.status === "in_review" || wLive.status === "done") {
            actions.push(
              actionPill(t, `w-asklead-${w.memberId}`, "交 Lead 审", (_e, cx) => view.triggerLeadReview(crew, w.memberId, cx), {
                small: true,
                primary: true,
              }),
            );
          }
          if (wLive.status === "working") {
            actions.push(
              actionPill(t, `w-int-${w.memberId}`, "中断", (_e, cx) => view.interruptTerminal(w.terminal, cx), {
                small: true,
              }),
            );
          }
          actions.push(
            actionPill(t, `w-rm-${w.memberId}`, "移除", (_e, cx) => view.removeWorker(crew.id, w.memberId, cx), {
              small: true,
              danger: true,
            }),
          );
          return renderMemberCard(t, {
            member: w,
            role: "worker",
            live: wLive,
            task,
            actions,
          });
        }),
      );
  }

  return v_flex()
    .flex_1()
    .min_h(0)
    .gap(6)
    .child(
      div()
        .px(10)
        .pt(4)
        .child(segmented(t, "crew-subtab", tabs, view.tab, (v, cx) => { view.tab = v; cx.notify(); })),
    )
    .child(content)
    .child(
      v_flex()
        .flex_none()
        .px(10)
        .py(8)
        .gap(6)
        .border_t(1)
        .border_color(t.border)
        .bg(t.background)
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(
              Input.new(view.quickLeadInput)
                .flex_1()
                .h(28)
                .px(8)
                .rounded(7)
                .border_1()
                .border_color(view.quickLeadFocused ? t.accent : t.input)
                .bg(t.surface)
                .text_size(12)
                .text_color(t.foreground),
            )
            .child(
              actionPill(
                t,
                "crew-quick-send",
                "发送",
                (_e, cx) => view.submitQuickLead(crew, cx),
                { primary: true, small: false, disabled: !leadLive.alive || !view.quickLeadText.trim() },
              ),
            ),
        )
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(
              actionPill(t, "crew-pause-all", "全部中断", (_e, cx) => view.pauseAll(crew, cx), {
                small: true,
              }),
            )
            .child(
              actionPill(t, "crew-open-tab", "全宽 Tab", () => view.openBoardTab(), {
                small: true,
              }),
            )
            .child(div().flex_1())
            .child(
              actionPill(
                t,
                "crew-disband",
                "解散编制",
                () =>
                  openOverlay({
                    mod: MOD_ID,
                    kind: "dialog",
                    width: 420,
                    height: 230,
                    props: { dialog: "disband", crewId: crew.id },
                  }),
                { small: true, danger: true },
              ),
            ),
        ),
    );
}
