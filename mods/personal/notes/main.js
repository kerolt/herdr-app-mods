// Herdr App 工作区笔记 Mod（notes）主入口。
// - 侧边栏以卡片列表展示当前工作区（space）的 Markdown 笔记；
// - 点击卡片可在侧边栏内预览与编辑 Markdown，亦支持弹出独立窗口分栏预览编辑；
// - 每张笔记卡片与详情页提供复制路径、将路径填入工作区终端输入框的按钮；
// - 每张卡片右侧提供垃圾桶删除按钮，点击后弹出二次确认框才执行删除；
// - 笔记以 Markdown 文件保存在工作区所属机器的配置目录 data/notes/workspaces/ 下，与本机或远程工作区一一对应。
import { View, div, svg } from "gpui-kit";
import { Editor, EditorState, Input, InputState, TextView, h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  closeOverlay,
  focused,
  layout,
  nextCommand,
  notify,
  openOverlay,
  panes,
  props,
  run,
  setShared,
  settings,
  shared,
  spaces,
  theme
} from "herdr";
import { deriveNoteExcerpt, deriveNoteTitle, filterNotes, formatRelativeTime, pickSpaceTerminal } from "./helpers.js";
import { createWorkspaceNote, loadWorkspaceNotes, updateWorkspaceNote, workspaceNotePath } from "./store.js";
import { DeleteConfirmController, openDeleteConfirm } from "./confirm-dialog.js";
import {
  ICONS,
  MOD_ID,
  actionBtn,
  iconBtn,
  markdownSyntaxColors,
  modeSwitch,
  openExternalUrl,
  stopClick
} from "./ui.js";

const AUTOSAVE_MS = 350;

function findNode(node, id) {
  if (!node || !id) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const match = findNode(child, id);
    if (match) return match;
  }
  return null;
}

function spaceSnapshot(space) {
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map(t => t.id));
  const live = panes().find(p => tabIds.has(p.tab) && p.cwd);
  return {
    id: space.id,
    name: space.name ?? "",
    machine: space.machine ?? null,
    folder: live?.cwd || space.folder || ""
  };
}

function editorFontSize() {
  const base = Number(settings()?.font_size);
  if (!Number.isFinite(base)) return 13;
  return Math.max(12, Math.min(15, base - 1));
}

