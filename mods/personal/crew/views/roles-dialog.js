// 角色工坊弹窗：可视化配置 Harness × Model × 预算层级，以及团队编制模板。
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { closeOverlay, notify, props, theme } from "herdr";
import {
  HARNESS_LIST, THINKING_LEVELS, discoverModels, formatCommandPreview,
} from "../harnesses.js";
import { loadPresets, savePresets } from "../store.js";
import { ICONS, actionPill, harnessIcon, iconBtn, segmented, tierBadge } from "../ui.js";

export class RolesDialogController {
  constructor(cx) {
    this.tab = "roles"; // "roles" | "templates"
    this.presets = null;
    this.selectedRoleId = null;
    this.selectedTplId = null;
    this.discovered = [];
    this.discovering = false;
    this.saving = false;
    this.error = "";

    // 角色编辑表单状态
    this.nameInput = InputState.new({ placeholder: "例如：架构师 · Gemini / 编码牛马 · DeepSeek" });
    this.providerInput = InputState.new({ placeholder: "例如：magpie（Pi 专用，可留空）" });
    this.modelInput = InputState.new({ placeholder: "模型 ID，例如 oc/deepseek-v4.1-flash" });
    this.extraInput = InputState.new({ placeholder: "附加 CLI 参数（空格分隔，可选）" });
    this.promptInput = TextareaState.new({ placeholder: "附加到角色协议末尾的自定义提示词（可选）" });

    // 模板编辑表单状态
    this.tplNameInput = InputState.new({ placeholder: "团队模板名称，例如：标准小队" });
    this.tplDescInput = InputState.new({ placeholder: "简短说明（可选）" });

    this.draft = null;
    this.tplDraft = null;

    this.bindInputs();
    this.load(cx);
  }

  bindInputs() {
    this.nameInput.on("change", (_e, cx) => {
      if (this.draft) this.draft.name = this.nameInput.value();
      cx.notify();
    });
    this.providerInput.on("change", (_e, cx) => {
      if (this.draft) this.draft.provider = this.providerInput.value().trim();
      cx.notify();
    });
    this.modelInput.on("change", (_e, cx) => {
      if (this.draft) this.draft.model = this.modelInput.value().trim();
      cx.notify();
    });
    this.extraInput.on("change", (_e, cx) => {
      if (this.draft) {
        this.draft.extraArgs = this.extraInput.value().trim().split(/\s+/).filter(Boolean);
      }
      cx.notify();
    });
    this.promptInput.on("change", (_e, cx) => {
      if (this.draft) this.draft.prompt = this.promptInput.value();
      cx.notify();
    });
    this.tplNameInput.on("change", (_e, cx) => {
      if (this.tplDraft) this.tplDraft.name = this.tplNameInput.value();
      cx.notify();
    });
    this.tplDescInput.on("change", (_e, cx) => {
      if (this.tplDraft) this.tplDraft.description = this.tplDescInput.value();
      cx.notify();
    });
  }

  release() {
    this.nameInput.release();
    this.providerInput.release();
    this.modelInput.release();
    this.extraInput.release();
    this.promptInput.release();
    this.tplNameInput.release();
    this.tplDescInput.release();
  }

  load(cx) {
    cx.spawn(async (cx) => {
      this.presets = await loadPresets();
      const firstRole = this.presets.roles[0];
      if (firstRole) this.selectRole(firstRole.id, cx);
      const firstTpl = this.presets.templates[0];
      if (firstTpl) this.selectTemplate(firstTpl.id);
      cx.notify();
    });
  }

  selectRole(id, cx) {
    const found = this.presets?.roles?.find((r) => r.id === id);
    if (!found) return;
    this.selectedRoleId = id;
    this.draft = JSON.parse(JSON.stringify(found));
    this.nameInput.set_value(this.draft.name ?? "");
    this.providerInput.set_value(this.draft.provider ?? "");
    this.modelInput.set_value(this.draft.model ?? "");
    this.extraInput.set_value((this.draft.extraArgs ?? []).join(" "));
    this.promptInput.set_value(this.draft.prompt ?? "");
    this.discovered = [];
    this.error = "";
    if (cx) this.probeModels(cx);
  }

