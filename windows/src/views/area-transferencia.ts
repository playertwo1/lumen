// "Área de transferência" (o histórico dos últimos 50 itens copiados) e o cartão "Copiar texto da tela".
// Busca no texto completo pelo backend, navegação por teclado (↑↓, Enter cola com segurança, Shift+Enter copia,
// Ctrl+P fixa, Delete apaga, Espaço abre prévia completa, Esc limpa/fecha) e limpeza que preserva fixados.
// Textos só em português (o Lumen é pt-BR).

import { wireListbox, wireToolbar } from "./a11y";
import { h, svg, clear, scrollableRegion } from "./dom";
import { ICONS } from "./icons";
import { Bridge, onEvent } from "../core/bridge";
import {
  CLIPBOARD_CLOSE_HINT,
  CLIPBOARD_FILTER_TABS,
  CLIPBOARD_FOOTER_HINTS,
  CLIPBOARD_KIND_FILES,
  CLIPBOARD_RETENTION_OPTIONS,
  ClipboardBridge,
  clipboardKeyCommand,
  detalhe,
  normalizeAppId,
  resumoArquivos,
  umaLinha,
  type ClipboardFilterTabId,
  type ClipboardItem,
  type ClipboardItemDetail,
  type ClipboardPrefs,
  type ClipboardSearchResult,
} from "../core/area-transferencia";
import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import type { ViewActions, ViewHost } from "./views";

/** Reler a lista a cada tanto enquanto ela está na tela (um IPC barato; nada roda com a ilha escondida). */
const REFRESH_MS = 1500;
/** O botão de confirmar limpeza volta ao normal depois disso. */
const CONFIRM_MS = 4000;
/** Janela em que o banner de desfazer exclusão permanece visível (espelha UNDO_WINDOW_MS no Rust). */
const UNDO_BANNER_MS = 8000;
/** Atraso curto para não disparar um IPC a cada tecla digitada rápido. */
const SEARCH_DEBOUNCE_MS = 90;

const FILTER_TABS = CLIPBOARD_FILTER_TABS;
type FilterTabId = ClipboardFilterTabId;

function kbdHint(keys: string, label: string): HTMLElement {
  return h(
    "span",
    { class: "cb-hint" },
    h("kbd", { class: "cb-kbd", text: keys }),
    h("span", { text: label }),
  );
}

