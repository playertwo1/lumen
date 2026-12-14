// Modal Command Palette for the Lumen Hub (Ctrl+P / Ctrl+K).
// Follows the obsidian/copper editorial dark design system with full keyboard
// accessibility: role="dialog", aria-modal="true", focus trapping (trapFocus),
// focus restoration on close, and screen-reader announcements (announce).

import { ClipboardBridge } from "../core/area-transferencia";
import { Bridge, TasksBridge } from "../core/bridge";
import { FlowBridge, type FlowPrefs } from "../core/flow";
import { KanbanBridge, type KanbanCard } from "../core/kanban";
import { announce, statusBanner } from "../core/live-region";
import {
  SHORTCUTS,
  displayKeys,
  effective,
  type Bindings,
} from "../core/shortcuts";
import { t } from "../i18n/i18n";
import {
  trapFocus,
  wireListbox,
  wireTablist,
  type ListboxHandle,
  type TablistHandle,
} from "../views/a11y";
import { clear, h } from "../views/dom";
import {
  parsePaletteQuery,
  type CommandIndex,
  type PaletteItem,
  type PaletteScope,
} from "./command-index";
import type { HubNavigationTarget, PageId } from "./shell";
import { icon } from "./ui";

export interface CommandPaletteOptions {
  index: CommandIndex;
  navigate: (
    page: PageId,
    anchor?: string,
    target?: HubNavigationTarget,
  ) => void;
  setPrefs: (change: (p: FlowPrefs) => void) => Promise<void>;
  getDictationEnabled: () => boolean;
  getShortcutBindings?: () => Bindings | undefined;
  mountTarget?: HTMLElement;
}

export interface CommandPaletteHandle {
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  invalidate(): void;
  destroy(): void;
}

function isButtonOrTabTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const raw = target as Node & {
    closest?: (selector: string) => Element | null;
    tagName?: string;
    getAttribute?: (name: string) => string | null;
    parentElement?: HTMLElement | null;
  };
  let node: HTMLElement | null =
    raw.nodeType === 3 ? raw.parentElement : (raw as unknown as HTMLElement);
  if (node && typeof node.closest === "function") {
    return node.closest('button, [role="tab"]') !== null;
  }
  while (node) {
    if (
      node.tagName?.toUpperCase() === "BUTTON" ||
      node.getAttribute?.("role") === "tab"
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

const SCOPE_TABS: {
  id: PaletteScope;
  prefix?: ">" | "#" | "@" | "/" | ":";
  label: () => string;
}[] = [
  { id: "all", label: () => t("All") },
  { id: "actions", prefix: ">", label: () => t("Actions") },
  { id: "tasks", prefix: "#", label: () => t("Tasks") },
  { id: "notes", prefix: "@", label: () => t("Annotations") },
  { id: "snippets", prefix: "/", label: () => t("Snippets") },
  { id: "clipboard", prefix: ":", label: () => t("Clipboard short") },
];

export function createCommandPalette(
  opts: CommandPaletteOptions,
): CommandPaletteHandle {
  let opened = false;
  let activeScope: PaletteScope = "all";
  let selectedIndex = 0;
  let renderedRows: { item: PaletteItem; el: HTMLElement }[] = [];
  let previousFocus: HTMLElement | null = null;
  let untrap: (() => void) | null = null;
  let scrimEl: HTMLElement | null = null;
  let inputEl: HTMLInputElement | null = null;
  let clearBtnEl: HTMLButtonElement | null = null;
  let resultsEl: HTMLElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let listboxHandle: ListboxHandle | null = null;
  let tablistHandle: TablistHandle<PaletteScope> | null = null;
  let tabButtons = new Map<PaletteScope, HTMLButtonElement>();
  let announceTimer: ReturnType<typeof setTimeout> | null = null;

  function clearAnnounceTimer() {
    if (announceTimer !== null) {
      globalThis.clearTimeout(announceTimer);
      announceTimer = null;
    }
  }

  function scheduleResultAnnouncement(count: number) {
    clearAnnounceTimer();
    const timer = globalThis.setTimeout(() => {
      announceTimer = null;
      if (!opened) return;
      const msg =
        count === 0
          ? t("No results found")
          : count === 1
            ? "1 resultado encontrado"
            : `${count} resultados encontrados`;
      announce(msg, { politeness: "polite" });
    }, 200);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref(): void }).unref();
    }
    announceTimer = timer;
  }

  function updateTabStates(effectiveScope: PaletteScope) {
    tablistHandle?.sync(effectiveScope);
    for (const [scopeId, btn] of tabButtons) {
      btn.classList.toggle("active", scopeId === effectiveScope);
    }
  }

  function updateSelection() {
    for (let i = 0; i < renderedRows.length; i++) {
      const isSelected = i === selectedIndex;
      const row = renderedRows[i].el;
      row.classList.toggle("active", isSelected);
      const kbd = row.querySelector(".hub-palette-enter") as HTMLElement | null;
      if (kbd) kbd.style.display = isSelected ? "" : "none";
    }
    const activeRow = renderedRows[selectedIndex]?.el ?? null;
    listboxHandle?.setActiveOption(activeRow);
  }

  function moveSelection(nextIndex: number) {
    if (renderedRows.length === 0) return;
    selectedIndex = Math.min(renderedRows.length - 1, Math.max(0, nextIndex));
    updateSelection();
    renderedRows[selectedIndex]?.el.scrollIntoView?.({ block: "nearest" });
  }

  async function executeItem(item: PaletteItem) {
    close();
    opts.index.recordRecent(item);

    if (item.kind === "page" && item.page) {
      opts.navigate(item.page);
      return;
    }

    if (item.kind === "setting" && item.page) {
      opts.navigate(item.page, item.anchor);
      return;
    }

    if (item.kind === "task") {
      opts.navigate("tasks", undefined, { taskId: item.itemId });
      return;
    }

    if (item.kind === "note") {
      opts.navigate("notes", undefined, { noteId: item.itemId });
      return;
    }

    if (item.kind === "board-card") {
      if (item.boardCardKind === "sessao" && item.itemId) {
        try {
          const res = await KanbanBridge.openSession({
            id: item.itemId,
          } as KanbanCard);
          if (res.ok) {
            announce(t("Session window opened."), { politeness: "polite" });
            return;
          }
        } catch {
          // Fall back to opening the board page if resuming the session fails.
        }
      }
      opts.navigate("kanban", undefined, { cardId: item.itemId });
      return;
    }

    if (item.kind === "session") {
      opts.navigate("insights");
      return;
    }

    if (item.kind === "dictionary") {
      opts.navigate("dictionary");
      return;
    }

    if (item.kind === "clipboard") {
      if (typeof item.clipboardId === "number") {
        try {
          const ok = await ClipboardBridge.copy(item.clipboardId);
          if (ok) {
            announce(t("Copied to clipboard"), { politeness: "polite" });
          } else {
            announce(t("Could not copy clipboard item"), {
              politeness: "assertive",
            });
          }
        } catch {
          announce(t("Could not copy clipboard item"), {
            politeness: "assertive",
          });
        }
      }
      opts.index.invalidate();
      return;
    }

    if (item.kind === "snippet") {
      const text = item.snippetText ?? "";
      try {
        const ok = await FlowBridge.copy(text);
        if (ok === false) {
          announce(t("Could not copy snippet"), { politeness: "assertive" });
        } else {
          announce(t("Snippet copied to clipboard"), { politeness: "polite" });
        }
      } catch {
        announce(t("Could not copy snippet"), { politeness: "assertive" });
      }
      opts.index.invalidate();
      return;
    }

    if (item.kind === "action") {
      opts.index.invalidate();
      switch (item.actionId) {
        case "new-task": {
          // Safety guardrail: always open the confirmation/capture flow, never auto-save.
          opts.navigate("tasks", undefined, {
            captureText: item.captureText ?? "",
          });
          break;
        }
        case "start-note": {
          try {
            const started = await FlowBridge.startNote();
            opts.navigate("notes");
            if (started !== null) {
              announce(t("Voice note started"), { politeness: "polite" });
            } else {
              announce(t("Could not start voice note"), {
                politeness: "assertive",
              });
            }
          } catch {
            opts.navigate("notes");
            announce(t("Could not start voice note"), {
              politeness: "assertive",
            });
          }
          break;
        }
        case "sync-tasks": {
          try {
            const synced = await TasksBridge.syncNow();
            if (synced !== null) {
              announce(t("Tasks synced"), { politeness: "polite" });
            } else {
              announce(t("Could not sync tasks"), { politeness: "assertive" });
            }
          } catch {
            announce(t("Could not sync tasks"), { politeness: "assertive" });
          }
          break;
        }
        case "open-meu-dia": {
          void Bridge.triggerShortcut("openMeuDia");
          break;
        }
        case "open-clipboard": {
          void Bridge.triggerShortcut("clipboardHistory");
          break;
        }
        case "open-chat": {
          opts.navigate("chat");
          break;
        }
        case "open-mail": {
          // Safety guardrail: open the Mail page only; never send emails automatically.
          opts.navigate("mailOverview");
          break;
        }
        case "open-shortcuts": {
          opts.navigate("shortcuts");
          break;
        }
        case "toggle-dictation": {
          const nextEnabled = !opts.getDictationEnabled();
          await opts.setPrefs((p) => {
            p.enabled = nextEnabled;
          });
          announce(
            nextEnabled ? t("Dictation enabled") : t("Dictation disabled"),
            { politeness: "polite" },
          );
          break;
        }
      }
    }
  }

  function renderResults(announceCount = false) {
    if (!resultsEl || !inputEl) return;
    const rawQuery = inputEl.value ?? "";
    if (clearBtnEl) {
      clearBtnEl.style.display = rawQuery.length > 0 ? "" : "none";
    }

    const parsed = parsePaletteQuery(rawQuery, activeScope);
    updateTabStates(parsed.effectiveScope);

    const groups = opts.index.query(rawQuery, activeScope);
    clear(resultsEl);
    renderedRows = [];

    if (groups.length === 0) {
      selectedIndex = -1;
      resultsEl.hidden = true;
      resultsEl.style.display = "none";
      if (emptyEl) {
        emptyEl.textContent = t("No results found");
        emptyEl.hidden = false;
        emptyEl.style.display = "";
      }
      listboxHandle?.setExpanded(false);
      listboxHandle?.setActiveOption(null);
      if (announceCount) scheduleResultAnnouncement(0);
      return;
    }

    resultsEl.hidden = false;
    resultsEl.style.display = "";
    if (emptyEl) {
      emptyEl.hidden = true;
      emptyEl.style.display = "none";
    }

    groups.forEach((group, groupIndex) => {
      const groupTitleId = `hub-palette-group-${groupIndex}`;
      const groupEl = h(
        "div",
        {
          class: "hub-palette-group",
          role: "group",
          "aria-labelledby": groupTitleId,
        },
        h("div", {
          class: "hub-palette-group-title",
          id: groupTitleId,
          text: group.title,
        }),
      );

      for (const item of group.items) {
        const rowIndex = renderedRows.length;
        const iconBox = item.thumb
          ? h("img", {
              class: "hub-palette-row-thumb",
              src: item.thumb,
              alt: "",
            })
          : (() => {
              const box = h("div", { class: "hub-palette-row-icon" });
              box.append(icon(item.icon));
              return box;
            })();

        const titleEl = h("div", {
          class: item.mono
            ? "hub-palette-row-title mono"
            : "hub-palette-row-title",
          text: item.title,
        });
        const subtitleEl = h("div", {
          class: "hub-palette-row-subtitle",
          text: item.subtitle,
        });
        const textWrap = h(
          "div",
          { class: "hub-palette-row-text" },
          titleEl,
          subtitleEl,
        );
        const leftWrap = h(
          "div",
          { class: "hub-palette-row-main" },
          iconBox,
          textWrap,
        );
        const enterKbd = h("kbd", {
          class: "hub-palette-enter",
          text: item.kind === "clipboard" ? t("Enter · Copy") : "Enter",
          style: "display:none",
        });

        const rightMeta = h("div", { class: "hub-palette-row-meta" });
        if (item.shortcut) {
          rightMeta.append(
            h("kbd", {
              class: "hub-palette-shortcut",
              text: item.shortcut,
            }),
          );
        }
        rightMeta.append(enterKbd);

        const rowEl = h(
          "div",
          {
            class: "hub-palette-row",
            role: "option",
            id: `hub-palette-opt-${rowIndex}`,
            "aria-selected": "false",
          },
          leftWrap,
          rightMeta,
        );

        rowEl.addEventListener("mouseenter", () => {
          selectedIndex = rowIndex;
          updateSelection();
        });
        rowEl.addEventListener("click", () => {
          void executeItem(item);
        });

        renderedRows.push({ item, el: rowEl });
        groupEl.append(rowEl);
      }
      resultsEl?.append(groupEl);
    });

    listboxHandle?.setExpanded(true);
    selectedIndex = 0;
    updateSelection();
    if (announceCount) scheduleResultAnnouncement(renderedRows.length);
  }

  function open() {
    if (opened) return;
    opened = true;
    activeScope = "all";
    previousFocus = (document.activeElement as HTMLElement | null) ?? null;

    const searchIcon = icon("search");
    searchIcon.classList.add("hub-palette-search-icon");

    const input = h("input", {
      type: "text",
      class: "hub-palette-input",
      "aria-label": t("Search commands, tasks, notes and snippets"),
      placeholder: t("Search commands, tasks, notes and snippets"),
      spellcheck: "false",
    }) as HTMLInputElement;
    input.value = "";
    inputEl = input;

    const clearBtn = h(
      "button",
      {
        type: "button",
        class: "hub-palette-clear",
        "aria-label": t("Clear search"),
        title: t("Clear search"),
        style: "display:none",
      },
      icon("x"),
    ) as HTMLButtonElement;
    clearBtnEl = clearBtn;

    clearBtn.addEventListener("click", () => {
      input.value = "";
      renderResults(true);
      input.focus();
    });

    const escKbd = h("kbd", { class: "hub-palette-kbd", text: "Esc" });

    const inputWrap = h(
      "div",
      { class: "hub-palette-input-wrap" },
      searchIcon,
      input,
      clearBtn,
      escKbd,
    );

    const selectScope = (scope: PaletteScope, focusInput: boolean) => {
      activeScope = scope;
      // Strip leading scope prefix if user switches tab explicitly.
      const parsed = parsePaletteQuery(input.value ?? "", activeScope);
      if (parsed.prefix !== null) {
        input.value = parsed.term;
      }
      renderResults(true);
      if (focusInput) {
        input.focus();
      }
    };

    const tabsEl = h("div", {
      class: "hub-palette-tabs",
    });
    tabButtons = new Map();
    const tabItems = SCOPE_TABS.map((tabDef) => {
      const tabId = `hub-palette-tab-${tabDef.id}`;
      const btn = h("button", {
        type: "button",
        class:
          tabDef.id === "all" ? "hub-palette-tab active" : "hub-palette-tab",
      }) as HTMLButtonElement;
      if (tabDef.prefix) {
        btn.append(
          h("span", {
            class: "hub-palette-tab-prefix",
            "aria-hidden": "true",
            text: tabDef.prefix,
          }),
        );
      }
      btn.append(h("span", { text: tabDef.label() }));
      btn.addEventListener("click", () => {
        selectScope(tabDef.id, true);
      });
      tabButtons.set(tabDef.id, btn);
      tabsEl.append(btn);
      return {
        key: tabDef.id,
        tab: btn,
        id: tabId,
      };
    });

    const headerEl = h(
      "div",
      { class: "hub-palette-header" },
      inputWrap,
      tabsEl,
    );

    const results = h("div", {
      class: "hub-palette-results",
      id: "hub-palette-results",
    });
    resultsEl = results;

    const emptyNotice = statusBanner({
      class: "hub-palette-empty",
      silent: true,
      hidden: true,
      style: "display:none",
      text: t("No results found"),
    });
    emptyNotice.hidden = true;
    emptyNotice.style.display = "none";
    emptyEl = emptyNotice;

    const panelEl = h(
      "div",
      {
        class: "hub-palette-panel",
        id: "hub-palette-panel",
      },
      results,
      emptyNotice,
    );

    listboxHandle = wireListbox({
      input,
      listbox: results,
      id: "hub-palette-results",
      label: t("Search results"),
      autocomplete: "list",
      expanded: true,
      optionIdPrefix: "hub-palette-opt",
    });

    tablistHandle = wireTablist({
      tablist: tabsEl,
      panel: panelEl,
      panelId: "hub-palette-panel",
      label: t("Filter results by category"),
      tabs: tabItems,
      active: activeScope,
      onSelect: (scope) => {
        selectScope(scope, false);
      },
    });

    const openPaletteDef = SHORTCUTS.find((d) => d.id === "openPalette");
    const openPaletteBinding = openPaletteDef
      ? effective(openPaletteDef, opts.getShortcutBindings?.())
      : null;
    const globalShortcutText =
      openPaletteBinding?.enabled && openPaletteBinding.keys.trim()
        ? displayKeys(openPaletteBinding.keys)
        : null;

    const footerRight = h("div", { class: "hub-palette-footer-right" });
    if (globalShortcutText) {
      footerRight.append(
        h(
          "span",
          { class: "hub-palette-hint" },
          h("kbd", { class: "hub-palette-kbd sm", text: globalShortcutText }),
          h("span", { text: t("Global") }),
        ),
        h("span", {
          class: "hub-palette-footer-sep",
          "aria-hidden": "true",
          text: "·",
        }),
      );
    }
    footerRight.append(
      h(
        "span",
        { class: "hub-palette-hint" },
        h("kbd", { class: "hub-palette-kbd sm", text: "Esc" }),
        h("span", { text: t("Close") }),
      ),
    );
    const footerEl = h(
      "footer",
      { class: "hub-palette-footer" },
      h(
        "div",
        { class: "hub-palette-footer-hints" },
        h(
          "span",
          { class: "hub-palette-hint" },
          h("kbd", { class: "hub-palette-kbd sm", text: "↑↓" }),
          h("span", { text: t("Navigate") }),
        ),
        h(
          "span",
          { class: "hub-palette-hint" },
          h("kbd", { class: "hub-palette-kbd sm", text: "Enter" }),
          h("span", { text: t("Execute") }),
        ),
        h(
          "span",
          { class: "hub-palette-hint" },
          h("kbd", { class: "hub-palette-kbd sm", text: "> # @ / :" }),
          h("span", { text: t("Filter") }),
        ),
      ),
      footerRight,
    );

    const modal = h(
      "div",
      { class: "hub-palette-modal" },
      headerEl,
      panelEl,
      footerEl,
    );

    const scrim = h(
      "div",
      {
        class: "hub-palette-scrim",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": t("Command palette"),
      },
      modal,
    );
    scrimEl = scrim;

    scrim.addEventListener("click", (e) => {
      if (e.target === scrim) {
        close();
      }
    });

    input.addEventListener("input", () => {
      renderResults(true);
    });

    scrim.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveSelection(selectedIndex + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveSelection(selectedIndex - 1);
      } else if (e.key === "Home") {
        if (
          e.defaultPrevented ||
          e.target === input ||
          document.activeElement === input
        ) {
          return;
        }
        e.preventDefault();
        moveSelection(0);
      } else if (e.key === "End") {
        if (
          e.defaultPrevented ||
          e.target === input ||
          document.activeElement === input
        ) {
          return;
        }
        e.preventDefault();
        moveSelection(renderedRows.length - 1);
      } else if (e.key === "Enter") {
        if (isButtonOrTabTarget(e.target)) return;
        const active = renderedRows[selectedIndex];
        if (active) {
          e.preventDefault();
          void executeItem(active.item);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (
        document.activeElement !== input &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.length === 1 &&
        e.key !== " "
      ) {
        input.focus();
      }
    });

    const mount = opts.mountTarget ?? document.body;
    mount.append(scrim);

    // First frame: render static results synchronously before async local data resolves.
    renderResults(false);

    untrap = trapFocus(scrim, {
      initialFocus: input,
      onEscape: close,
      autoFocus: true,
    });

    // Load local records asynchronously on demand without blocking typing or stealing focus.
    void opts.index.ensureLoaded().then((updated) => {
      if (opened && updated) {
        renderResults(false);
      }
    });
  }

  function close() {
    if (!opened) return;
    opened = false;
    clearAnnounceTimer();
    untrap?.();
    untrap = null;
    listboxHandle?.destroy();
    listboxHandle = null;
    tablistHandle = null;
    scrimEl?.remove();
    scrimEl = null;
    inputEl = null;
    clearBtnEl = null;
    resultsEl = null;
    emptyEl = null;
    renderedRows = [];
    tabButtons.clear();

    const target = previousFocus;
    previousFocus = null;
    if (
      target &&
      typeof target.focus === "function" &&
      target.isConnected !== false
    ) {
      target.focus();
    }
  }

  return {
    open,
    close,
    toggle() {
      if (opened) close();
      else open();
    },
    isOpen: () => opened,
    invalidate() {
      opts.index.invalidate();
      if (opened) {
        void opts.index.ensureLoaded().then((updated) => {
          if (opened && updated) {
            renderResults(false);
          }
        });
      }
    },
    destroy() {
      close();
    },
  };
}
