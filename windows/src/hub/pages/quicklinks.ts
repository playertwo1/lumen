// Página de gerenciamento de Quicklinks no Lumen Hub: criar, editar, filtrar,
// testar e excluir URLs (com `{query}`), pastas do Windows e deeplinks.

import { QuicklinksBridge } from "../../core/bridge";
import { FlowBridge } from "../../core/flow";
import {
  announce,
  fieldErrorSlot,
  liveBannerSlot,
} from "../../core/live-region";
import {
  QUICKLINK_QUERY_TOKEN,
  defaultQuicklinkIcon,
  hasQueryPlaceholder,
  quicklinkKindLabel,
  resolveQuicklinkTarget,
  validateQuicklinkDraft,
  type Quicklink,
  type QuicklinkKind,
} from "../../core/quicklinks";
import { redrawPreservingFocus } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import type { HubContext } from "../shell";
import {
  anchor,
  button,
  card,
  emptyState,
  fieldRow,
  icon,
  sectionHeading,
  select,
  setContextualLabel,
  textInput,
} from "../ui";

const DEFAULT_SAMPLE_QUERY = "memory leak";

export const QUICKLINKS_CHANGED_EVENT = "lumen:quicklinks-changed";

function notifyQuicklinksChanged(): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof Event === "function"
  ) {
    window.dispatchEvent(new Event(QUICKLINKS_CHANGED_EVENT));
  }
}

function targetPlaceholder(kind: QuicklinkKind): string {
  switch (kind) {
    case "folder":
      return "C:\\Projects\\my-app";
    case "deeplink":
      return "obsidian://open?vault=Lumen";
    default:
      return "https://github.com/playertwo1/lumen/issues?q={query}";
  }
}