export function buildClipboardView(actions: ViewActions): ViewHost {
  const title = h("b", { class: "cb-title", text: "Área de transferência" });
  const count = h("span", { class: "cb-count" });
  const note = liveBannerSlot({ tag: "span", class: "cb-note" });
  // Primeiro botão do cartão: mantém texto acessível já na primeira renderização.
  const toggle = h("button", {
    type: "button",
    class: "btn secondary cb-btn",
    text: "Pausar histórico",
  }) as HTMLButtonElement;
  const settingsBtn = h("button", {
    type: "button",
    class: "btn secondary cb-btn cb-settings-btn",
    text: "Ajustes",
    "aria-expanded": "false",
  }) as HTMLButtonElement;
  const clearBtn = h("button", {
    type: "button",
    class: "btn secondary cb-btn",
    text: "Limpar histórico",
  }) as HTMLButtonElement;
  const clearAllBtn = h("button", {
    type: "button",
    class: "btn secondary cb-btn cb-btn-danger",
    text: "Apagar fixados também",
  }) as HTMLButtonElement;
  clearAllBtn.style.display = "none";

  const head = h(
    "div",
    { class: "cb-head" },
    title,
    count,
    note.el,
    h("span", { class: "cb-spacer" }),
    toggle,
    settingsBtn,
    clearBtn,
    clearAllBtn,
  );

  const searchInput = h("input", {
    type: "text",
    value: "",
    class: "cb-search-input",
    placeholder: "Buscar no histórico...",
    "aria-label": "Buscar no histórico",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const searchWrap = h(
    "div",
    { class: "cb-search-wrap" },
    h(
      "span",
      { class: "cb-search-icon", "aria-hidden": "true" },
      svg(ICONS.magnifier, 13),
    ),
    searchInput,
  );

  const filterButtons = new Map<FilterTabId, HTMLButtonElement>();
  const filterNav = h("nav", {
    class: "cb-filters",
    "aria-label": "Filtros do histórico",
  });
  for (const tab of FILTER_TABS) {
    const btn = h("button", {
      type: "button",
      class: tab.id === "all" ? "cb-filter on" : "cb-filter",
      text: tab.label,
      "aria-pressed": tab.id === "all" ? "true" : "false",
    }) as HTMLButtonElement;
    btn.addEventListener("click", () => {
      if (activeFilter === tab.id) return;
      activeFilter = tab.id;
      syncFilterButtons();
      void refresh(true);
    });
    filterButtons.set(tab.id, btn);
    filterNav.append(btn);
  }

  const toolbar = h("div", { class: "cb-toolbar" }, searchWrap, filterNav);

  // Painel recolhível inline de Ajustes (limite de retenção + apps ignorados)
  const limitButtons = new Map<number, HTMLButtonElement>();
  const limitGroup = h("div", {
    class: "cb-limit-group",
    role: "group",
    "aria-label": "Limite do histórico",
  });
  for (const limit of CLIPBOARD_RETENTION_OPTIONS) {
    const btn = h("button", {
      type: "button",
      class:
        limit === 50 ? "cb-limit-btn hit-target on" : "cb-limit-btn hit-target",
      text: String(limit),
      "aria-pressed": limit === 50 ? "true" : "false",
    }) as HTMLButtonElement;
    btn.addEventListener("click", () => {
      void updateRetentionLimit(limit);
    });
    limitButtons.set(limit, btn);
    limitGroup.append(btn);
  }

  const excludeInput = h("input", {
    type: "text",
    value: "",
    class: "cb-exclude-input",
    placeholder: "Nome do app (ex: keepassxc)",
    "aria-label": "Nome do app para ignorar",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const excludeAddBtn = h("button", {
    type: "button",
    class: "cb-exclude-add",
    text: "Adicionar",
  }) as HTMLButtonElement;
  const chipsContainer = h("div", { class: "cb-chips" });

  const settingsPanel = h(
    "section",
    { class: "cb-settings", "aria-label": "Ajustes da área de transferência" },
    h(
      "div",
      { class: "cb-settings-row" },
      h("span", { class: "cb-settings-label", text: "Limite do histórico" }),
      limitGroup,
    ),
    h("div", { class: "cb-settings-sep" }),
    h(
      "div",
      { class: "cb-settings-row" },
      h("span", { class: "cb-settings-label", text: "Apps ignorados" }),
      h("div", { class: "cb-exclude-form" }, excludeInput, excludeAddBtn),
    ),
    chipsContainer,
  );
  settingsPanel.style.display = "none";

  const list = h("div", {
    class: "picker-list cb-list",
    id: "cb-list",
    role: "listbox",
    "aria-label": "Itens da área de transferência",
  });
  const listbox = wireListbox({
    input: searchInput,
    listbox: list,
    id: "cb-list",
    label: "Itens da área de transferência",
    autocomplete: "list",
    expanded: false,
    optionIdPrefix: "cb-opt",
  });

  const statusRegion = h("div", { class: "cb-status-region" });
  statusRegion.hidden = true;
  statusRegion.style.display = "none";

  const activePinBtn = h(
    "button",
    {
      type: "button",
      class: "cb-icon",
      title: "Fixar (Ctrl+P)",
      "aria-label": "Fixar",
      "aria-pressed": "false",
    },
    svg(ICONS.pin, 13),
  ) as HTMLButtonElement;
  const activePlainPasteBtn = h(
    "button",
    {
      type: "button",
      class: "cb-plain-paste-btn",
      title: "Colar sem formatação (Ctrl+Shift+Enter)",
      "aria-label": "Colar sem formatação",
    },
    svg(ICONS.copy, 12),
    h("span", { text: "Colar sem formatação" }),
  ) as HTMLButtonElement;
  const activePreviewBtn = h(
    "button",
    {
      type: "button",
      class: "cb-icon",
      title: "Prévia completa (Espaço)",
      "aria-label": "Prévia completa",
      "aria-pressed": "false",
    },
    svg(ICONS.eye, 13, { stroke: 1.7 }),
  ) as HTMLButtonElement;
  const activeDeleteBtn = h(
    "button",
    {
      type: "button",
      class: "cb-icon cb-icon-del",
      title: "Remover (Delete)",
      "aria-label": "Remover",
    },
    svg(ICONS.trash, 13, { stroke: 1.7 }),
  ) as HTMLButtonElement;

  const activeActions = h(
    "div",
    { class: "cb-active-actions" },
    activePinBtn,
    activePlainPasteBtn,
    activePreviewBtn,
    activeDeleteBtn,
  );
  activeActions.hidden = true;
  activeActions.style.display = "none";
  const activeActionsToolbar = wireToolbar({
    toolbar: activeActions,
    label: "Ações do item selecionado",
    orientation: "horizontal",
    items: [
      activePinBtn,
      activePlainPasteBtn,
      activePreviewBtn,
      activeDeleteBtn,
    ],
  });

  const previewTitle = h("span", {
    class: "cb-preview-title",
    text: "Prévia completa",
  });
  const previewMeta = h("span", { class: "cb-preview-meta" });
  const ignoreAppBtn = h("button", {
    type: "button",
    class: "btn secondary cb-btn cb-ignore-app",
    text: "Ignorar app",
  }) as HTMLButtonElement;
  ignoreAppBtn.style.display = "none";
  const previewClose = h(
    "button",
    {
      type: "button",
      class: "cb-icon cb-preview-close hit-target",
      title: "Fechar prévia (Esc)",
      "aria-label": "Fechar prévia",
    },
    svg(ICONS.xmark, 12),
  ) as HTMLButtonElement;
  const previewBody = scrollableRegion(
    h("div", { class: "cb-preview-body" }),
    "Prévia do item",
  );
  const previewPanel = h(
    "div",
    { class: "cb-preview" },
    h(
      "div",
      { class: "cb-preview-head" },
      previewTitle,
      previewMeta,
      ignoreAppBtn,
      previewClose,
    ),
    previewBody,
  );
  previewPanel.style.display = "none";

  const undoBtn = h("button", {
    type: "button",
    class: "cb-undo-btn",
    text: "Desfazer (Ctrl+Z)",
    "aria-label": "Desfazer remoção",
  }) as HTMLButtonElement;
  const undoBanner = statusBanner(
    {
      class: "cb-undo-banner",
      silent: true,
    },
    h(
      "span",
      { class: "cb-undo-label" },
      svg(ICONS.trash, 12, { stroke: 1.7 }),
      h("span", { text: "Item removido" }),
    ),
    undoBtn,
  );
  undoBanner.hidden = true;
  undoBanner.style.display = "none";

  const footer = h(
    "div",
    { class: "cb-footer" },
    h(
      "div",
      { class: "cb-hints" },
      ...CLIPBOARD_FOOTER_HINTS.map((hint) => kbdHint(hint.keys, hint.label)),
    ),
    kbdHint(CLIPBOARD_CLOSE_HINT.keys, CLIPBOARD_CLOSE_HINT.label),
  );

  const body = h(
    "div",
    { class: "cb-wrap" },
    head,
    toolbar,
    settingsPanel,
    statusRegion,
    list,
    activeActions,
    previewPanel,
    undoBanner,
    footer,
  );
  const card = h("div", { class: "card cb-card" }, body);
  const el = h("div", { class: "view" }, card);

  let data: ClipboardSearchResult | null = null;
  let prefs: ClipboardPrefs = {
    enabled: true,
    maxItems: 50,
    excludedApps: [],
  };
  let prefsLoaded = false;
  let settingsOpen = false;
  let loadError = false;
  let lastRefresh = 0;
  let requestSeq = 0;
  let query = "";
  let activeFilter: FilterTabId = "all";
  let selectedId: number | null = null;
  let previewOpen = false;
  let previewLoading = false;
  let previewDetail: ClipboardItemDetail | null = null;
  let previewImageSrc: string | null = null;
  let previewReqSeq = 0;
  let confirmClear = false;
  let confirmTimer = 0;
  let undoVisible = false;
  let undoTimer = 0;
  let noteTimer = 0;
  let searchTimer = 0;
  const rowEls = new Map<number, HTMLElement>();

  function say(text: string, warn = false) {
    window.clearTimeout(noteTimer);
    if (text) {
      note.show(text, {
        class: warn ? "cb-note cb-note-warn" : "cb-note",
        politeness: warn ? "assertive" : "polite",
        force: true,
      });
      noteTimer = window.setTimeout(() => {
        note.clear();
      }, 2400);
    } else {
      note.clear();
    }
  }

  function currentFilter() {
    return FILTER_TABS.find((t) => t.id === activeFilter) ?? FILTER_TABS[0];
  }

  function syncFilterButtons() {
    for (const tab of FILTER_TABS) {
      const btn = filterButtons.get(tab.id);
      if (!btn) continue;
      const on = tab.id === activeFilter;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function drawSettings() {
    settingsBtn.classList.toggle("on", settingsOpen);
    settingsBtn.setAttribute("aria-expanded", settingsOpen ? "true" : "false");
    settingsPanel.style.display = settingsOpen ? "" : "none";

    for (const [limit, btn] of limitButtons) {
      const on = prefs.maxItems === limit;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }

    clear(chipsContainer);
    for (const app of prefs.excludedApps) {
      const rmBtn = h("button", {
        type: "button",
        class: "cb-chip-rm",
        text: "×",
        "aria-label": `Remover ${app}`,
      }) as HTMLButtonElement;
      rmBtn.addEventListener("click", () => {
        void removeExcludedApp(app);
      });
      chipsContainer.append(
        h("span", { class: "cb-chip" }, h("span", { text: app }), rmBtn),
      );
    }
  }

  async function loadPrefs(force = false) {
    if (prefsLoaded && !force) return;
    const res = await ClipboardBridge.getPrefs();
    if (res) {
      prefs = res;
      prefsLoaded = true;
      drawSettings();
    }
  }

  async function updateRetentionLimit(limit: number) {
    const res = await ClipboardBridge.setPrefs({ maxItems: limit });
    if (res) {
      prefs = res;
      prefsLoaded = true;
      drawSettings();
      say(`Limite: ${res.maxItems} itens`);
      void refresh(true);
    }
  }

  async function addExcludedApp(raw: string, displayLabel?: string) {
    const norm = normalizeAppId(raw);
    if (!norm) return;
    await loadPrefs();
    const next = prefs.excludedApps.includes(norm)
      ? prefs.excludedApps
      : [...prefs.excludedApps, norm];
    const res = await ClipboardBridge.setPrefs({ excludedApps: next });
    if (res) {
      prefs = res;
      prefsLoaded = true;
      drawSettings();
      say(`App ignorado: ${displayLabel || norm}`);
    }
  }

  async function removeExcludedApp(app: string) {
    const next = prefs.excludedApps.filter((a) => a !== app);
    const res = await ClipboardBridge.setPrefs({ excludedApps: next });
    if (res) {
      prefs = res;
      prefsLoaded = true;
      drawSettings();
    }
  }

  function selectedItem(): ClipboardItem | null {
    if (!data || data.items.length === 0) return null;
    if (selectedId != null) {
      const hit = data.items.find((i) => i.id === selectedId);
      if (hit) return hit;
    }
    return data.items[0] ?? null;
  }

  function syncActiveActions() {
    const item = loadError ? null : selectedItem();
    const visible = item !== null;
    const isText = item?.kind === "text";
    activeActions.hidden = !visible;
    activeActions.style.display = visible ? "" : "none";
    activePinBtn.disabled = !visible;
    activePlainPasteBtn.disabled = !isText;
    activePlainPasteBtn.hidden = !isText;
    activePlainPasteBtn.style.display = isText ? "" : "none";
    activePreviewBtn.disabled = !visible;
    activeDeleteBtn.disabled = !visible;
    if (!item) return;

    activePinBtn.classList.toggle("on", item.pinned);
    activePinBtn.title = item.pinned ? "Desafixar (Ctrl+P)" : "Fixar (Ctrl+P)";
    activePinBtn.setAttribute(
      "aria-label",
      item.pinned ? "Desafixar" : "Fixar",
    );
    activePinBtn.setAttribute("aria-pressed", item.pinned ? "true" : "false");

    activePreviewBtn.classList.toggle("on", previewOpen);
    activePreviewBtn.setAttribute(
      "aria-pressed",
      previewOpen ? "true" : "false",
    );
    activeActionsToolbar.sync("horizontal");
  }

  function selectItem(id: number | null, scroll = false) {
    selectedId = id;
    let activeRow: HTMLElement | null = null;
    for (const [rowId, rowEl] of rowEls) {
      const on = rowId === selectedId;
      rowEl.classList.toggle("selected", on);
      if (on) {
        activeRow = rowEl;
        if (scroll) {
          rowEl.scrollIntoView?.({ block: "nearest" });
        }
      }
    }
    listbox.setActiveOption(activeRow);
    syncActiveActions();
    if (previewOpen) {
      void loadPreviewForSelection();
    }
  }

  function moveSelection(delta: 1 | -1) {
    if (!data || data.items.length === 0) return;
    const idx = data.items.findIndex((i) => i.id === selectedId);
    const nextIdx =
      idx < 0
        ? delta > 0
          ? 0
          : data.items.length - 1
        : Math.max(0, Math.min(data.items.length - 1, idx + delta));
    selectItem(data.items[nextIdx].id, true);
  }

  async function loadPreviewForSelection() {
    const item = selectedItem();
    if (!previewOpen || !item) {
      previewPanel.style.display = "none";
      previewPanel.classList.remove("cb-preview-image");
      return;
    }
    previewPanel.style.display = "";
    if (previewDetail && previewDetail.id === item.id) {
      drawPreview();
      return;
    }
    const seq = ++previewReqSeq;
    previewLoading = true;
    previewDetail = null;
    previewImageSrc = null;
    drawPreview();
    const detail = await ClipboardBridge.getItem(item.id);
    if (seq !== previewReqSeq) return;
    let fullImage: string | null = null;
    if (detail && detail.kind === "image") {
      fullImage = await ClipboardBridge.getImage(item.id);
      if (seq !== previewReqSeq) return;
    }
    previewLoading = false;
    previewDetail = detail;
    previewImageSrc = fullImage;
    drawPreview();
  }

  function drawPreview() {
    const item = selectedItem();
    if (!previewOpen || !item) {
      previewPanel.style.display = "none";
      previewPanel.classList.remove("cb-preview-image");
      return;
    }
    previewPanel.style.display = "";
    clear(previewBody);
    ignoreAppBtn.style.display = "none";
    if (previewLoading) {
      previewPanel.classList.toggle("cb-preview-image", item.kind === "image");
      previewMeta.textContent = "";
      previewBody.append(
        h("div", { class: "cb-preview-empty", text: "Carregando prévia..." }),
      );
      return;
    }
    const detail = previewDetail;
    if (!detail) {
      previewPanel.classList.remove("cb-preview-image");
      previewMeta.textContent = "";
      previewBody.append(
        h("div", {
          class: "cb-preview-empty",
          text: "Não consegui carregar o conteúdo completo.",
        }),
      );
      return;
    }
    previewPanel.classList.toggle("cb-preview-image", detail.kind === "image");
    if (detail.sourceApp?.trim()) {
      ignoreAppBtn.style.display = "";
      ignoreAppBtn.title = `Ignorar novas cópias de ${detail.sourceApp}`;
    }
    if (detail.kind === "image") {
      const appPrefix = detail.sourceApp?.trim()
        ? `${detail.sourceApp.trim()} · `
        : "";
      previewMeta.textContent = `${appPrefix}imagem ${detail.width}×${detail.height}`;
      previewBody.append(
        h(
          "div",
          { class: "cb-preview-img-wrap" },
          h("img", {
            class: "cb-preview-img",
            src: previewImageSrc || detail.thumb,
            alt: `Imagem ${detail.width}×${detail.height}`,
          }),
        ),
      );
      return;
    }
    if (detail.kind === CLIPBOARD_KIND_FILES) {
      const files = detail.files ?? [];
      const appPrefix = detail.sourceApp?.trim()
        ? `${detail.sourceApp.trim()} · `
        : "";
      previewMeta.textContent = `${appPrefix}${files.length} ${files.length === 1 ? "arquivo" : "arquivos"}`;
      previewBody.append(
        h("pre", { class: "cb-preview-pre", text: files.join("\n") }),
      );
      return;
    }
    const linesLabel = detail.lines > 1 ? ` · ${detail.lines} linhas` : "";
    const charsLabel = `${detail.chars} ${detail.chars === 1 ? "caractere" : "caracteres"}`;
    const appPrefix = detail.sourceApp?.trim()
      ? `${detail.sourceApp.trim()} · `
      : "";
    previewMeta.textContent = query.trim()
      ? `${query.trim()} · ${appPrefix}${charsLabel}${linesLabel}`
      : `${appPrefix}${charsLabel}${linesLabel}`;
    previewBody.append(
      h("pre", { class: "cb-preview-pre", text: detail.text }),
    );
  }

  function togglePreview(forId?: number) {
    if (forId != null && selectedId !== forId) {
      selectedId = forId;
      previewOpen = true;
      selectItem(forId);
      return;
    }
    if (!selectedItem()) return;
    previewOpen = !previewOpen;
    if (previewOpen) {
      void loadPreviewForSelection();
    } else {
      previewPanel.style.display = "none";
    }
    draw();
  }

  async function pasteItem(item: ClipboardItem, plain = false) {
    const useShift = plain && item.kind === "text";
    const res = await ClipboardBridge.paste(item.id, useShift);
    if (res?.pasted) {
      Sound.play("blip");
      actions.collapse();
      return;
    }
    if (res?.copied) {
      Sound.play("blip");
      say(
        useShift
          ? "Copiado. Cole sem formatação com Ctrl+Shift+V"
          : "Copiado. Cole com Ctrl+V",
      );
      void refresh(true);
      return;
    }
    Sound.play("error");
    say("Não consegui copiar", true);
  }

  async function copyItem(item: ClipboardItem) {
    const ok = await ClipboardBridge.copy(item.id);
    Sound.play(ok ? "blip" : "error");
    say(ok ? "Copiado" : "Não consegui copiar", !ok);
    void refresh(true);
  }

  async function togglePin(item: ClipboardItem) {
    const nextPinned = !item.pinned;
    const ok = await ClipboardBridge.pin(item.id, nextPinned);
    if (!ok) {
      say("Já são 20 itens fixos", true);
      return;
    }
    await refresh(true);
    if (nextPinned && item.kind === "image") {
      const updated = data?.items.find((i) => i.id === item.id);
      if (updated?.pinned && updated.persisted === false) {
        say("Imagem fixada só nesta sessão");
      }
    }
  }

  function hideUndoBanner() {
    window.clearTimeout(undoTimer);
    undoVisible = false;
    undoBanner.hidden = true;
    undoBanner.style.display = "none";
  }

  function showUndoBanner() {
    window.clearTimeout(undoTimer);
    undoVisible = true;
    undoBanner.hidden = false;
    undoBanner.style.display = "";
    undoTimer = window.setTimeout(() => {
      hideUndoBanner();
    }, UNDO_BANNER_MS);
  }

  async function removeItem(item: ClipboardItem) {
    if (previewDetail?.id === item.id) {
      previewDetail = null;
      previewImageSrc = null;
    }
    const ok = await ClipboardBridge.remove(item.id);
    if (ok) {
      showUndoBanner();
    }
    void refresh(true);
  }

  async function undoRemove() {
    hideUndoBanner();
    const ok = await ClipboardBridge.undoDelete();
    if (ok) {
      Sound.play("blip");
      say("Item restaurado");
      void refresh(true);
    } else {
      say("Tempo para desfazer expirou", true);
    }
  }

  async function refresh(force = false) {
    if (!force && Date.now() - lastRefresh < 120) return;
    const seq = ++requestSeq;
    lastRefresh = Date.now();
    const filter = currentFilter();
    const res = await ClipboardBridge.search({
      query,
      kind: filter.kind,
      pinnedOnly: filter.pinnedOnly,
    });
    if (seq !== requestSeq) return;
    if (!res) {
      loadError = true;
      data = null;
      previewPanel.style.display = "none";
      draw();
      return;
    }
    loadError = false;
    data = res;
    if (typeof res.maxItems === "number") {
      prefs.maxItems = res.maxItems;
    }
    if (res.items.length === 0) {
      selectedId = null;
      previewOpen = false;
      previewDetail = null;
    } else if (
      selectedId == null ||
      !res.items.some((i) => i.id === selectedId)
    ) {
      selectedId = res.items[0].id;
    }
    draw();
    if (previewOpen) {
      void loadPreviewForSelection();
    }
  }

  function row(item: ClipboardItem): HTMLElement {
    const isSelected = item.id === selectedId;
    const lead =
      item.kind === "image"
        ? h("img", { class: "cb-thumb", src: item.thumb, alt: "" })
        : item.pinned
          ? h(
              "span",
              { class: "cb-lead pin-lead", "aria-hidden": "true" },
              svg(ICONS.pin, 13),
            )
          : item.kind === CLIPBOARD_KIND_FILES
            ? h(
                "span",
                { class: "cb-lead", "aria-hidden": "true" },
                svg(ICONS.doc, 13),
              )
            : h("span", { class: "cb-lead", "aria-hidden": "true", text: "T" });

    const displayText =
      item.kind === "image"
        ? "Imagem"
        : item.kind === CLIPBOARD_KIND_FILES
          ? resumoArquivos(item.files ?? [])
          : umaLinha(item.snippet || item.preview) || "(só espaços)";

    const main = h(
      "div",
      {
        class: "cb-main",
      },
      lead,
      h(
        "span",
        { class: "cb-text" },
        h("span", { class: "cb-line", text: displayText }),
        h("span", { class: "cb-meta", text: detalhe(item) }),
      ),
    );

    const rowEl = h(
      "div",
      {
        id: `cb-opt-${item.id}`,
        class: `cb-row${item.pinned ? " pinned" : ""}${isSelected ? " selected" : ""}`,
        role: "option",
        "aria-selected": isSelected ? "true" : "false",
        title: "Colar (Enter) · Shift+Enter só copia",
      },
      main,
    );
    rowEl.addEventListener("click", (e) => {
      selectItem(item.id);
      if ((e as MouseEvent).shiftKey) {
        void copyItem(item);
      } else {
        void pasteItem(item);
      }
    });
    rowEls.set(item.id, rowEl);
    return rowEl;
  }

  function draw() {
    clear(list);
    clear(statusRegion);
    rowEls.clear();
    drawSettings();

    if (loadError) {
      count.textContent = "";
      clearBtn.style.display = "none";
      clearAllBtn.style.display = "none";
      const retry = h("button", {
        type: "button",
        class: "btn secondary cb-retry",
        text: "Tentar novamente",
      }) as HTMLButtonElement;
      retry.addEventListener("click", () => void refresh(true));
      statusRegion.append(
        alertBanner(
          { class: "cb-error", dedupeKey: "clipboard-load-error" },
          h("span", {
            class: "cb-error-text",
            text: "Não consegui carregar o histórico da área de transferência.",
          }),
          retry,
        ),
      );
      statusRegion.hidden = false;
      statusRegion.style.display = "";
      list.hidden = true;
      list.style.display = "none";
      listbox.setExpanded(false);
      listbox.setActiveOption(null);
      syncActiveActions();
      return;
    }
    resetBannerDedupe("clipboard-load-error", "assertive");

    if (!data) {
      statusRegion.hidden = true;
      statusRegion.style.display = "none";
      list.hidden = true;
      list.style.display = "none";
      listbox.setExpanded(false);
      listbox.setActiveOption(null);
      syncActiveActions();
      return;
    }

    toggle.textContent = data.enabled ? "Pausar histórico" : "Ligar histórico";
    toggle.title = data.enabled
      ? "Parar de guardar o que você copia"
      : "Voltar a guardar o que você copia";

    const filtered = query.trim().length > 0 || activeFilter !== "all";
    const maxCap = data.maxItems ?? prefs.maxItems;
    count.textContent =
      data.totalItems > 0
        ? filtered
          ? `${data.totalMatches}/${data.totalItems}`
          : `${data.totalItems}/${maxCap}`
        : "";

    const hasUnpinned = data.totalItems > data.pinnedCount;
    const hasAny = data.totalItems > 0;
    clearBtn.style.display = hasAny ? "" : "none";
    clearBtn.textContent = confirmClear
      ? hasUnpinned
        ? "Confirmar limpeza"
        : "Confirmar: apagar tudo"
      : "Limpar histórico";
    clearBtn.title = hasUnpinned
      ? "Apagar itens não fixados (mantém os fixados)"
      : "Apagar todo o histórico";
    clearAllBtn.style.display =
      confirmClear && data.pinnedCount > 0 && hasUnpinned ? "" : "none";

    if (!data.enabled) {
      statusRegion.append(
        statusBanner({
          class: "cb-empty",
          silent: true,
          text: "O histórico está desligado: nada do que você copia é guardado. Use o botão acima para ligar.",
        }),
      );
    }

    if (data.items.length === 0 && data.enabled) {
      statusRegion.append(
        statusBanner({
          class: "cb-empty",
          silent: true,
          text: filtered
            ? "Nenhum item encontrado para essa busca."
            : "Nada por aqui ainda. O que você copiar aparece nesta lista, e senhas de gerenciadores de senha ficam de fora.",
        }),
      );
    }

    const hasStatus = statusRegion.children.length > 0;
    statusRegion.hidden = !hasStatus;
    statusRegion.style.display = hasStatus ? "" : "none";

    if (data.items.length === 0) {
      list.hidden = true;
      list.style.display = "none";
      listbox.setExpanded(false);
      listbox.setActiveOption(null);
    } else {
      list.hidden = false;
      list.style.display = "";
      for (const item of data.items) list.append(row(item));
      listbox.setExpanded(true);
      listbox.setActiveOption(
        selectedId != null ? (rowEls.get(selectedId) ?? null) : null,
      );
    }
    syncActiveActions();
    if (!previewOpen) previewPanel.style.display = "none";
  }

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(
      () => void refresh(true),
      SEARCH_DEBOUNCE_MS,
    );
  });

  activePinBtn.addEventListener("click", () => {
    const item = selectedItem();
    if (item) void togglePin(item);
  });

  activePlainPasteBtn.addEventListener("click", () => {
    const item = selectedItem();
    if (item && item.kind === "text") void pasteItem(item, true);
  });

  activePreviewBtn.addEventListener("click", () => {
    const item = selectedItem();
    if (item) togglePreview(item.id);
  });

  activeDeleteBtn.addEventListener("click", () => {
    const item = selectedItem();
    if (item) void removeItem(item);
  });

  undoBtn.addEventListener("click", () => {
    void undoRemove();
  });

  settingsBtn.addEventListener("click", () => {
    settingsOpen = !settingsOpen;
    drawSettings();
    if (settingsOpen) {
      void loadPrefs(true);
    }
  });

  excludeAddBtn.addEventListener("click", () => {
    const val = excludeInput.value.trim();
    if (!val) return;
    excludeInput.value = "";
    void addExcludedApp(val);
  });

  excludeInput.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const val = excludeInput.value.trim();
      if (!val) return;
      excludeInput.value = "";
      void addExcludedApp(val);
    }
  });

  ignoreAppBtn.addEventListener("click", () => {
    const appName = previewDetail?.sourceApp?.trim();
    if (!appName) return;
    const appId = previewDetail?.sourceAppId?.trim() || appName;
    void addExcludedApp(appId, appName);
  });

  function closePreview(restoreFocus: boolean) {
    previewOpen = false;
    previewPanel.style.display = "none";
    draw();
    if (restoreFocus) {
      searchInput.focus();
    }
  }

  previewClose.addEventListener("click", () => {
    closePreview(true);
  });

  toggle.addEventListener("click", async () => {
    if (!data) return;
    await ClipboardBridge.setEnabled(!data.enabled);
    say(data.enabled ? "Parei de guardar" : "Voltei a guardar");
    void refresh(true);
  });

  clearBtn.addEventListener("click", async () => {
    if (!data) return;
    if (!confirmClear) {
      confirmClear = true;
      window.clearTimeout(confirmTimer);
      confirmTimer = window.setTimeout(() => {
        confirmClear = false;
        draw();
      }, CONFIRM_MS);
      draw();
      return;
    }
    confirmClear = false;
    window.clearTimeout(confirmTimer);
    hideUndoBanner();
    const hasUnpinned = data.totalItems > data.pinnedCount;
    if (hasUnpinned) {
      await ClipboardBridge.clearUnpinned();
      say("Histórico limpo");
    } else {
      await ClipboardBridge.clear();
      say("Tudo apagado");
    }
    void refresh(true);
  });

  clearAllBtn.addEventListener("click", async () => {
    confirmClear = false;
    window.clearTimeout(confirmTimer);
    hideUndoBanner();
    await ClipboardBridge.clear();
    say("Tudo apagado");
    void refresh(true);
  });

  el.addEventListener("keydown", (e: KeyboardEvent) => {
    const inExclude =
      e.target === excludeInput || document.activeElement === excludeInput;
    if (inExclude) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        settingsOpen = false;
        drawSettings();
      }
      return;
    }
    const inSearch =
      e.target === searchInput || document.activeElement === searchInput;
    const target = e.target as HTMLElement | null;
    const active = document.activeElement as HTMLElement | null;
    const inPreview =
      (target != null && previewBody.contains(target)) ||
      (active != null && previewBody.contains(active));
    const cmd = clipboardKeyCommand(e, {
      inSearch,
      searchHasText: (searchInput.value?.length ?? 0) > 0,
      isNonRowButton: target?.tagName === "BUTTON",
      inPreview,
    });
    if (!cmd) return;

    if (cmd.kind === "move") {
      e.preventDefault();
      e.stopPropagation();
      moveSelection(cmd.delta);
      return;
    }
    if (cmd.kind === "escape") {
      e.preventDefault();
      e.stopPropagation();
      const focusInPreview =
        (target != null && previewPanel.contains(target)) ||
        (active != null && previewPanel.contains(active));
      if (focusInPreview && previewOpen) {
        closePreview(true);
      } else if (query.length > 0 || (searchInput.value?.length ?? 0) > 0) {
        query = "";
        searchInput.value = "";
        window.clearTimeout(searchTimer);
        void refresh(true);
      } else if (settingsOpen) {
        settingsOpen = false;
        drawSettings();
      } else if (previewOpen) {
        closePreview(false);
      } else {
        actions.collapse();
      }
      return;
    }

    if (cmd.kind === "undo") {
      if (!undoVisible) return;
      e.preventDefault();
      e.stopPropagation();
      void undoRemove();
      return;
    }

    const item = selectedItem();
    if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    if (cmd.kind === "paste") void pasteItem(item);
    else if (cmd.kind === "pastePlain") {
      if (item.kind === "text") void pasteItem(item, true);
    } else if (cmd.kind === "copy") void copyItem(item);
    else if (cmd.kind === "pin") void togglePin(item);
    else if (cmd.kind === "remove") void removeItem(item);
    else if (cmd.kind === "preview") togglePreview();
  });

  // The Rust side says when something new was copied; only a list on screen is read again.
  void onEvent<null>("clipboard-changed", () => {
    if (State.view === "clipboard" && State.mode === "expanded")
      void refresh(true);
  });

  return {
    el,
    sync() {
      if (Date.now() - lastRefresh > REFRESH_MS) void refresh(true);
    },
    focus() {
      searchInput.focus();
      searchInput.select?.();
    },
  };
}