  createRole(roleType, cx) {
    const id = `role-${Math.random().toString(16).slice(2, 8)}`;
    const item = {
      id,
      name: roleType === "lead" ? "新架构师" : "新编码牛马",
      role: roleType,
      tier: roleType === "lead" ? "premium" : "abundant",
      harness: roleType === "lead" ? "agy" : "pi",
      provider: roleType === "lead" ? "" : "magpie",
      model: roleType === "lead" ? "gemini-4-neon-high" : "oc/deepseek-v4.1-flash",
      thinking: roleType === "lead" ? "" : "medium",
      extraArgs: [],
      prompt: "",
    };
    this.presets.roles.push(item);
    this.selectRole(id, cx);
    cx.notify();
  }

  probeModels(cx) {
    const harness = this.draft?.harness;
    if (!harness || harness === "custom") {
      this.discovered = [];
      return;
    }
    this.discovering = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const list = await discoverModels(harness);
        if (this.draft?.harness === harness) this.discovered = list;
      } catch {
        this.discovered = [];
      } finally {
        this.discovering = false;
        cx.notify();
      }
    });
  }

  saveCurrentRole(cx) {
    if (!this.draft || !this.presets) return;
    if (!this.draft.name.trim()) {
      this.error = "请填写角色名称。";
      cx.notify();
      return;
    }
    const idx = this.presets.roles.findIndex((r) => r.id === this.draft.id);
    if (idx >= 0) this.presets.roles[idx] = JSON.parse(JSON.stringify(this.draft));
    else this.presets.roles.push(JSON.parse(JSON.stringify(this.draft)));
    this.saving = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await savePresets(this.presets);
        notify({ title: "已保存角色预设", body: this.draft.name, level: "success" });
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.saving = false;
        cx.notify();
      }
    });
  }

  deleteCurrentRole(cx) {
    if (!this.draft || !this.presets) return;
    if (this.presets.roles.length <= 1) {
      this.error = "至少保留一个角色预设。";
      cx.notify();
      return;
    }
    this.presets.roles = this.presets.roles.filter((r) => r.id !== this.draft.id);
    const next = this.presets.roles[0];
    this.selectRole(next.id, cx);
    cx.spawn(async (cx) => {
      await savePresets(this.presets);
      cx.notify();
    });
  }

  selectTemplate(id) {
    const found = this.presets?.templates?.find((x) => x.id === id);
    if (!found) return;
    this.selectedTplId = id;
    this.tplDraft = JSON.parse(JSON.stringify(found));
    this.tplNameInput.set_value(this.tplDraft.name ?? "");
    this.tplDescInput.set_value(this.tplDraft.description ?? "");
    this.error = "";
  }

  createTemplate(cx) {
    const leads = (this.presets?.roles ?? []).filter((r) => r.role === "lead");
    const workers = (this.presets?.roles ?? []).filter((r) => r.role === "worker");
    const id = `tpl-${Math.random().toString(16).slice(2, 8)}`;
    const tpl = {
      id,
      name: "自定义编制",
      description: "",
      leadRoleId: leads[0]?.id ?? this.presets.roles[0]?.id ?? "",
      workerRoleIds: workers[0] ? [workers[0].id] : [],
    };
    this.presets.templates.push(tpl);
    this.selectTemplate(id);
    cx.notify();
  }

  saveCurrentTemplate(cx) {
    if (!this.tplDraft || !this.presets) return;
    if (!this.tplDraft.name.trim()) {
      this.error = "请填写模板名称。";
      cx.notify();
      return;
    }
    const idx = this.presets.templates.findIndex((x) => x.id === this.tplDraft.id);
    if (idx >= 0) this.presets.templates[idx] = JSON.parse(JSON.stringify(this.tplDraft));
    else this.presets.templates.push(JSON.parse(JSON.stringify(this.tplDraft)));
    cx.spawn(async (cx) => {
      await savePresets(this.presets);
      notify({ title: "已保存团队模板", body: this.tplDraft.name, level: "success" });
      cx.notify();
    });
  }

  deleteCurrentTemplate(cx) {
    if (!this.tplDraft || !this.presets) return;
    if (this.presets.templates.length <= 1) {
      this.error = "至少保留一个团队模板。";
      cx.notify();
      return;
    }
    this.presets.templates = this.presets.templates.filter((x) => x.id !== this.tplDraft.id);
    this.selectTemplate(this.presets.templates[0].id);
    cx.spawn(async (cx) => {
      await savePresets(this.presets);
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const overlay = props()?.overlay;
    const header = h_flex()
      .h(44)
      .px(16)
      .gap(10)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().text_size(14).font_semibold().child("角色工坊"))
      .child(
        div()
          .w(196)
          .child(
            segmented(
              t,
              "roles-tab",
              [
                { value: "roles", label: "角色预设" },
                { value: "templates", label: "团队模板" },
              ],
              this.tab,
              (v, cx) => {
                this.tab = v;
                this.error = "";
                cx.notify();
              },
            ),
          ),
      )
      .child(div().flex_1())
      .child(div().text_size(11).text_color(t.dim).child("Esc 关闭"))
      .child(iconBtn(t, "roles-close", ICONS.close, "关闭", () => closeOverlay(overlay)));

    const body = !this.presets
      ? v_flex().flex_1().items_center().justify_center().child(div().text_size(12).text_color(t.dim).child("加载预设中…"))
      : this.tab === "roles"
        ? this.renderRolesEditor(t, cx)
        : this.renderTemplatesEditor(t, cx);

    return v_flex()
      .id("crew-roles-dialog")
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .child(header)
      .when(Boolean(this.error), (el) =>
        el.child(div().px(16).py(6).bg(t.surface).text_size(11.5).text_color(t.ansi1).child(this.error)),
      )
      .child(body);
  }

  renderRolesEditor(t, cx) {
    const roles = this.presets.roles ?? [];
    const leads = roles.filter((r) => r.role === "lead");
    const workers = roles.filter((r) => r.role !== "lead");
    const d = this.draft;

    const listItem = (r) => {
      const active = r.id === this.selectedRoleId;
      return h_flex()
        .id(`role-item-${r.id}`)
        .px(9)
        .py(7)
        .gap(7)
        .rounded(7)
        .items_center()
        .bg(active ? t.selected : t.popover)
        .hover((s) => (!active ? s.bg(t.hover) : s))
        .cursor_pointer()
        .on_click((_e, cx) => {
          this.selectRole(r.id, cx);
          cx.notify();
        })
        .child(harnessIcon(r.harness, 14, t.foreground))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_size(12).font_medium().child(r.name))
            .child(div().truncate().text_size(10.5).text_color(t.dim).child(`${r.harness} · ${r.model}`)),
        )
        .child(tierBadge(t, r.tier));
    };

    const left = v_flex()
      .w(232)
      .h_full()
      .border_r(1)
      .border_color(t.border)
      .p(10)
      .gap(6)
      .child(
        h_flex()
          .gap(6)
          .child(actionPill(t, "add-lead-role", "+ 架构师", (_e, cx) => this.createRole("lead", cx), { small: true }))
          .child(actionPill(t, "add-worker-role", "+ 牛马", (_e, cx) => this.createRole("worker", cx), { small: true, accent: true })),
      )
      .child(
        v_flex()
          .id("roles-list-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(4)
          .child(div().pt(4).text_size(10.5).font_semibold().text_color(t.dim).child("规划层 · LEAD"))
          .children(leads.map(listItem))
          .child(div().pt(8).text_size(10.5).font_semibold().text_color(t.dim).child("执行层 · WORKER"))
          .children(workers.map(listItem)),
      );

    const right = !d
      ? v_flex().flex_1().items_center().justify_center().child("请选择左侧角色")
      : v_flex()
          .flex_1()
          .min_w(0)
          .h_full()
          .child(
            v_flex()
              .id("role-form-scroll")
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .p(14)
              .pb(18)
              .gap(10)
              .child(
                v_flex()
                  .gap(4)
                  .child(div().text_size(11).text_color(t.muted).child("角色名称"))
                  .child(
                    Input.new(this.nameInput)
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
                h_flex()
                  .gap(10)
                  .child(
                    v_flex()
                      .flex_1()
                      .gap(4)
                      .child(div().text_size(11).text_color(t.muted).child("角色层级"))
                      .child(
                        segmented(
                          t,
                          "draft-role",
                          [
                            { value: "lead", label: "Lead 负责人" },
                            { value: "worker", label: "Worker 牛马" },
                          ],
                          d.role,
                          (v, cx) => {
                            d.role = v;
                            d.tier = v === "lead" ? "premium" : "abundant";
                            cx.notify();
                          },
                        ),
                      ),
                  )
                  .child(
                    v_flex()
                      .flex_1()
                      .gap(4)
                      .child(div().text_size(11).text_color(t.muted).child("额度定位"))
                      .child(
                        segmented(
                          t,
                          "draft-tier",
                          [
                            { value: "premium", label: "省额度（强脑）" },
                            { value: "abundant", label: "高配额（干活）" },
                          ],
                          d.tier,
                          (v, cx) => {
                            d.tier = v;
                            cx.notify();
                          },
                        ),
                      ),
                  ),
              )
              .child(
                v_flex()
                  .gap(5)
                  .child(div().text_size(11).text_color(t.muted).child("Agent Harness"))
                  .child(
                    h_flex()
                      .gap(5)
                      .flex_wrap()
                      .children(
                        HARNESS_LIST.map((h) => {
                          const on = d.harness === h.id;
                          return h_flex()
                            .id(`draft-h-${h.id}`)
                            .h(26)
                            .px(8)
                            .gap(5)
                            .items_center()
                            .rounded(6)
                            .bg(on ? t.selected : t.raised)
                            .border_1()
                            .border_color(on ? t.accent : t.border)
                            .cursor_pointer()
                            .hover((s) => (!on ? s.bg(t.hover) : s))
                            .on_click((_e, cx) => {
                              d.harness = h.id;
                              if (h.id === "pi" && !d.provider) {
                                d.provider = "magpie";
                                this.providerInput.set_value("magpie");
                              }
                              this.probeModels(cx);
                              cx.notify();
                            })
                            .child(harnessIcon(h.id, 13, t.foreground))
                            .child(div().text_size(11.5).child(h.short));
                        }),
                      ),
                  ),
              )
              .when(d.harness === "pi", (el) =>
                el.child(
                  h_flex()
                    .gap(10)
                    .child(
                      v_flex()
                        .flex_1()
                        .gap(4)
                        .child(div().text_size(11).text_color(t.muted).child("Provider（Pi 专用）"))
                        .child(
                          Input.new(this.providerInput)
                            .h(30)
                            .px(8)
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
                        .flex_1()
                        .gap(4)
                        .child(div().text_size(11).text_color(t.muted).child("Thinking 深度"))
                        .child(
                          h_flex()
                            .gap(4)
                            .flex_wrap()
                            .children(
                              THINKING_LEVELS.map((lv) => {
                                const on = (d.thinking ?? "") === lv;
                                return div()
                                  .id(`draft-th-${lv || "auto"}`)
                                  .px(6)
                                  .py(4)
                                  .rounded(5)
                                  .text_size(10.5)
                                  .bg(on ? t.selected : t.raised)
                                  .border_1()
                                  .border_color(on ? t.accent : t.border)
                                  .cursor_pointer()
                                  .on_click((_e, cx) => {
                                    d.thinking = lv;
                                    cx.notify();
                                  })
                                  .child(lv || "默认");
                              }),
                            ),
                        ),
                    ),
                ),
              )
              .child(
                v_flex()
                  .gap(5)
                  .child(
                    h_flex()
                      .items_center()
                      .child(div().flex_1().text_size(11).text_color(t.muted).child(d.harness === "custom" ? "启动命令" : "模型 ID"))
                      .when(d.harness !== "custom", (el) =>
                        el.child(
                          div()
                            .id("probe-models-btn")
                            .text_size(11)
                            .text_color(t.accent)
                            .cursor_pointer()
                            .on_click((_e, cx) => this.probeModels(cx))
                            .child(this.discovering ? "探测中…" : "重新探测本机模型 ↻"),
                        ),
                      ),
                  )
                  .child(
                    Input.new(this.modelInput)
                      .h(32)
                      .px(9)
                      .rounded(7)
                      .border_1()
                      .border_color(t.input)
                      .bg(t.background)
                      .text_size(12)
                      .text_color(t.foreground),
                  )
                  .when(this.discovered.length > 0, (el) =>
                    el.child(
                      h_flex()
                        .gap(4)
                        .flex_wrap()
                        .children(
                          this.discovered.slice(0, 14).map((m, idx) => {
                            const active = d.model === m.id && (!m.provider || d.provider === m.provider);
                            return div()
                              .id(`disc-m-${idx}`)
                              .px(7)
                              .py(3)
                              .rounded(5)
                              .text_size(10.5)
                              .bg(active ? t.selected : t.surface)
                              .border_1()
                              .border_color(active ? t.accent : t.border)
                              .text_color(active ? t.foreground : t.muted)
                              .cursor_pointer()
                              .hover((s) => s.bg(t.hover).text_color(t.foreground))
                              .on_click((_e, cx) => {
                                d.model = m.id;
                                this.modelInput.set_value(m.id);
                                if (d.harness === "pi" && m.provider) {
                                  d.provider = m.provider;
                                  this.providerInput.set_value(m.provider);
                                }
                                cx.notify();
                              })
                              .child(m.id);
                          }),
                        ),
                    ),
                  ),
              )
              .child(
                v_flex()
                  .gap(4)
                  .child(div().text_size(11).text_color(t.muted).child("附加参数（可选）"))
                  .child(
                    Input.new(this.extraInput)
                      .h(30)
                      .px(8)
                      .rounded(7)
                      .border_1()
                      .border_color(t.input)
                      .bg(t.background)
                      .text_size(11.5)
                      .text_color(t.foreground),
                  ),
              )
              .child(
                v_flex()
                  .gap(4)
                  .child(div().text_size(11).text_color(t.muted).child("角色附加指令（注入到 brief.md）"))
                  .child(
                    Textarea.new(this.promptInput)
                      .h(72)
                      .px(8)
                      .py(6)
                      .rounded(7)
                      .border_1()
                      .border_color(t.input)
                      .bg(t.background)
                      .text_size(11.5)
                      .text_color(t.foreground),
                  ),
              )
              .child(
                v_flex()
                  .p(8)
                  .gap(3)
                  .rounded(7)
                  .bg(t.surface)
                  .border_1()
                  .border_color(t.border)
                  .child(div().text_size(10.5).text_color(t.dim).child("启动命令预览"))
                  .child(div().text_size(11.5).text_color(t.foreground).child(formatCommandPreview(d))),
              ),
          )
          .child(
            h_flex()
              .px(14)
              .py(10)
              .gap(8)
              .border_t(1)
              .border_color(t.border)
              .items_center()
              .child(actionPill(t, "role-delete", "删除角色", (_e, cx) => this.deleteCurrentRole(cx), { danger: true }))
              .child(div().flex_1())
              .child(actionPill(t, "role-save", this.saving ? "保存中…" : "保存角色", (_e, cx) => this.saveCurrentRole(cx), { primary: true, disabled: this.saving })),
          );

    return h_flex().flex_1().min_h(0).child(left).child(right);
  }

  renderTemplatesEditor(t, cx) {
    const templates = this.presets.templates ?? [];
    const leads = (this.presets.roles ?? []).filter((r) => r.role === "lead");
    const workers = (this.presets.roles ?? []).filter((r) => r.role !== "lead");
    const d = this.tplDraft;

    const left = v_flex()
      .w(232)
      .h_full()
      .border_r(1)
      .border_color(t.border)
      .p(10)
      .gap(6)
      .child(actionPill(t, "add-tpl", "+ 新建团队模板", (_e, cx) => this.createTemplate(cx), { small: true, accent: true }))
      .child(
        v_flex()
          .id("tpl-list-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(4)
          .children(
            templates.map((tpl) => {
              const active = tpl.id === this.selectedTplId;
              return v_flex()
                .id(`tpl-edit-${tpl.id}`)
                .px(9)
                .py(7)
                .rounded(7)
                .bg(active ? t.selected : t.popover)
                .hover((s) => (!active ? s.bg(t.hover) : s))
                .cursor_pointer()
                .on_click((_e, cx) => {
                  this.selectTemplate(tpl.id);
                  cx.notify();
                })
                .child(div().truncate().text_size(12).font_medium().child(tpl.name))
                .child(div().text_size(10.5).text_color(t.dim).child(`1 架构师 + ${(tpl.workerRoleIds ?? []).length} 牛马`));
            }),
          ),
      );

    const right = !d
      ? v_flex().flex_1().items_center().justify_center().child("请选择团队模板")
      : v_flex()
          .flex_1()
          .min_w(0)
          .h_full()
          .child(
            v_flex()
              .id("tpl-form-scroll")
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .p(14)
              .gap(12)
              .child(
                v_flex()
                  .gap(4)
                  .child(div().text_size(11).text_color(t.muted).child("模板名称"))
                  .child(
                    Input.new(this.tplNameInput)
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
                  .child(div().text_size(11).text_color(t.muted).child("说明"))
                  .child(
                    Input.new(this.tplDescInput)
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
                  .gap(5)
                  .child(div().text_size(11).text_color(t.muted).child("负责人（Lead，单选）"))
                  .child(
                    h_flex()
                      .gap(5)
                      .flex_wrap()
                      .children(
                        leads.map((r) => {
                          const on = d.leadRoleId === r.id;
                          return h_flex()
                            .id(`tpl-lead-${r.id}`)
                            .h(28)
                            .px(9)
                            .gap(6)
                            .items_center()
                            .rounded(7)
                            .bg(on ? t.selected : t.raised)
                            .border_1()
                            .border_color(on ? t.accent : t.border)
                            .cursor_pointer()
                            .on_click((_e, cx) => {
                              d.leadRoleId = r.id;
                              cx.notify();
                            })
                            .child(harnessIcon(r.harness, 13, t.foreground))
                            .child(div().text_size(11.5).child(r.name));
                        }),
                      ),
                  ),
              )
              .child(
                v_flex()
                  .gap(6)
                  .child(div().text_size(11).text_color(t.muted).child(`已选编码牛马（${(d.workerRoleIds ?? []).length} 个，点击可移除）`))
                  .child(
                    h_flex()
                      .gap(5)
                      .flex_wrap()
                      .when((d.workerRoleIds ?? []).length === 0, (el) =>
                        el.child(div().text_size(11.5).text_color(t.dim).child("尚未添加牛马，请从下方角色池点选加入")),
                      )
                      .children(
                        (d.workerRoleIds ?? []).map((rid, idx) => {
                          const r = this.presets.roles.find((x) => x.id === rid);
                          return h_flex()
                            .id(`tpl-wk-chosen-${idx}`)
                            .h(26)
                            .px(8)
                            .gap(5)
                            .items_center()
                            .rounded(6)
                            .bg(t.selected)
                            .border_1()
                            .border_color(t.accent)
                            .cursor_pointer()
                            .on_click((_e, cx) => {
                              d.workerRoleIds.splice(idx, 1);
                              cx.notify();
                            })
                            .child(div().text_size(11.5).child(`${idx + 1}. ${r?.name ?? rid} ×`));
                        }),
                      ),
                  )
                  .child(div().pt(4).text_size(11).text_color(t.muted).child("点击下方角色追加牛马（可重复添加多个同模型牛马）"))
                  .child(
                    h_flex()
                      .gap(5)
                      .flex_wrap()
                      .children(
                        workers.map((r) =>
                          h_flex()
                            .id(`tpl-wk-add-${r.id}`)
                            .h(28)
                            .px(9)
                            .gap(6)
                            .items_center()
                            .rounded(7)
                            .bg(t.raised)
                            .border_1()
                            .border_color(t.border)
                            .hover((s) => s.bg(t.hover))
                            .cursor_pointer()
                            .on_click((_e, cx) => {
                              d.workerRoleIds = [...(d.workerRoleIds ?? []), r.id];
                              cx.notify();
                            })
                            .child(harnessIcon(r.harness, 13, t.foreground))
                            .child(div().text_size(11.5).child(`+ ${r.name}`)),
                        ),
                      ),
                  ),
              ),
          )
          .child(
            h_flex()
              .px(14)
              .py(10)
              .gap(8)
              .border_t(1)
              .border_color(t.border)
              .items_center()
              .child(actionPill(t, "tpl-del", "删除模板", (_e, cx) => this.deleteCurrentTemplate(cx), { danger: true }))
              .child(div().flex_1())
              .child(actionPill(t, "tpl-save", "保存模板", (_e, cx) => this.saveCurrentTemplate(cx), { primary: true })),
          );

    return h_flex().flex_1().min_h(0).child(left).child(right);
  }
}
