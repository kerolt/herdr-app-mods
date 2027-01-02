// 工作区笔记 Mod 公共 UI 组件与图标常量。
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { notify } from "herdr";

export const MOD_ID = "notes";

export const ICONS = {
  note: "mods/notes/icons/note.svg",
  trash: "mods/notes/icons/trash.svg",
  plus: "mods/notes/icons/plus.svg",
  back: "mods/notes/icons/back.svg",
  edit: "mods/notes/icons/edit.svg",
  eye: "mods/notes/icons/eye.svg",
  popout: "mods/notes/icons/popout.svg",
  close: "mods/notes/icons/close.svg",
  search: "mods/notes/icons/search.svg",
  copy: "mods/notes/icons/copy.svg",
  ask: "mods/notes/icons/ask.svg"
};

export function stopClick(_e, cx) {
  cx.stop_propagation();
}

export function openExternalUrl(url, cx) {
  try {
    cx.open_url(url);
  } catch {
    notify({ title: "无法打开该链接", level: "info" });
  }
}

export function markdownSyntaxColors(t) {
  return {
    keyword: t.ansi5,
    string: t.ansi2,
    comment: t.dim,
    function: t.ansi4,
    type: t.ansi3,
    number: t.ansi1,
    constant: t.ansi6,
    heading: t.ansi5,
    list: t.ansi5,
    code: t.ansi2,
    quote: t.dim,
    link: t.ansi4,
    strong: t.ansi3,
    emphasis: t.ansi6
  };
}

export function iconBtn(t, id, iconPath, label, onClick, opts = {}) {
  const { size = 24, iconSize = 13, active = false, danger = false } = opts;
  return div()
    .id(id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .when(active, el => el.bg(t.selected).text_color(t.foreground))
    .when(!active, el => el.text_color(t.muted))
    .hover(s => (danger ? s.bg(t.hover).text_color(t.ansi1) : s.bg(t.hover).text_color(t.foreground)))
    .cursor_pointer()
    .accessibility_label(label)
    .tooltip(label)
    .on_mouse_down("left", stopClick)
    .on_click(onClick)
    .child(svg(iconPath).size(iconSize));
}

export function actionBtn(t, id, label, onClick, opts = {}) {
  const { primary = false, danger = false, small = false, icon = null } = opts;
  const bg = primary ? t.solid : danger ? t.ansi1 : t.raised;
  const fg = primary ? t.solid_foreground : danger ? t.background : t.foreground;
  const border = primary ? t.solid : danger ? t.ansi1 : t.border;
  return h_flex()
    .id(id)
    .h(small ? 24 : 28)
    .px(small ? 8 : 11)
    .gap(5)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(small ? 6 : 7)
    .bg(bg)
    .border_1()
    .border_color(border)
    .text_size(small ? 11.5 : 12)
    .font_medium()
    .text_color(fg)
    .cursor_pointer()
    .hover(s => (primary || danger ? s.opacity(0.88) : s.bg(t.hover)))
    .on_mouse_down("left", stopClick)
    .on_click(onClick)
    .when(Boolean(icon), el => el.child(svg(icon).size(12)))
    .child(label);
}

export function modeSwitch(t, idPrefix, options, value, onSelect) {
  return h_flex()
    .p(2)
    .gap(2)
    .flex_none()
    .rounded(7)
    .bg(t.surface)
    .border_1()
    .border_color(t.border)
    .children(
      options.map(opt => {
        const active = opt.value === value;
        return h_flex()
          .id(`${idPrefix}-${opt.value}`)
          .h(22)
          .px(8)
          .gap(4)
          .items_center()
          .justify_center()
          .rounded(5)
          .text_size(11.5)
          .when(active, el => el.bg(t.selected).text_color(t.foreground).font_medium())
          .when(!active, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
          .cursor_pointer()
          .on_mouse_down("left", stopClick)
          .on_click((_e, cx) => onSelect(opt.value, cx))
          .when(Boolean(opt.icon), el => el.child(svg(opt.icon).size(12)))
          .child(opt.label);
      })
    );
}