/** O texto lido da tela: um cartão pequeno, com "Copiar" de novo. */
export function buildOcrView(actions: ViewActions): ViewHost {
  const title = h("b", { class: "cb-title", text: "Texto da tela" });
  const note = liveBannerSlot({ tag: "span", class: "cb-note" });
  const text = scrollableRegion(
    h("div", { class: "ocr-text" }),
    "Texto da tela",
  );
  const copy = h("button", {
    type: "button",
    class: "btn primary",
    text: "Copiar",
  }) as HTMLButtonElement;
  const again = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Ler outra área",
  }) as HTMLButtonElement;
  const close = h("button", {
    type: "button",
    class: "btn secondary",
    text: "Fechar",
  }) as HTMLButtonElement;
  const body = h(
    "div",
    { class: "cb-wrap" },
    h("div", { class: "cb-head" }, title, note.el),
    text,
    h("div", { class: "actions" }, copy, again, close),
  );
  const card = h("div", { class: "card cb-card" }, body);
  const el = h("div", { class: "view" }, card);
  let noteTimer = 0;
  let lastShown: unknown = null;

  copy.addEventListener("click", async () => {
    const shown = State.ocrResult;
    if (!shown?.ok) return;
    const ok = await Bridge.ocrCopy(shown.text);
    Sound.play(ok ? "blip" : "error");
    note.show(ok ? "Copiado" : "Não consegui copiar", {
      class: ok ? "cb-note" : "cb-note cb-note-warn",
      politeness: ok ? "polite" : "assertive",
      force: true,
    });
    window.clearTimeout(noteTimer);
    if (ok) {
      noteTimer = window.setTimeout(() => {
        note.clear();
      }, 1600);
    }
  });
  again.addEventListener("click", () => {
    actions.blip();
    actions.collapse();
    void Bridge.ocrBegin();
  });
  close.addEventListener("click", () => {
    State.ocrResult = null;
    actions.setView("overview");
  });

  return {
    el,
    sync() {
      const shown = State.ocrResult;
      text.textContent = shown ? (shown.ok ? shown.text : shown.error) : "";
      text.classList.toggle("ocr-bad", !!shown && !shown.ok);
      copy.style.display = shown?.ok ? "" : "none";
      // A new reading is already on the clipboard unless ocr.rs reported a copy error.
      if (shown !== lastShown) {
        lastShown = shown;
        window.clearTimeout(noteTimer);
        if (shown?.ok && shown.error) {
          note.show(shown.error, {
            class: "cb-note cb-note-warn",
            politeness: "assertive",
            force: true,
          });
        } else if (shown?.ok) {
          note.show("Já está copiado", {
            class: "cb-note",
            politeness: "polite",
            force: true,
          });
        } else {
          note.clear();
        }
      }
    },
  };
}