export async function quicklinksPage(
  page: HTMLElement,
  ctx: HubContext,
): Promise<void> {
  let items: Quicklink[] = [];
  let loadError: string | null = null;
  try {
    items = await QuicklinksBridge.list();
  } catch (err) {
    loadError =
      err instanceof Error && err.message
        ? err.message
        : "Não foi possível carregar os quicklinks.";
  }

  const navTarget = ctx.consumeNavigationTarget?.() ?? null;
  let editingId: string | null = null;
  let filterText = "";
  let filterKind: "all" | QuicklinkKind = "all";
  let sampleQuery = DEFAULT_SAMPLE_QUERY;

  const statusSlot = liveBannerSlot({
    class: "hub-ql-banner",
    hideWhenEmpty: true,
  });

  // Form controls
  const formHeading = sectionHeading("Novo quicklink");

  const nameField = textInput("Nome", {
    placeholder: "Ex.: GitHub Issues",
    spellcheck: false,
  });
  const nameInput = nameField.input;
  nameInput.id = "hub-ql-name";

  const kindSelect = select<QuicklinkKind>(
    [
      ["url", "URL da web"],
      ["folder", "Pasta do Windows"],
      ["deeplink", "Deeplink (protocolo registrado)"],
    ],
    "url",
    (nextKind) => {
      targetInput.setAttribute("placeholder", targetPlaceholder(nextKind));
      insertQueryBtn.hidden = nextKind === "folder";
      insertQueryBtn.style.display = nextKind === "folder" ? "none" : "";
      updatePreview();
    },
    "Tipo de quicklink",
  );
  kindSelect.id = "hub-ql-kind";

  const targetField = textInput("Destino", {
    placeholder: targetPlaceholder("url"),
    spellcheck: false,
    visuallyHiddenLabel: true,
  });
  const targetInput = targetField.input;
  targetInput.id = "hub-ql-target";

  const aliasField = textInput("Apelido", {
    placeholder: "Opcional (ex.: gh, lumen)",
    spellcheck: false,
  });
  const aliasInput = aliasField.input;
  aliasInput.id = "hub-ql-alias";

  const nameError = fieldErrorSlot({
    id: "hub-ql-name-error",
    class: "hub-ql-field-error",
    hideWhenEmpty: true,
  });
  const targetError = fieldErrorSlot({
    id: "hub-ql-target-error",
    class: "hub-ql-field-error",
    hideWhenEmpty: true,
  });
  const aliasError = fieldErrorSlot({
    id: "hub-ql-alias-error",
    class: "hub-ql-field-error",
    hideWhenEmpty: true,
  });

  const insertQueryBtn = button(
    "+ {query}",
    () => {
      const val = targetInput.value ?? "";
      if (!val.includes(QUICKLINK_QUERY_TOKEN)) {
        targetInput.value = val
          ? `${val}${val.includes("?") ? "&q=" : "?q="}${QUICKLINK_QUERY_TOKEN}`
          : `https://example.com/search?q=${QUICKLINK_QUERY_TOKEN}`;
      }
      targetError.clear();
      updatePreview();
      targetInput.focus?.();
    },
    "subtle",
    true,
  );
  insertQueryBtn.setAttribute(
    "aria-label",
    "Inserir marcador {query} no destino",
  );

  // Live {query} preview
  const sampleField = textInput("Termo de exemplo para prévia", {
    value: sampleQuery,
    placeholder: "Termo de exemplo",
    visuallyHiddenLabel: true,
  });
  const sampleInput = sampleField.input;
  sampleInput.id = "hub-ql-sample";
  const previewCode = h("code", { class: "hub-ql-preview-code" });
  const previewBox = h(
    "div",
    { class: "hub-ql-preview", hidden: true, style: "display:none" },
    h(
      "div",
      { class: "hub-ql-preview-header" },
      h("span", { class: "hub-ql-preview-label", text: "Prévia de {query}" }),
      sampleField.el,
    ),
    previewCode,
  );

  function updatePreview() {
    const rawTarget = (targetInput.value ?? "").trim();
    const show =
      kindSelect.value !== "folder" && hasQueryPlaceholder(rawTarget);
    previewBox.hidden = !show;
    previewBox.style.display = show ? "" : "none";
    if (!show) {
      previewCode.textContent = "";
      return;
    }
    const sample = (sampleInput.value ?? "").trim() || DEFAULT_SAMPLE_QUERY;
    previewCode.textContent = `Abre ${resolveQuicklinkTarget(rawTarget, sample)}`;
  }

  targetInput.addEventListener("input", () => {
    targetError.clear();
    updatePreview();
  });
  sampleInput.addEventListener("input", () => {
    sampleQuery = sampleInput.value ?? "";
    updatePreview();
  });

  const saveBtn = button(
    "Salvar quicklink",
    () => void handleSave(),
    "primary",
  );
  const cancelBtn = button(
    "Cancelar edição",
    () => {
      resetForm(true);
    },
    "subtle",
  );
  cancelBtn.hidden = true;
  cancelBtn.style.display = "none";

  function clearFormErrors() {
    nameError.clear();
    targetError.clear();
    aliasError.clear();
  }

  function resetForm(focusName = false) {
    editingId = null;
    formHeading.textContent = "Novo quicklink";
    saveBtn.textContent = "Salvar quicklink";
    cancelBtn.hidden = true;
    cancelBtn.style.display = "none";
    nameInput.value = "";
    kindSelect.value = "url";
    targetInput.value = "";
    targetInput.setAttribute("placeholder", targetPlaceholder("url"));
    aliasInput.value = "";
    insertQueryBtn.hidden = false;
    insertQueryBtn.style.display = "";
    clearFormErrors();
    updatePreview();
    if (focusName) nameInput.focus?.();
  }

  function startEdit(ql: Quicklink) {
    editingId = ql.id;
    formHeading.textContent = `Editar quicklink: ${ql.name}`;
    saveBtn.textContent = "Atualizar quicklink";
    cancelBtn.hidden = false;
    cancelBtn.style.display = "";
    nameInput.value = ql.name;
    kindSelect.value = ql.kind;
    targetInput.value = ql.target;
    targetInput.setAttribute("placeholder", targetPlaceholder(ql.kind));
    aliasInput.value = ql.alias ?? "";
    insertQueryBtn.hidden = ql.kind === "folder";
    insertQueryBtn.style.display = ql.kind === "folder" ? "none" : "";
    clearFormErrors();
    updatePreview();
    nameInput.focus?.();
    announce(`Editando quicklink ${ql.name}.`, { politeness: "polite" });
  }

  async function handleSave() {
    clearFormErrors();
    const kind = (kindSelect.value as QuicklinkKind) || "url";
    const draft = {
      id: editingId,
      name: (nameInput.value ?? "").trim(),
      target: (targetInput.value ?? "").trim(),
      kind,
      alias: (aliasInput.value ?? "").trim() || null,
      icon: defaultQuicklinkIcon(kind),
    };

    const validation = validateQuicklinkDraft(draft);
    if (!validation.valid) {
      const msg = validation.error ?? "Verifique os campos do quicklink.";
      if (validation.field === "name") {
        nameError.show(msg, {
          controls: nameInput,
          focusFirst: true,
          clearOnInput: true,
        });
      } else if (validation.field === "alias") {
        aliasError.show(msg, {
          controls: aliasInput,
          focusFirst: true,
          clearOnInput: true,
        });
      } else {
        targetError.show(msg, {
          controls: targetInput,
          focusFirst: true,
          clearOnInput: true,
        });
      }
      return;
    }

    try {
      const saved = await QuicklinksBridge.save(draft);
      const idx = items.findIndex((item) => item.id === saved.id);
      if (idx >= 0) {
        items[idx] = saved;
      } else {
        items.push(saved);
      }
      const wasEdit = editingId !== null;
      resetForm(false);
      renderList();
      notifyQuicklinksChanged();
      statusSlot.show(
        wasEdit
          ? `Quicklink "${saved.name}" atualizado.`
          : `Quicklink "${saved.name}" salvo.`,
        { politeness: "polite" },
      );
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "Não foi possível salvar o quicklink.";
      statusSlot.show(msg, { politeness: "assertive" });
    }
  }

  const formCard = anchor(
    "quicklinks.editor",
    card(
      h(
        "div",
        { class: "hub-ql-form" },
        formHeading,
        h("div", { class: "hub-ql-field-col" }, nameField.el, nameError.el),
        fieldRow("Tipo", kindSelect),
        fieldRow(
          "Destino",
          h(
            "div",
            { class: "hub-ql-field-col" },
            h(
              "div",
              { class: "hub-ql-target-row" },
              targetField.el,
              insertQueryBtn,
            ),
            targetError.el,
          ),
        ),
        h("div", { class: "hub-ql-field-col" }, aliasField.el, aliasError.el),
        previewBox,
        h("div", { class: "hub-ql-form-actions" }, saveBtn, cancelBtn),
      ),
    ),
  );

  // Filter bar
  const filterField = textInput("Filtrar quicklinks", {
    placeholder: "Filtrar por nome, apelido ou destino…",
    visuallyHiddenLabel: true,
    onInput: (val) => {
      filterText = val.trim().toLowerCase();
      renderList();
    },
  });
  filterField.input.id = "hub-ql-filter";

  const filterKindSelect = select<"all" | QuicklinkKind>(
    [
      ["all", "Todos os tipos"],
      ["url", "URLs"],
      ["folder", "Pastas"],
      ["deeplink", "Deeplinks"],
    ],
    "all",
    (val) => {
      filterKind = val;
      renderList();
    },
    "Filtrar por tipo de quicklink",
  );
  filterKindSelect.id = "hub-ql-filter-kind";

  const listWrap = h("div", { class: "hub-ql-list" });

  function renderList() {
    redrawPreservingFocus(listWrap, () => {
      clear(listWrap);
      const filtered = items.filter((ql) => {
        if (filterKind !== "all" && ql.kind !== filterKind) return false;
        if (!filterText) return true;
        const hay = `${ql.name} ${ql.alias ?? ""} ${ql.target}`.toLowerCase();
        return hay.includes(filterText);
      });

      if (filtered.length === 0) {
        listWrap.append(
          emptyState(
            items.length === 0
              ? "Nenhum quicklink salvo"
              : "Nenhum quicklink encontrado",
            items.length === 0
              ? "Crie seu primeiro atalho acima para abrir sites, buscas ou pastas do Windows direto pela paleta (!)."
              : "Ajuste o filtro acima para ver outros quicklinks salvos.",
          ),
        );
        return;
      }

      for (const ql of filtered) {
        const iconWrap = h("div", { class: "hub-ql-row-icon" });
        iconWrap.append(icon(ql.icon?.trim() || defaultQuicklinkIcon(ql.kind)));

        const titleLine = h(
          "div",
          { class: "hub-ql-row-title-line" },
          h("span", { class: "hub-ql-row-title", text: ql.name }),
        );
        if (ql.alias) {
          titleLine.append(
            h("span", { class: "hub-palette-alias-badge", text: ql.alias }),
          );
        }
        titleLine.append(
          h("span", {
            class: "hub-palette-alias-badge",
            text: quicklinkKindLabel(ql.kind),
          }),
        );

        const targetLine = h("div", {
          class: "hub-ql-row-target",
          text: ql.target,
        });

        const openBtn = button(
          "Abrir",
          () => {
            void (async () => {
              try {
                const queryArg = hasQueryPlaceholder(ql.target)
                  ? (sampleInput.value ?? "").trim() || DEFAULT_SAMPLE_QUERY
                  : null;
                await QuicklinksBridge.open(ql.id, queryArg);
                statusSlot.show(`Abrindo ${ql.name}.`, {
                  politeness: "polite",
                });
              } catch (err) {
                const msg =
                  err instanceof Error && err.message
                    ? err.message
                    : "Não foi possível abrir o quicklink.";
                statusSlot.show(msg, { politeness: "assertive" });
              }
            })();
          },
          "subtle",
          true,
        );
        setContextualLabel(openBtn, "Abrir", ql.name);

        const copyBtn = button(
          "Copiar",
          () => {
            void (async () => {
              try {
                const ok = await FlowBridge.copy(ql.target);
                if (ok === false) {
                  statusSlot.show("Não foi possível copiar o destino.", {
                    politeness: "assertive",
                  });
                } else {
                  statusSlot.show(`Destino de "${ql.name}" copiado.`, {
                    politeness: "polite",
                  });
                }
              } catch {
                statusSlot.show("Não foi possível copiar o destino.", {
                  politeness: "assertive",
                });
              }
            })();
          },
          "subtle",
          true,
        );
        setContextualLabel(copyBtn, "Copiar destino", ql.name);

        const editBtn = button("Editar", () => startEdit(ql), "subtle", true);
        setContextualLabel(editBtn, "Editar", ql.name);

        const deleteBtn = button(
          "Excluir",
          () => {
            void (async () => {
              try {
                const ok = await QuicklinksBridge.delete(ql.id);
                if (ok) {
                  items = items.filter((item) => item.id !== ql.id);
                  if (editingId === ql.id) resetForm(false);
                  renderList();
                  notifyQuicklinksChanged();
                  statusSlot.show(`Quicklink "${ql.name}" excluído.`, {
                    politeness: "polite",
                  });
                } else {
                  statusSlot.show("Não foi possível excluir o quicklink.", {
                    politeness: "assertive",
                  });
                }
              } catch (err) {
                const msg =
                  err instanceof Error && err.message
                    ? err.message
                    : "Não foi possível excluir o quicklink.";
                statusSlot.show(msg, { politeness: "assertive" });
              }
            })();
          },
          "danger",
          true,
        );
        setContextualLabel(deleteBtn, "Excluir", ql.name);

        const row = h(
          "div",
          { class: "hub-ql-row", "data-quicklink-id": ql.id },
          h(
            "div",
            { class: "hub-ql-row-main" },
            iconWrap,
            h("div", { class: "hub-ql-row-text" }, titleLine, targetLine),
          ),
          h(
            "div",
            { class: "hub-ql-row-actions" },
            openBtn,
            copyBtn,
            editBtn,
            deleteBtn,
          ),
        );
        listWrap.append(row);
      }
    });
  }

  const listCard = card(
    h(
      "div",
      { class: "hub-ql-list-header" },
      sectionHeading("Quicklinks salvos"),
      h("div", { class: "hub-ql-filters" }, filterField.el, filterKindSelect),
    ),
    listWrap,
  );

  const newActionBtn = button(
    "Novo quicklink",
    () => {
      resetForm(true);
    },
    "primary",
  );

  // focus-guard: allow (initial page mount)
  clear(page);
  page.append(
    ctx.hero(
      "quicklinks",
      "Quicklinks",
      "Abra URLs, buscas com {query}, pastas do Windows e deeplinks registrados direto pela paleta de comandos (!).",
      [newActionBtn],
    ),
    h(
      "div",
      { class: "hub-body hub-ql-page" },
      statusSlot.el,
      formCard,
      listCard,
    ),
  );

  if (loadError) {
    statusSlot.show(loadError, { politeness: "assertive" });
  }

  renderList();

  if (navTarget?.quicklinkMode === "edit" && navTarget.quicklinkId) {
    const match = items.find((item) => item.id === navTarget.quicklinkId);
    if (match) startEdit(match);
  } else if (navTarget?.quicklinkMode === "create") {
    resetForm(true);
  }

  ctx.addCleanup?.(() => {
    nameError.clear();
    targetError.clear();
    aliasError.clear();
  });
}
