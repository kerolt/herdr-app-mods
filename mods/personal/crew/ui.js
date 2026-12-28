// 编排面板公共 GPUI 组件库：按钮、分段开关、状态徽章、角色卡片与结构化沟通事件条目（全量遵循 theme() 主题色）。
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { harnessMeta } from "./harnesses.js";

export const MOD_ID = "crew";
export const ICONS = {
  crew: "mods/crew/icons/crew.svg",
  popout: "mods/crew/icons/popout.svg",
  sliders: "mods/crew/icons/sliders.svg",
  eye: "mods/crew/icons/eye.svg",
  plus: "mods/crew/icons/plus.svg",
  close: "mods/crew/icons/close.svg",
  spinner: "mods/workspace-chrome/spinner.svg",
};

export function stopClick(_e, cx) {
  cx.stop_propagation();
}

export function fmtTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function shortModel(model) {
  const s = String(model ?? "").trim();
  if (!s) return "未设模型";
  return s.length > 26 ? `${s.slice(0, 25)}…` : s;
}

export function harnessIcon(harnessId, size = 14, color = null) {
  const meta = harnessMeta(harnessId);
  if (!meta?.icon) return div().size(size).flex_none();
  return meta.tint
    ? svg(meta.icon).size(size).flex_none().when(Boolean(color), (el) => el.text_color(color))
    : image(meta.icon).w(size).h(size).flex_none();
}

export function iconBtn(t, id, iconPath, label, onClick, size = 24) {
  return div()
    .id(id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .cursor_pointer()
    .accessibility_label(label)
    .tooltip(label)
    .on_mouse_down("left", stopClick)
    .on_click(onClick)
    .child(svg(iconPath).size(13));
}

export function actionPill(t, id, label, onClick, opts = {}) {
  const { primary = false, danger = false, accent = false, disabled = false, small = false } = opts;
  const bg = primary ? t.solid : accent ? t.selected : t.raised;
  const fg = primary
    ? t.solid_foreground
    : danger
      ? t.ansi1
      : accent
        ? t.accent
        : t.foreground;
  return h_flex()
    .id(id)
    .h(small ? 22 : 28)
    .px(small ? 7 : 11)
    .gap(4)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(small ? 5 : 7)
    .bg(bg)
    .border_1()
    .border_color(primary ? t.solid : danger ? t.ansi1 : t.border)
    .text_size(small ? 11 : 12)
    .font_medium()
    .text_color(fg)
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover)))
        .on_mouse_down("left", stopClick)
        .on_click(onClick),
    )
    .child(label);
}

