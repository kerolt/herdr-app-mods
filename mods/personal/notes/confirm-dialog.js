// 删除笔记二次确认对话框：Enter 确认删除，Esc 取消。
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, notify, openOverlay, props, theme } from "herdr";
import { deleteWorkspaceNote } from "./store.js";
import { ICONS, MOD_ID, stopClick } from "./ui.js";

export function openDeleteConfirm({ space, noteId, title }) {
  openOverlay({
    mod: MOD_ID,
    kind: "dialog",
    width: 400,
    height: 184,
    props: {
      confirmDelete: {
        space: space
          ? { id: space.id, name: space.name ?? "", machine: space.machine ?? null, folder: space.folder ?? "" }
          : null,
        noteId,
        title: title || "无标题笔记",
      },
    },
  });
}

export class DeleteConfirmController {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.busy = false;
  }

  confirm(cx) {
    if (this.busy) return;
    const p = props() ?? {};
    const req = p.confirmDelete;
    if (!req?.space?.id || !req?.noteId) {
      closeOverlay(p.overlay);
      return;
    }
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await deleteWorkspaceNote(req.space, req.noteId);
        closeOverlay(p.overlay);
      } catch (err) {
        this.busy = false;
        notify({ title: "删除笔记失败", body: String(err?.message ?? err), level: "error" });
        cx.notify();
      }
    });
  }

  cancel() {
    const p = props() ?? {};
    closeOverlay(p.overlay);
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const req = p.confirmDelete ?? {};
    const title = req.title || "无标题笔记";

    const btn = (id, label, bg, fg, border, onClick) =>
      h_flex()
        .id(id)
        .h(32)
        .px(14)
        .items_center()
        .justify_center()
        .rounded(8)
        .border_1()
        .border_color(border)
        .bg(bg)
        .text_color(fg)
        .font_medium()
        .when(this.busy, (el) => el.opacity(0.5))
        .when(!this.busy, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.opacity(0.88))
            .on_mouse_down("left", stopClick)
            .on_click(onClick),
        )
        .child(label);

    return v_flex()
      .id("notes-delete-confirm")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") {
          if (!e.is_held) this.confirm(cx);
        } else if (e.key === "escape") {
          this.cancel();
        } else {
          return;
        }
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(svg(ICONS.trash).size(15).flex_none().text_color(t.ansi1))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(15)
              .font_semibold()
              .text_color(t.foreground)
              .child("确认删除笔记？"),
          )
          .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .text_size(12.5)
          .text_color(t.muted)
          .child(`将永久删除「${title}」，此操作不可撤销。`),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12)
          .child(btn("notes-del-cancel", "取消", t.raised, t.foreground, t.input, () => this.cancel()))
          .child(
            btn(
              "notes-del-yes",
              this.busy ? "删除中…" : "确认删除",
              t.ansi1,
              t.background,
              t.ansi1,
              (_e, cx) => this.confirm(cx),
            ),
          ),
      );
  }
}