export default class NotesView extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.keysOnly = p.keys === true;
    this.bare = p.bare === true;
    this.panelId = p.panel ?? null;
    this.popout = p.popout === true;

    // 1. 0px 后台热键与面板注册监听器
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
            if (cmd === "toggle") {
              this.toggleDrawer(p.show);
            } else if (cmd === "new") {
              this.openDrawer(p.show);
              setShared("notes.action", { type: "new", at: Date.now() });
            }
          }
        });
      }
      return;
    }

    // 2. 删除二次确认对话框路由
    if (p.confirmDelete) {
      this.confirmDialog = new DeleteConfirmController(cx);
      return;
    }

    // 3. 主侧边栏 / 独立弹出窗口状态
    this.focusHandle = cx.focus_handle();
    this.notes = [];
    this.loading = false;
    this.error = "";
    this.spaceId = null;
    this.spaceMeta = null;
    this.lastRevAt = 0;
    this.lastActionAt = 0;

    // 卡片搜索状态
    this.searchOpen = false;
    this.searchQuery = "";
    this.searchFocused = false;
    this.searchInput = InputState.new({ placeholder: "搜索当前工作区笔记…" });
    this.searchInput.on("change", (_e, cx) => {
      this.searchQuery = this.searchInput.value();
      cx.notify();
    });
    this.searchInput.on("focus", (_e, cx) => {
      this.searchFocused = true;
      cx.notify();
    });
    this.searchInput.on("blur", (_e, cx) => {
      this.searchFocused = false;
      cx.notify();
    });

    // 当前打开的笔记详情/编辑状态
    this.openNoteId = this.popout ? (p.noteId ?? null) : null;
    this.detailMode = this.popout ? (p.mode ?? "split") : "preview"; // "preview" | "edit" | "split"
    this.draftTitle = "";
    this.draftContent = "";
    this.dirty = false;
    this.saving = false;
    this.saveTimer = null;
    this.titleInput = null;
    this.titleFocused = false;
    this.editorState = null;
    this.editorFocused = false;
    this.mdRenderRev = 1;
    this.editorThemeKey = null;

    if (!checking()) {
      cx.spawn(async () => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "focus") {
            if (this.openNoteId && (this.detailMode === "edit" || this.detailMode === "split") && this.editorState) {
              this.editorState.focus();
            } else {
              this.focusHandle.focus();
            }
          }
        }
      });

      const targetSpace = this.resolveTargetSpace();
      if (targetSpace) {
        this.spaceId = targetSpace.id;
        this.spaceMeta = spaceSnapshot(targetSpace);
        this.loadNotesFor(this.spaceMeta, cx, { preserveOpen: this.popout });
      }
    }
  }

  async close() {
    this.cancelSaveTimer();
    const pendingSpace = this.spaceMeta;
    const pendingNoteId = this.openNoteId;
    const shouldFlush = this.dirty && pendingSpace?.id && pendingNoteId;
    const title = this.draftTitle;
    const content = this.draftContent;

    this.releaseNoteEditors();
    this.searchInput?.release?.();
    this.searchInput = null;

    if (shouldFlush && !checking()) {
      try {
        await updateWorkspaceNote(pendingSpace, pendingNoteId, { title, content });
      } catch {}
    }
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

  openDrawer(show) {
    if (!show?.panel || !show?.stack || !show?.child) return;
    run("layout.select", { stack: show.stack, child: show.child });
    run("layout.show", { id: show.panel });
  }

  resolveTargetSpace() {
    const all = spaces();
    if (this.popout) {
      const targetId = props()?.spaceId;
      if (targetId) {
        return (
          all.find(s => s.id === targetId) ?? {
            id: targetId,
            name: props()?.spaceName ?? "",
            machine: props()?.machine ?? null,
            folder: props()?.folder ?? "",
            tabs: []
          }
        );
      }
    }
    return all.find(s => s.active) ?? null;
  }

  cancelSaveTimer() {
    if (this.saveTimer) {
      this.saveTimer.cancel?.();
      this.saveTimer = null;
    }
  }

  releaseNoteEditors() {
    this.titleInput?.release?.();
    this.titleInput = null;
    this.titleFocused = false;
    this.editorState?.release?.();
    this.editorState = null;
    this.editorFocused = false;
  }

  createNoteEditors(title, content) {
    this.releaseNoteEditors();
    const t = theme();
    this.editorThemeKey = `${t.background}|${t.ansi5}|${t.ansi2}|${t.foreground}`;

    this.titleInput = InputState.new({
      placeholder: "笔记标题（留空将自动取 Markdown 首行）",
      value: title ?? ""
    });
    this.titleInput.on("change", (_e, cx) => {
      this.draftTitle = this.titleInput.value();
      this.dirty = true;
      this.scheduleSave(cx);
      cx.notify();
    });
    this.titleInput.on("focus", (_e, cx) => {
      this.titleFocused = true;
      cx.notify();
    });
    this.titleInput.on("blur", (_e, cx) => {
      this.titleFocused = false;
      this.flushSave(cx);
      cx.notify();
    });
    this.titleInput.on("submit", (_e, cx) => {
      this.editorState?.focus?.();
      cx.notify();
    });

    this.editorState = EditorState.new({
      language: "markdown",
      value: content ?? "",
      soft_wrap: true,
      line_numbers: false,
      folding: false,
      font_family: settings()?.font_family,
      font_size: editorFontSize(),
      tab_size: 2,
      syntax: markdownSyntaxColors(t)
    });
    this.editorState.on("change", (_e, cx) => {
      this.draftContent = this.editorState.value();
      this.dirty = true;
      this.mdRenderRev++;
      this.scheduleSave(cx);
      cx.notify();
    });
    this.editorState.on("focus", (_e, cx) => {
      this.editorFocused = true;
      cx.notify();
    });
    this.editorState.on("blur", (_e, cx) => {
      this.editorFocused = false;
      this.flushSave(cx);
      cx.notify();
    });
  }

  scheduleSave(cx) {
    this.cancelSaveTimer();
    this.saveTimer = cx.timer.after(AUTOSAVE_MS, cx => {
      this.saveTimer = null;
      this.flushSave(cx);
    });
  }

  flushSave(cx) {
    this.cancelSaveTimer();
    if (!this.dirty || !this.openNoteId || !this.spaceMeta?.id || checking()) return;
    const space = { ...this.spaceMeta };
    const noteId = this.openNoteId;
    const title = this.draftTitle;
    const content = this.draftContent;

    this.saving = true;
    this.dirty = false;
    // 立即乐观更新内存中的卡片列表，返回列表时零延迟反映最新标题与摘要
    const localIdx = this.notes.findIndex(n => n.id === noteId);
    if (localIdx >= 0) {
      const prev = this.notes[localIdx];
      if (prev.title !== title || prev.content !== content) {
        const copy = [...this.notes];
        copy[localIdx] = { ...prev, title, content, updatedAt: Date.now() };
        copy.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        this.notes = copy;
      }
    }
    cx?.notify?.();

    if (cx?.spawn) {
      cx.spawn(async cbCx => {
        await this.writeDraft(space, noteId, title, content, cbCx);
      });
    } else {
      this.writeDraft(space, noteId, title, content, null);
    }
  }

  async writeDraft(space, noteId, title, content, cbCx) {
    try {
      const updated = await updateWorkspaceNote(space, noteId, { title, content });
      if (updated && this.spaceId === space.id) {
        const idx = this.notes.findIndex(n => n.id === noteId);
        if (idx >= 0) {
          const copy = [...this.notes];
          copy[idx] = updated;
          copy.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          this.notes = copy;
        }
      }
      return updated;
    } catch (err) {
      this.error = `保存失败：${err?.message ?? err}`;
      this.dirty = true;
      return null;
    } finally {
      this.saving = false;
      cbCx?.notify?.();
    }
  }

  copyNotePath(note, cx) {
    const space = this.spaceMeta;
    if (!space?.id || !note?.id) return;
    cx.spawn(async spawnCx => {
      try {
        const path = await workspaceNotePath(space, note.id);
        if (!path) return;
        spawnCx.write_to_clipboard(path);
        notify({ title: "已复制笔记路径", body: path, level: "success" });
      } catch (err) {
        notify({ title: "复制笔记路径失败", body: String(err?.message ?? err), level: "error" });
      }
    });
  }

  insertNotePath(note, cx) {
    const space = this.spaceMeta;
    if (!space?.id || !note?.id) return;
    cx.spawn(async spawnCx => {
      try {
        // 先写完当前草稿，确保 agent 读到的是最新内容
        if (this.dirty && this.openNoteId === note.id) {
          this.cancelSaveTimer();
          this.saving = true;
          this.dirty = false;
          await this.writeDraft({ ...space }, note.id, this.draftTitle, this.draftContent, spawnCx);
          if (this.dirty) return;
        }

        const path = await workspaceNotePath(space, note.id);
        if (!path) return;
        // 路径插入目标终端输入框，不自动提交，方便继续补充内容
        const target = pickSpaceTerminal(
          { focused: focused(), agents: agents(), spaces: spaces(), panes: panes() },
          space.id
        );
        if (!target) {
          notify({ title: "当前工作区没有可用终端", level: "warning" });
          return;
        }
        spawnCx.write_to_clipboard(path);
        run("pane.focus", { terminal: target });
        run("terminal.paste");
      } catch (err) {
        notify({ title: "填入笔记路径失败", body: String(err?.message ?? err), level: "error" });
      }
    });
  }

  loadNotesFor(spaceMeta, cx, opts = {}) {
    const { preserveOpen = false } = opts;
    const targetSpaceId = spaceMeta?.id;
    if (!targetSpaceId || checking()) return;
    this.loading = true;
    this.error = "";
    cx.spawn(async cx => {
      try {
        const list = await loadWorkspaceNotes(spaceMeta);
        if (this.spaceId !== targetSpaceId) return;
        this.notes = list;
        this.loading = false;

        if (this.openNoteId) {
          const current = list.find(n => n.id === this.openNoteId);
          if (!current) {
            this.closeDetail(cx, { skipFlush: true });
            if (this.popout && props()?.overlay) closeOverlay(props().overlay);
          } else if (!this.dirty && !this.editorFocused && !this.titleFocused) {
            // 同步来自其他窗口或弹窗的外部修改
            const changed = current.title !== this.draftTitle || current.content !== this.draftContent;
            if (!this.editorState || !this.titleInput) {
              this.draftTitle = current.title;
              this.draftContent = current.content;
              this.mdRenderRev++;
              this.createNoteEditors(current.title, current.content);
            } else if (changed) {
              this.draftTitle = current.title;
              this.draftContent = current.content;
              this.mdRenderRev++;
              this.titleInput.set_value(current.title);
              this.editorState.set_value(current.content);
            }
          }
        } else if (!preserveOpen) {
          this.releaseNoteEditors();
        }
      } catch (err) {
        if (this.spaceId !== targetSpaceId) return;
        this.loading = false;
        this.error = `读取笔记失败：${err?.message ?? err}`;
      }
      cx.notify();
    });
  }

  openNote(note, mode, cx) {
    if (!note) return;
    if (this.openNoteId && this.openNoteId !== note.id) {
      this.flushSave(cx);
    }
    this.openNoteId = note.id;
    this.detailMode = mode;
    this.draftTitle = note.title ?? "";
    this.draftContent = note.content ?? "";
    this.dirty = false;
    this.mdRenderRev++;
    this.createNoteEditors(this.draftTitle, this.draftContent);
    if (mode === "edit" || mode === "split") {
      this.editorState?.focus?.();
    }
    cx.notify();
  }

  closeDetail(cx, opts = {}) {
    if (!opts.skipFlush) this.flushSave(cx);
    this.cancelSaveTimer();
    this.openNoteId = null;
    this.dirty = false;
    this.saving = false;
    this.draftTitle = "";
    this.draftContent = "";
    this.releaseNoteEditors();
    cx.notify();
  }

  setDetailMode(mode, cx) {
    if (this.detailMode === mode) return;
    if (this.detailMode === "edit" || this.detailMode === "split") {
      this.flushSave(cx);
      this.editorState?.blur?.();
      this.titleInput?.blur?.();
    }
    this.detailMode = mode;
    this.mdRenderRev++;
    if (mode === "edit" || mode === "split") {
      if (!this.editorState) {
        this.createNoteEditors(this.draftTitle, this.draftContent);
      }
      this.editorState?.focus?.();
    }
    cx.notify();
  }

  createAndOpenNote(cx) {
    const space = this.spaceMeta;
    if (!space?.id || checking()) return;
    if (this.openNoteId) this.flushSave(cx);
    cx.spawn(async cx => {
      try {
        const created = await createWorkspaceNote(space, { title: "", content: "" });
        if (!created || this.spaceId !== space.id) return;
        this.notes = [created, ...this.notes.filter(n => n.id !== created.id)];
        this.openNote(created, "edit", cx);
        this.titleInput?.focus?.();
      } catch (err) {
        this.error = `新建笔记失败：${err?.message ?? err}`;
        cx.notify();
      }
    });
  }

  askDeleteNote(note) {
    if (!note || !this.spaceMeta?.id) return;
    openDeleteConfirm({
      space: this.spaceMeta,
      noteId: note.id,
      title: deriveNoteTitle(note)
    });
  }

  popoutCurrentNote(cx) {
    if (!this.openNoteId || !this.spaceMeta?.id) return;
    this.flushSave(cx);
    openOverlay({
      mod: MOD_ID,
      kind: "window",
      key: "notes-popout",
      width: 820,
      height: 580,
      props: {
        popout: true,
        spaceId: this.spaceMeta.id,
        spaceName: this.spaceMeta.name,
        machine: this.spaceMeta.machine,
        folder: this.spaceMeta.folder,
        noteId: this.openNoteId,
        mode: "split"
      }
    });
  }

  syncExternalState(cx) {
    if (checking()) return;

    // 1. 工作区切换同步（侧边栏模式跟随当前激活工作区）
    const target = this.resolveTargetSpace();
    const nextSpaceId = target?.id ?? null;
    if (nextSpaceId !== this.spaceId) {
      if (this.openNoteId) this.flushSave(cx);
      this.cancelSaveTimer();
      this.releaseNoteEditors();
      this.openNoteId = null;
      this.dirty = false;
      this.saving = false;
      this.notes = [];
      this.error = "";
      this.spaceId = nextSpaceId;
      this.spaceMeta = spaceSnapshot(target);
      if (this.spaceMeta) {
        this.loadNotesFor(this.spaceMeta, cx);
      }
    } else if (target && this.spaceMeta) {
      // 仅更新展示名/目录元数据，不触发重读
      this.spaceMeta = spaceSnapshot(target);
    }

    // 2. 跨副本状态变更同步（如二次确认框删除、独立窗口编辑保存）
    const rev = shared("notes.rev");
    const revAt = Number(rev?.at) || 0;
    if (revAt > this.lastRevAt) {
      this.lastRevAt = revAt;
      if (this.spaceMeta && (!rev?.spaceId || rev.spaceId === this.spaceId)) {
        this.loadNotesFor(this.spaceMeta, cx, { preserveOpen: Boolean(this.openNoteId) });
      }
    }

    // 3. 命令面板触发的新建笔记动作（仅侧边栏主实例响应）
    if (!this.popout) {
      const act = shared("notes.action");
      const actAt = Number(act?.at) || 0;
      if (actAt > this.lastActionAt && Date.now() - actAt < 5000) {
        this.lastActionAt = actAt;
        if (act?.type === "new") {
          cx.spawn(async cx => {
            await cx.sleep(0);
            this.createAndOpenNote(cx);
          });
        }
      }
    }
  }

  renderCardList(t, space, cx) {
    const bare = this.bare;
    const filtered = filterNotes(this.notes, this.searchOpen ? this.searchQuery : "");
    const hasNotes = this.notes.length > 0;

    const header = h_flex()
      .h(bare ? 32 : 36)
      .px(bare ? 12 : 10)
      .gap(6)
      .flex_none()
      .items_center()
      .when(!bare, el => el.border_b(1).border_color(t.border))
      .child(svg(ICONS.note).size(14).flex_none().text_color(t.accent))
      .child(div().font_semibold().text_size(13).text_color(t.foreground).child("笔记"))
      .when(Boolean(space?.name), el =>
        el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(`· ${space.name}`))
      )
      .when(!space?.name, el => el.child(div().flex_1()))
      .when(Boolean(space?.machine), el =>
        el.child(
          div()
            .h(18)
            .px(6)
            .flex()
            .items_center()
            .rounded(9)
            .bg(t.selected)
            .text_size(10)
            .font_medium()
            .text_color(t.muted)
            .tooltip(`笔记保存在远端机器 ${space.machine}`)
            .child(space.machine)
        )
      )
      .when(hasNotes || this.searchOpen, el =>
        el.child(
          iconBtn(
            t,
            "notes-toggle-search",
            ICONS.search,
            this.searchOpen ? "收起搜索" : "搜索笔记",
            (_e, cx) => {
              this.searchOpen = !this.searchOpen;
              if (this.searchOpen) {
                this.searchInput.focus();
              } else {
                this.searchQuery = "";
                this.searchInput.set_value("");
                this.searchInput.blur();
              }
              cx.notify();
            },
            { active: this.searchOpen }
          )
        )
      )
      .when(Boolean(space?.id), el =>
        el.child(
          iconBtn(t, "notes-new-btn", ICONS.plus, "新建笔记", (_e, cx) => this.createAndOpenNote(cx), {
            iconSize: 14
          })
        )
      )
      .when(Boolean(this.panelId), el =>
        el.child(
          iconBtn(t, "notes-close-panel", ICONS.close, "关闭面板", () => run("layout.hide", { id: this.panelId }))
        )
      );

    const searchBar = h_flex()
      .px(10)
      .pb(8)
      .pt(2)
      .gap(6)
      .flex_none()
      .items_center()
      .child(
        Input.new(this.searchInput)
          .flex_1()
          .h(28)
          .px(8)
          .rounded(7)
          .border_1()
          .border_color(this.searchFocused ? t.accent : t.input)
          .bg(t.surface)
          .text_size(12)
          .text_color(t.foreground)
      )
      .when(Boolean(this.searchQuery), el =>
        el.child(
          iconBtn(t, "notes-clear-search", ICONS.close, "清空搜索", (_e, cx) => {
            this.searchQuery = "";
            this.searchInput.set_value("");
            cx.notify();
          })
        )
      );

    const renderCard = note => {
      const title = deriveNoteTitle(note);
      const excerpt = deriveNoteExcerpt(note, 110);
      const updated = formatRelativeTime(note.updatedAt);
      const charCount = String(note.content ?? "").trim().length;

      return h_flex()
        .id(`note-card-${note.id}`)
        .w_full()
        .p(10)
        .gap(8)
        .items_start()
        .rounded(9)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .cursor_pointer()
        .hover(s => s.bg(t.hover).border_color(t.input))
        .on_click((_e, cx) => this.openNote(note, "preview", cx))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(4)
            .child(div().w_full().truncate().text_size(12.8).font_semibold().text_color(t.foreground).child(title))
            .child(
              div()
                .w_full()
                .text_size(11.5)
                .text_color(excerpt ? t.muted : t.dim)
                .child(excerpt || "暂无正文内容")
            )
            .child(
              h_flex()
                .pt(2)
                .gap(6)
                .items_center()
                .text_size(10.5)
                .text_color(t.dim)
                .child(
                  div()
                    .px(4)
                    .py(1)
                    .rounded(4)
                    .bg(t.surface)
                    .text_size(9.5)
                    .font_medium()
                    .text_color(t.muted)
                    .child("MD")
                )
                .when(Boolean(updated), el => el.child(updated))
                .when(charCount > 0, el => el.child(`· ${charCount} 字`))
            )
        )
        .child(
          h_flex()
            .flex_none()
            .gap(2)
            .child(
              iconBtn(
                t,
                `note-copy-${note.id}`,
                ICONS.copy,
                "复制笔记路径",
                (_e, cx) => {
                  cx.stop_propagation();
                  this.copyNotePath(note, cx);
                },
                { size: 26, iconSize: 13 }
              )
            )
            .child(
              iconBtn(
                t,
                `note-ask-${note.id}`,
                ICONS.ask,
                "将笔记路径填入工作区终端",
                (_e, cx) => {
                  cx.stop_propagation();
                  this.insertNotePath(note, cx);
                },
                { size: 26, iconSize: 13 }
              )
            )
            .child(
              iconBtn(
                t,
                `note-trash-${note.id}`,
                ICONS.trash,
                "删除笔记",
                (_e, cx) => {
                  cx.stop_propagation();
                  this.askDeleteNote(note);
                },
                { size: 26, iconSize: 13, danger: true }
              )
            )
        );
    };

    let content;
    if (!space?.id) {
      content = v_flex()
        .flex_1()
        .min_h(0)
        .items_center()
        .justify_center()
        .p(20)
        .gap(6)
        .child(div().text_size(12.5).text_color(t.muted).child("当前没有激活的工作区"));
    } else if (this.loading && !hasNotes) {
      content = v_flex()
        .flex_1()
        .min_h(0)
        .items_center()
        .justify_center()
        .p(20)
        .child(div().text_size(12).text_color(t.dim).child("正在加载笔记…"));
    } else if (!hasNotes) {
      content = v_flex()
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .px(10)
        .pt(8)
        .pb(14)
        .child(
          v_flex()
            .p(14)
            .gap(10)
            .rounded(10)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .child(
              h_flex()
                .gap(7)
                .items_center()
                .child(svg(ICONS.note).size(15).flex_none().text_color(t.accent))
                .child(div().text_size(13).font_semibold().text_color(t.foreground).child("当前工作区暂无笔记"))
            )
            .child(
              div()
                .text_size(11.8)
                .text_color(t.muted)
                .child(
                  "以 Markdown 格式记录当前工作区的思路、命令或待办。所有笔记以 Markdown 文件保存在当前工作区所属机器的应用配置目录。"
                )
            )
            .child(
              h_flex()
                .pt(2)
                .child(
                  actionBtn(t, "notes-empty-create", "新建第一条笔记", (_e, cx) => this.createAndOpenNote(cx), {
                    primary: true,
                    icon: ICONS.plus
                  })
                )
            )
        );
    } else if (filtered.length === 0) {
      content = v_flex()
        .flex_1()
        .min_h(0)
        .items_center()
        .justify_center()
        .p(20)
        .gap(8)
        .child(div().text_size(12.5).text_color(t.muted).child("没有匹配的笔记"))
        .child(
          actionBtn(
            t,
            "notes-search-reset",
            "清空搜索",
            (_e, cx) => {
              this.searchQuery = "";
              this.searchInput.set_value("");
              cx.notify();
            },
            { small: true }
          )
        );
    } else {
      content = v_flex()
        .id("notes-card-list")
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .px(10)
        .pt(4)
        .pb(12)
        .gap(8)
        .children(filtered.map(renderCard));
    }

    return v_flex()
      .id("notes-drawer-list")
      .track_focus(this.focusHandle)
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(header)
      .when(this.searchOpen, el => el.child(searchBar))
      .when(Boolean(this.error), el => el.child(this.renderErrorBanner(t)))
      .child(content)
      .when(hasNotes, el =>
        el.child(
          h_flex()
            .h(26)
            .px(12)
            .flex_none()
            .items_center()
            .justify_between()
            .border_t(1)
            .border_color(t.border)
            .text_size(10.5)
            .text_color(t.dim)
            .child(`共 ${this.notes.length} 条笔记`)
            .child(space?.machine ? `保存在 ${space.machine}` : "保存在本机")
        )
      );
  }

  renderErrorBanner(t) {
    return h_flex()
      .mx(10)
      .mb(6)
      .px(8)
      .py(6)
      .gap(6)
      .rounded(7)
      .bg(t.surface)
      .border_1()
      .border_color(t.ansi1)
      .items_center()
      .child(div().flex_1().text_size(11.5).text_color(t.ansi1).child(this.error))
      .child(
        iconBtn(
          t,
          "notes-clear-error",
          ICONS.close,
          "忽略提示",
          (_e, cx) => {
            this.error = "";
            cx.notify();
          },
          { size: 20, iconSize: 11 }
        )
      );
  }

  renderDetail(t, space, cx) {
    const bare = this.bare && !this.popout;
    const note = this.notes.find(n => n.id === this.openNoteId);
    const titleText = deriveNoteTitle({ title: this.draftTitle, content: this.draftContent });
    const updated = formatRelativeTime(note?.updatedAt);
    const saveBadge = this.saving ? "保存中…" : this.dirty ? "未保存" : "已保存";

    const modeOptions = this.popout
      ? [
          { value: "preview", label: "预览", icon: ICONS.eye },
          { value: "split", label: "分栏" },
          { value: "edit", label: "编辑", icon: ICONS.edit }
        ]
      : [
          { value: "preview", label: "预览", icon: ICONS.eye },
          { value: "edit", label: "编辑", icon: ICONS.edit }
        ];

    const header = h_flex()
      .h(bare ? 34 : 38)
      .px(bare ? 10 : 12)
      .gap(6)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .when(!this.popout, el =>
        el.child(
          h_flex()
            .id("notes-back-btn")
            .h(24)
            .px(6)
            .gap(3)
            .flex_none()
            .items_center()
            .rounded(6)
            .text_size(12)
            .text_color(t.muted)
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .cursor_pointer()
            .tooltip("返回笔记列表")
            .on_mouse_down("left", stopClick)
            .on_click((_e, cx) => this.closeDetail(cx))
            .child(svg(ICONS.back).size(13))
            .child("返回")
        )
      )
      .when(this.popout, el =>
        el.child(svg(ICONS.note).size(14).flex_none().text_color(t.accent)).child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12.5)
            .font_semibold()
            .text_color(t.foreground)
            .child(`${titleText}${space?.name ? ` · ${space.name}` : ""}`)
        )
      )
      .when(!this.popout, el => el.child(div().flex_1()))
      .child(modeSwitch(t, "notes-mode", modeOptions, this.detailMode, (val, cx) => this.setDetailMode(val, cx)))
      .when(!this.popout, el =>
        el.child(
          iconBtn(t, "notes-popout-btn", ICONS.popout, "独立窗口打开（支持分栏预览）", (_e, cx) =>
            this.popoutCurrentNote(cx)
          )
        )
      )
      .when(Boolean(note), el =>
        el
          .child(iconBtn(t, "notes-detail-copy", ICONS.copy, "复制笔记路径", (_e, cx) => this.copyNotePath(note, cx)))
          .child(
            iconBtn(t, "notes-detail-ask", ICONS.ask, "将笔记路径填入工作区终端", (_e, cx) =>
              this.insertNotePath(note, cx)
            )
          )
          .child(
            iconBtn(t, "notes-detail-trash", ICONS.trash, "删除此笔记", () => this.askDeleteNote(note), {
              danger: true
            })
          )
      )
      .when(this.popout && Boolean(props()?.overlay), el =>
        el.child(
          iconBtn(t, "notes-popout-close", ICONS.close, "关闭窗口", (_e, cx) => {
            this.flushSave(cx);
            closeOverlay(props().overlay);
          })
        )
      );

    const renderPreviewPane = () => {
      const mdBody = String(this.draftContent ?? "");
      const hasBody = mdBody.trim().length > 0;
      const explicitTitle = String(this.draftTitle ?? "").trim();

      return v_flex()
        .id("notes-preview-scroll")
        .flex_1()
        .min_h(0)
        .min_w(0)
        .overflow_y_scrollbar()
        .px(14)
        .py(12)
        .gap(10)
        .when(Boolean(explicitTitle) || !hasBody, el =>
          el.child(
            v_flex()
              .gap(3)
              .pb(6)
              .border_b(1)
              .border_color(t.border)
              .child(div().text_size(15.5).font_semibold().text_color(t.foreground).child(titleText))
              .when(Boolean(updated), el => el.child(div().text_size(11).text_color(t.dim).child(`更新于 ${updated}`)))
          )
        )
        .when(hasBody, el =>
          el.child(
            TextView.markdown(`notes-md-${this.openNoteId}-${this.mdRenderRev}`, mdBody)
              .raw_html(false)
              .selectable(true)
              .on_link_click((url, cx) => openExternalUrl(url, cx))
              .text_size(13)
              .text_color(t.foreground)
          )
        )
        .when(!hasBody, el =>
          el.child(
            v_flex()
              .py(18)
              .gap(10)
              .items_start()
              .child(div().text_size(12.5).text_color(t.dim).child("这条笔记还没有 Markdown 正文内容。"))
              .child(
                actionBtn(t, "notes-start-edit", "开始编辑", (_e, cx) => this.setDetailMode("edit", cx), {
                  primary: true,
                  small: true,
                  icon: ICONS.edit
                })
              )
          )
        );
    };

    const renderEditorPane = () =>
      v_flex()
        .flex_1()
        .min_h(0)
        .min_w(0)
        .p(10)
        .gap(8)
        .when(Boolean(this.titleInput), el =>
          el.child(
            Input.new(this.titleInput)
              .h(30)
              .px(9)
              .rounded(7)
              .border_1()
              .border_color(this.titleFocused ? t.accent : t.input)
              .bg(t.surface)
              .text_size(12.8)
              .font_medium()
              .text_color(t.foreground)
          )
        )
        .when(Boolean(this.editorState), el =>
          el.child(
            div()
              .flex_1()
              .min_h(0)
              .w_full()
              .rounded(8)
              .overflow_hidden()
              .border_1()
              .border_color(this.editorFocused ? t.accent : t.border)
              .bg(t.surface)
              .p(4)
              .flex()
              .flex_col()
              .child(
                Editor.new(this.editorState)
                  .font_family(settings()?.font_family)
                  .text_size(editorFontSize())
                  .flex_1()
                  .min_h(0)
              )
          )
        );

    let body;
    if (this.detailMode === "preview") {
      body = renderPreviewPane();
    } else if (this.detailMode === "edit") {
      body = renderEditorPane();
    } else {
      body = h_flex()
        .flex_1()
        .min_h(0)
        .min_w(0)
        .child(renderEditorPane())
        .child(div().w(1).h_full().flex_none().bg(t.border))
        .child(renderPreviewPane());
    }

    const footer = h_flex()
      .h(28)
      .px(12)
      .gap(8)
      .flex_none()
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color(t.border)
      .text_size(10.5)
      .text_color(t.dim)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child("Markdown")
          .child("·")
          .child(saveBadge)
          .when(Boolean(space?.machine), el => el.child(`· 保存在 ${space.machine}`))
      )
      .when(this.detailMode === "edit", el =>
        el.child(
          div()
            .id("notes-done-edit")
            .px(6)
            .py(2)
            .rounded(5)
            .text_size(11)
            .font_medium()
            .text_color(t.accent)
            .hover(s => s.bg(t.hover))
            .cursor_pointer()
            .on_mouse_down("left", stopClick)
            .on_click((_e, cx) => this.setDetailMode("preview", cx))
            .child("预览")
        )
      )
      .when(this.detailMode === "preview", el =>
        el.child(
          div()
            .id("notes-quick-edit")
            .px(6)
            .py(2)
            .rounded(5)
            .text_size(11)
            .font_medium()
            .text_color(t.accent)
            .hover(s => s.bg(t.hover))
            .cursor_pointer()
            .on_mouse_down("left", stopClick)
            .on_click((_e, cx) => this.setDetailMode("edit", cx))
            .child("编辑")
        )
      );

    return v_flex()
      .id(this.popout ? "notes-popout-window" : "notes-drawer-detail")
      .track_focus(this.focusHandle)
      .on_key_down((e, cx) => {
        if ((e.modifiers?.platform || e.modifiers?.control) && e.key === "s") {
          this.flushSave(cx);
          cx.stop_propagation();
        } else if (e.key === "escape" && !this.editorFocused && !this.titleFocused && !this.popout) {
          this.closeDetail(cx);
          cx.stop_propagation();
        }
      })
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(this.popout || !bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(header)
      .when(Boolean(this.error), el => el.child(this.renderErrorBanner(t)))
      .child(body)
      .child(footer);
  }

  render(cx) {
    if (this.keysOnly) return div();
    if (this.confirmDialog) return this.confirmDialog.render(cx);

    this.syncExternalState(cx);
    const t = theme();
    const space = this.spaceMeta;

    if (this.openNoteId) {
      return this.renderDetail(t, space, cx);
    }
    return this.renderCardList(t, space, cx);
  }
}