export function segmented(t, idPrefix, options, value, onSelect) {
  return h_flex()
    .p(2)
    .gap(2)
    .rounded(7)
    .bg(t.surface)
    .border_1()
    .border_color(t.border)
    .children(
      options.map((opt) => {
        const active = opt.value === value;
        const disabled = Boolean(opt.disabled);
        return h_flex()
          .id(`${idPrefix}-${opt.value}`)
          .flex_1()
          .h(24)
          .px(8)
          .items_center()
          .justify_center()
          .rounded(5)
          .text_size(11.5)
          .when(active, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
          .when(!active, (el) => el.text_color(t.muted))
          .when(disabled, (el) => el.opacity(0.4))
          .when(!disabled, (el) =>
            el
              .cursor_pointer()
              .hover((s) => (!active ? s.bg(t.hover).text_color(t.foreground) : s))
              .on_mouse_down("left", stopClick)
              .on_click((_e, cx) => onSelect(opt.value, cx)),
          )
          .when(Boolean(opt.tooltip), (el) => el.tooltip(opt.tooltip))
          .child(opt.label);
      }),
    );
}

export function tierBadge(t, tier) {
  const isPremium = tier === "premium";
  return div()
    .h(17)
    .px(5)
    .flex()
    .items_center()
    .rounded(4)
    .bg(t.selected)
    .text_size(10)
    .font_medium()
    .text_color(isPremium ? t.accent : t.ansi2)
    .child(isPremium ? "省额度" : "高配额");
}

export function statusInfo(t, liveStatus, taskStatus) {
  if (liveStatus === "offline") return { label: "离线", color: t.dim, spin: false };
  if (liveStatus === "blocked" || taskStatus === "blocked") return { label: "需确认", color: t.blocked, spin: false };
  if (taskStatus === "in_review") return { label: "待审阅", color: t.done, spin: false };
  if (liveStatus === "working") return { label: "工作中", color: t.working, spin: true };
  if (taskStatus === "rework") return { label: "返工中", color: t.ansi3, spin: false };
  if (taskStatus === "approved") return { label: "已通过", color: t.ansi2, spin: false };
  if (liveStatus === "done") return { label: "已完成", color: t.done, spin: false };
  return { label: "待命", color: t.muted, spin: false };
}

export function statusBadge(t, liveStatus, taskStatus) {
  const info = statusInfo(t, liveStatus, taskStatus);
  return h_flex()
    .gap(5)
    .items_center()
    .flex_none()
    .child(
      info.spin
        ? svg(ICONS.spinner).size(11).text_color(info.color).spin(900)
        : div().size(6).rounded(3).bg(info.color),
    )
    .child(div().text_size(11).font_medium().text_color(info.color).child(info.label));
}

export function memberNameOf(crew, memberId) {
  if (!memberId) return "系统";
  if (memberId === "user") return "你";
  if (memberId === "crew") return "编制";
  if (memberId === "workers") return "全体牛马";
  if (memberId === "system") return "安全门禁";
  if (crew?.lead?.memberId === memberId) return crew.lead.name || "架构师";
  const w = (crew?.workers ?? []).find((x) => x.memberId === memberId);
  return w ? w.name : memberId;
}

export function eventTypeMeta(t, ev) {
  switch (ev.type) {
    case "dispatch":
      return { tag: "派单", color: t.accent };
    case "report":
      if (ev.status === "blocked") return { tag: "阻塞求助", color: t.blocked };
      if (ev.status === "done") return { tag: "完工汇报", color: t.done };
      return { tag: "进度", color: t.working };
    case "review":
      return ev.verdict === "approve"
        ? { tag: "审阅通过", color: t.ansi2 }
        : { tag: "打回返工", color: t.ansi3 };
    case "violation":
      return { tag: "已拦截越权", color: t.ansi1 };
    case "user_note":
      return { tag: "你的指令", color: t.foreground };
    default:
      return { tag: "动态", color: t.muted };
  }
}

export function renderEventRow(t, ev, crew, { onReviewWorker } = {}) {
  const meta = eventTypeMeta(t, ev);
  const fromName = memberNameOf(crew, ev.from);
  const toName = memberNameOf(crew, ev.to);
  const files = Array.isArray(ev.files) ? ev.files : [];
  const oos = Array.isArray(ev.outOfScope) ? ev.outOfScope : [];
  const canReview =
    (ev.type === "report" || ev.type === "dispatch") &&
    onReviewWorker &&
    (crew?.workers ?? []).some((w) => w.memberId === (ev.type === "report" ? ev.from : ev.to));
  const reviewTarget = ev.type === "report" ? ev.from : ev.to;

  return v_flex()
    .id(`ev-${ev.id}`)
    .px(10)
    .py(8)
    .gap(4)
    .rounded(8)
    .bg(ev.type === "violation" ? t.surface : t.raised)
    .border_1()
    .border_color(ev.type === "violation" ? t.ansi1 : t.border)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          div()
            .h(17)
            .px(5)
            .flex()
            .items_center()
            .rounded(4)
            .bg(t.selected)
            .text_size(10)
            .font_medium()
            .text_color(meta.color)
            .child(meta.tag),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(11.5)
            .text_color(t.muted)
            .child(`${fromName} → ${toName}`),
        )
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(fmtTime(ev.at))),
    )
    .when(Boolean(ev.title), (el) =>
      el.child(div().text_size(12).font_medium().text_color(t.foreground).child(ev.title)),
    )
    .when(Boolean(ev.summary), (el) =>
      el.child(div().text_size(11.5).text_color(t.muted).child(ev.summary)),
    )
    .when(files.length > 0, (el) =>
      el.child(
        div()
          .text_size(10.5)
          .text_color(t.dim)
          .truncate()
          .child(`改动 ${files.length} 个文件：${files.slice(0, 4).join(", ")}${files.length > 4 ? " …" : ""}`),
      ),
    )
    .when(oos.length > 0, (el) =>
      el.child(
        div()
          .text_size(10.5)
          .text_color(t.ansi1)
          .child(`⚠ 越界文件 (${oos.length})：${oos.slice(0, 3).join(", ")}`),
      ),
    )
    .when(canReview, (el) =>
      el.child(
        h_flex()
          .pt(2)
          .gap(6)
          .child(
            actionPill(t, `ev-rev-${ev.id}`, "查看 Diff / 审阅", () => onReviewWorker(reviewTarget), {
              small: true,
              accent: true,
            }),
          ),
      ),
    );
}

export function renderMemberCard(t, {
  member,
  role,
  live,
  task,
  selected = false,
  onSelect = null,
  actions = [],
}) {
  const isLead = role === "lead";
  const subtitle = `${member.harness} · ${shortModel(member.model)}`;
  const isoLine = !isLead
    ? member.isolation === "worktree"
      ? `⎇ ${member.branch || "worktree"}`
      : member.allowedPaths?.length
        ? `范围：${member.allowedPaths.join(", ")}`
        : "同目录（待派单划定范围）"
    : null;

  return v_flex()
    .id(`member-card-${member.memberId}`)
    .px(10)
    .py(9)
    .gap(6)
    .rounded(9)
    .bg(selected ? t.selected : t.raised)
    .border_1()
    .border_color(
      selected
        ? t.accent
        : live.status === "blocked"
          ? t.blocked
          : task?.status === "in_review"
            ? t.done
            : t.border,
    )
    .when(Boolean(onSelect), (el) =>
      el.cursor_pointer().hover((s) => (!selected ? s.bg(t.hover) : s)).on_click(onSelect),
    )
    .child(
      h_flex()
        .gap(7)
        .items_center()
        .child(harnessIcon(member.harness, 15, t.foreground))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12.8)
            .font_semibold()
            .text_color(t.foreground)
            .child(member.name),
        )
        .child(tierBadge(t, member.tier))
        .child(statusBadge(t, live.status, task?.status)),
    )
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(subtitle))
        .when(!isLead, (el) =>
          el.child(
            div()
              .flex_none()
              .text_size(10)
              .text_color(t.dim)
              .child(live.hasPane ? "可见 Pane" : "后台 Peek"),
          ),
        ),
    )
    .when(Boolean(isoLine), (el) =>
      el.child(div().text_size(11).text_color(t.dim).truncate().child(isoLine)),
    )
    .when(Boolean(task?.title), (el) =>
      el.child(
        h_flex()
          .px(7)
          .py(4)
          .rounded(6)
          .bg(t.surface)
          .gap(6)
          .items_center()
          .child(div().text_size(10.5).text_color(t.dim).child("任务"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(task.title)),
      ),
    )
    .when(actions.length > 0, (el) =>
      el.child(h_flex().pt(2).gap(5).flex_wrap().children(actions)),
    );
}
