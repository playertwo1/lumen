// Modal Command Palette for the Lumen Hub (Ctrl+P / Ctrl+K).
// Follows the obsidian/copper editorial dark design system with full keyboard
// accessibility: role="dialog", aria-modal="true", focus trapping (trapFocus),
// focus restoration on close, and screen-reader announcements (announce).

import { ClipboardBridge } from "../core/area-transferencia";
import { Bridge, QuicklinksBridge, TasksBridge } from "../core/bridge";
import { FlowBridge, type FlowPrefs } from "../core/flow";
import { KanbanBridge, type KanbanCard } from "../core/kanban";
import {
  announce,
  fieldErrorSlot,
  statusBanner,
  type FieldErrorSlot,
} from "../core/live-region";
import { resolveQuicklinkTarget } from "../core/quicklinks";
import {
  SHORTCUTS,
  displayKeys,
  effective,
  type Bindings,
} from "../core/shortcuts";
import { t, tn } from "../i18n/runtime";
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
import type { MatchRange } from "./fuzzy";
import type { HubNavigationTarget, PageId } from "./shell";
import { icon } from "./ui";

export interface CommandPaletteOptions {
  index: CommandIndex;
  navigate: (
    page: PageId,
    anchor?: string,
    target?: HubNavigationTarget,
  ) => void;
  setPrefs: (
    change: (p: FlowPrefs) => void,
  ) => Promise<boolean> | Promise<void>;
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
    return node.closest('button, [role="tab"], [role="menuitem"]') !== null;
  }
  while (node) {
    const role = node.getAttribute?.("role");
    if (
      node.tagName?.toUpperCase() === "BUTTON" ||
      role === "tab" ||
      role === "menuitem"
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

function renderHighlightedText(
  el: HTMLElement,
  text: string,
  ranges?: MatchRange[],
): void {
  if (!ranges || ranges.length === 0 || !text) {
    el.textContent = text;
    return;
  }
  let cursor = 0;
  for (const [rawStart, rawEnd] of ranges) {
    const start = Math.max(cursor, Math.min(rawStart, text.length));
    const end = Math.max(start, Math.min(rawEnd, text.length));
    if (start > cursor) {
      el.append(document.createTextNode(text.slice(cursor, start)));
    }
    if (end > start) {
      el.append(
        h("mark", {
          class: "hub-palette-match",
          text: text.slice(start, end),
        }),
      );
    }
    cursor = end;
  }
  if (cursor < text.length) {
    el.append(document.createTextNode(text.slice(cursor)));
  }
}

interface SecondaryAction {
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  run: () => Promise<void> | void;
}

const SCOPE_TABS: {
  id: PaletteScope;
  prefix?: ">" | "#" | "@" | "/" | ":" | "!";
  label: () => string;
}[] = [
  { id: "all", label: () => t("All") },
  { id: "actions", prefix: ">", label: () => t("Actions") },
  { id: "tasks", prefix: "#", label: () => t("Tasks") },
  { id: "notes", prefix: "@", label: () => t("Annotations") },
  { id: "snippets", prefix: "/", label: () => t("Snippets") },
  { id: "clipboard", prefix: ":", label: () => t("Clipboard short") },
  { id: "quicklinks", prefix: "!", label: () => "Quicklinks" },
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
  let modalEl: HTMLElement | null = null;
  let inputEl: HTMLInputElement | null = null;
  let clearBtnEl: HTMLButtonElement | null = null;
  let resultsEl: HTMLElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let footerActionsBtnEl: HTMLButtonElement | null = null;
  let footerTabHintEl: HTMLElement | null = null;
  let argBadgeEl: HTMLElement | null = null;
  let argLabelEl: HTMLElement | null = null;
  let argPreviewWrapEl: HTMLElement | null = null;
  let argPreviewTextEl: HTMLElement | null = null;
  let argErrorSlot: FieldErrorSlot | null = null;
  let activeQuicklinkPrompt: PaletteItem | null = null;
  let suppressNextEscapeClose = false;
  let savedSearchQuery = "";
  let actionsPopoverEl: HTMLElement | null = null;
  let actionsMenuItems: HTMLButtonElement[] = [];
  let actionsActiveIndex = 0;
  let actionsOpen = false;
  let actionsItemId: string | null = null;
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
          : tn("{count} result found", "{count} results found", count);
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
      const isActive = scopeId === effectiveScope;
      btn.classList.toggle("active", isActive);
      if (isActive) {
        btn.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      }
    }
  }

  function updateSelection() {
    for (let i = 0; i < renderedRows.length; i++) {
      const isSelected = i === selectedIndex;
      const row = renderedRows[i].el;
      row.classList.toggle("active", isSelected);
      const kbd = row.querySelector(".hub-palette-enter") as HTMLElement | null;
      if (kbd) kbd.style.display = isSelected ? "" : "none";
      const actBtn = row.querySelector(
        ".hub-palette-row-actions-btn",
      ) as HTMLElement | null;
      if (actBtn) actBtn.style.display = isSelected ? "" : "none";
    }
    const activeRow = renderedRows[selectedIndex]?.el ?? null;
    const activeItem = renderedRows[selectedIndex]?.item ?? null;
    listboxHandle?.setActiveOption(activeRow);
    if (footerActionsBtnEl) {
      footerActionsBtnEl.disabled =
        !activeRow || activeQuicklinkPrompt !== null;
    }
    if (footerTabHintEl) {
      const showTabHint =
        activeQuicklinkPrompt === null &&
        activeItem?.kind === "quicklink" &&
        activeItem.hasQueryPlaceholder === true;
      footerTabHintEl.style.display = showTabHint ? "" : "none";
    }
  }

  function moveSelection(nextIndex: number) {
    if (renderedRows.length === 0) return;
    selectedIndex = Math.min(renderedRows.length - 1, Math.max(0, nextIndex));
    updateSelection();
    renderedRows[selectedIndex]?.el.scrollIntoView?.({ block: "nearest" });
  }

  async function copyPlainText(text: string) {
    try {
      const ok = await FlowBridge.copy(text);
      if (ok === false) {
        announce(t("Could not copy"), { politeness: "assertive" });
      } else {
        announce(t("Copied"), { politeness: "polite" });
      }
    } catch {
      announce(t("Could not copy"), { politeness: "assertive" });
    }
  }

  function actionHubPage(item: PaletteItem): PageId | null {
    switch (item.actionId) {
      case "new-task":
      case "sync-tasks":
        return "tasks";
      case "start-note":
        return "notes";
      case "open-meu-dia":
        return "kanban";
      case "open-chat":
        return "chat";
      case "open-mail":
        return "mailOverview";
      case "open-shortcuts":
        return "shortcuts";
      case "toggle-dictation":
        return "dictation";
      case "create-quicklink":
        return "quicklinks";
      default:
        return item.page ?? null;
    }
  }

  function getSecondaryActions(item: PaletteItem): SecondaryAction[] {
    const actions: SecondaryAction[] = [];

    if (item.kind === "task") {
      actions.push({
        id: "open-in-tasks",
        label: t("Open in Tasks"),
        icon: "check",
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      actions.push({
        id: "toggle-complete",
        label: item.taskDone ? t("Reopen task") : t("Mark complete"),
        icon: "check",
        run: async () => {
          close();
          if (!item.itemId) return;
          opts.index.recordRecent(item);
          const nextDone = !item.taskDone;
          try {
            await TasksBridge.toggleDone(item.itemId, nextDone);
            opts.index.invalidate();
            announce(nextDone ? t("Task completed") : t("Task reopened"), {
              politeness: "polite",
            });
          } catch {
            announce(t("Could not update task"), { politeness: "assertive" });
          }
        },
      });
    } else if (item.kind === "snippet") {
      actions.push({
        id: "paste-snippet",
        label: "Colar trecho expandido",
        icon: "bolt",
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      actions.push({
        id: "copy-snippet",
        label: "Copiar texto expandido",
        icon: "copy",
        run: async () => {
          close();
          opts.index.recordRecent(item);
          const text = item.snippetText ?? "";
          try {
            const res = await FlowBridge.expandSnippet(text, false);
            if (!res || res.delivery === "failed") {
              announce(t("Could not copy snippet"), {
                politeness: "assertive",
              });
            } else {
              announce(t("Snippet copied to clipboard"), {
                politeness: "polite",
              });
            }
          } catch {
            announce(t("Could not copy snippet"), { politeness: "assertive" });
          }
          opts.index.invalidate();
        },
      });
      actions.push({
        id: "edit-in-snippets",
        label: t("Edit in Snippets"),
        icon: "pencil",
        run: () => {
          close();
          opts.index.recordRecent(item);
          opts.navigate("snippets");
          announce(t("Edit in Snippets"), { politeness: "polite" });
        },
      });
    } else if (item.kind === "board-card") {
      if (item.boardCardKind === "sessao") {
        actions.push({
          id: "resume-session",
          label: t("Resume session"),
          icon: "terminal",
          shortcut: "Enter",
          run: () => executeItem(item),
        });
        actions.push({
          id: "open-on-board",
          label: t("Open on Board"),
          icon: "columns",
          run: () => {
            close();
            opts.index.recordRecent(item);
            opts.navigate("kanban", undefined, { cardId: item.itemId });
            announce(t("Open on Board"), { politeness: "polite" });
          },
        });
      } else {
        actions.push({
          id: "open-on-board",
          label: t("Open on Board"),
          icon: "columns",
          shortcut: "Enter",
          run: () => executeItem(item),
        });
        actions.push({
          id: "copy-title",
          label: t("Copy title"),
          icon: "copy",
          run: async () => {
            close();
            await copyPlainText(item.title);
          },
        });
      }
    } else if (item.kind === "note") {
      actions.push({
        id: "open-in-notes",
        label: t("Open in Notes"),
        icon: "record",
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      actions.push({
        id: "copy-title",
        label: t("Copy title"),
        icon: "copy",
        run: async () => {
          close();
          await copyPlainText(item.title);
        },
      });
    } else if (item.kind === "session") {
      actions.push({
        id: "open-in-insights",
        label: t("Open in Insights"),
        icon: "terminal",
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      actions.push({
        id: "copy-project",
        label: t("Copy project name"),
        icon: "copy",
        run: async () => {
          close();
          await copyPlainText(item.title);
        },
      });
    } else if (item.kind === "quicklink") {
      actions.push({
        id: "open-quicklink",
        label: item.hasQueryPlaceholder ? "Abrir com busca" : "Abrir",
        icon: item.icon,
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      if (item.quicklinkTarget) {
        const target = item.quicklinkTarget;
        actions.push({
          id: "copy-quicklink-target",
          label: "Copiar destino",
          icon: "copy",
          run: async () => {
            close();
            await copyPlainText(target);
          },
        });
      }
      if (item.quicklinkId) {
        const quicklinkId = item.quicklinkId;
        actions.push({
          id: "edit-quicklink",
          label: "Editar quicklink",
          icon: "pencil",
          run: () => {
            close();
            opts.navigate("quicklinks", undefined, {
              quicklinkId,
              quicklinkMode: "edit",
            });
            announce("Editar quicklink", { politeness: "polite" });
          },
        });
        actions.push({
          id: "delete-quicklink",
          label: "Excluir quicklink",
          icon: "trash",
          run: async () => {
            closeActionsMenu(true);
            try {
              const deleted = await QuicklinksBridge.delete(quicklinkId);
              if (deleted) {
                opts.index.resetFrecency(item.id);
                opts.index.invalidate();
                await opts.index.ensureLoaded();
                if (opened) {
                  renderResults(false);
                }
                announce("Quicklink excluído.", { politeness: "polite" });
              } else {
                announce("Não foi possível excluir o quicklink.", {
                  politeness: "assertive",
                });
              }
            } catch (err) {
              const msg =
                err instanceof Error && err.message
                  ? err.message
                  : "Não foi possível excluir o quicklink.";
              announce(msg, { politeness: "assertive" });
            }
          },
        });
      }
    } else if (item.kind === "github-repo") {
      actions.push({
        id: "open-github-repo",
        label: t("Open on GitHub"),
        icon: "link",
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      if (item.url) {
        const repoUrl = item.url;
        actions.push({
          id: "copy-repo-url",
          label: "Copiar link",
          icon: "copy",
          run: async () => {
            close();
            await copyPlainText(repoUrl);
          },
        });
      }
    } else if (item.kind === "calculator") {
      actions.push({
        id: "copy-result",
        label: t("Copy result"),
        icon: "copy",
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      if (item.expression) {
        const equation = `${item.expression} = ${item.copyValue ?? item.title}`;
        actions.push({
          id: "copy-equation",
          label: t("Copy equation"),
          icon: "copy",
          run: async () => {
            close();
            await copyPlainText(equation);
          },
        });
      }
    } else if (item.kind === "action") {
      actions.push({
        id: "run-action",
        label: item.title,
        icon: item.icon,
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      const hubPage = actionHubPage(item);
      if (hubPage) {
        actions.push({
          id: "open-in-hub",
          label: t("Open in Hub"),
          icon: "grid",
          run: () => {
            close();
            opts.navigate(hubPage);
            announce(t("Open in Hub"), { politeness: "polite" });
          },
        });
      }
    } else {
      actions.push({
        id: "open-in-hub",
        label: t("Open in Hub"),
        icon: item.icon,
        shortcut: "Enter",
        run: () => executeItem(item),
      });
      actions.push({
        id: "copy-title",
        label: t("Copy title"),
        icon: "copy",
        run: async () => {
          close();
          await copyPlainText(item.title);
        },
      });
    }

    const frecencyId =
      item.id === "action.new-task-query" ? "action.new-task" : item.id;
    if (opts.index.hasFrecency(frecencyId)) {
      actions.push({
        id: "reset-frecency",
        label: t("Reset frecency"),
        icon: "undo",
        run: () => {
          opts.index.resetFrecency(frecencyId);
          closeActionsMenu(true);
          renderResults(false);
          announce(t("Frecency reset"), { politeness: "polite" });
        },
      });
    }

    return actions;
  }

  function updateActionsSelection() {
    for (let i = 0; i < actionsMenuItems.length; i++) {
      const isSelected = i === actionsActiveIndex;
      actionsMenuItems[i].classList.toggle("active", isSelected);
      actionsMenuItems[i].setAttribute("tabindex", isSelected ? "0" : "-1");
    }
    actionsMenuItems[actionsActiveIndex]?.focus?.();
  }

  function closeActionsMenu(restoreInputFocus: boolean) {
    if (!actionsOpen) return;
    actionsOpen = false;
    actionsItemId = null;
    actionsPopoverEl?.remove();
    actionsPopoverEl = null;
    actionsMenuItems = [];
    actionsActiveIndex = 0;
    footerActionsBtnEl?.setAttribute("aria-expanded", "false");
    if (restoreInputFocus && opened) {
      inputEl?.focus?.();
    }
  }

  function openActionsMenu(item?: PaletteItem) {
    const targetItem = item ?? renderedRows[selectedIndex]?.item;
    if (!targetItem || !modalEl) return;

    if (actionsOpen) {
      closeActionsMenu(true);
      return;
    }

    const actions = getSecondaryActions(targetItem);
    if (actions.length === 0) return;

    actionsOpen = true;
    actionsItemId = targetItem.id;
    actionsActiveIndex = 0;
    actionsMenuItems = [];

    const header = h("div", {
      class: "hub-palette-actions-header",
      text: t("Actions"),
    });
    const list = h("div", {
      class: "hub-palette-actions-list",
      role: "menu",
      "aria-label": t("Actions menu"),
    });

    actions.forEach((act, idx) => {
      const btn = h("button", {
        type: "button",
        class:
          idx === 0
            ? "hub-palette-action-item active"
            : "hub-palette-action-item",
        role: "menuitem",
        tabindex: idx === 0 ? "0" : "-1",
        "data-action-id": act.id,
      }) as HTMLButtonElement;

      const left = h("span", { class: "hub-palette-action-left" });
      left.append(icon(act.icon), h("span", { text: act.label }));
      btn.append(left);

      if (act.shortcut) {
        btn.append(
          h("kbd", { class: "hub-palette-action-kbd", text: act.shortcut }),
        );
      }

      btn.addEventListener("mouseenter", () => {
        actionsActiveIndex = idx;
        updateActionsSelection();
      });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void act.run();
      });

      actionsMenuItems.push(btn);
      list.append(btn);
    });

    const popover = h(
      "div",
      {
        class: "hub-palette-actions-popover",
      },
      header,
      list,
    );

    popover.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        actionsActiveIndex = (actionsActiveIndex + 1) % actionsMenuItems.length;
        updateActionsSelection();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        actionsActiveIndex =
          (actionsActiveIndex - 1 + actionsMenuItems.length) %
          actionsMenuItems.length;
        updateActionsSelection();
      } else if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        actionsActiveIndex = 0;
        updateActionsSelection();
      } else if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        actionsActiveIndex = actionsMenuItems.length - 1;
        updateActionsSelection();
      } else if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        actionsActiveIndex = e.shiftKey
          ? (actionsActiveIndex - 1 + actionsMenuItems.length) %
            actionsMenuItems.length
          : (actionsActiveIndex + 1) % actionsMenuItems.length;
        updateActionsSelection();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        const chosen = actions[actionsActiveIndex];
        if (chosen) void chosen.run();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeActionsMenu(true);
      }
    });

    actionsPopoverEl = popover;
    modalEl.append(popover);
    footerActionsBtnEl?.setAttribute("aria-expanded", "true");
    actionsMenuItems[0]?.focus?.();
  }

  function updateQuicklinkPreview() {
    if (!activeQuicklinkPrompt || !argPreviewTextEl || !inputEl) return;
    const rawTarget = activeQuicklinkPrompt.quicklinkTarget ?? "";
    const queryVal = (inputEl.value ?? "").trim();
    const preview = queryVal
      ? resolveQuicklinkTarget(rawTarget, queryVal)
      : rawTarget;
    argPreviewTextEl.textContent = `Abre ${preview}`;
  }

  function enterQuicklinkPrompt(item: PaletteItem) {
    if (!inputEl) return;
    closeActionsMenu(false);
    savedSearchQuery = inputEl.value ?? "";
    activeQuicklinkPrompt = item;
    argErrorSlot?.clear();

    if (argBadgeEl) {
      argBadgeEl.textContent = item.title;
      argBadgeEl.hidden = false;
      argBadgeEl.style.display = "";
    }
    if (argLabelEl) {
      argLabelEl.hidden = false;
      argLabelEl.style.display = "";
    }
    if (argPreviewWrapEl) {
      argPreviewWrapEl.hidden = false;
      argPreviewWrapEl.style.display = "";
    }

    inputEl.value = "";
    inputEl.setAttribute("placeholder", `Digite o termo para ${item.title}`);
    inputEl.setAttribute("aria-label", `Termo de busca para ${item.title}`);
    if (clearBtnEl) clearBtnEl.style.display = "none";
    if (footerActionsBtnEl) footerActionsBtnEl.disabled = true;
    if (footerTabHintEl) footerTabHintEl.style.display = "none";

    updateQuicklinkPreview();
    inputEl.focus?.();
    announce(
      `Modo de busca: ${item.title}. Digite o termo e pressione Enter.`,
      { politeness: "polite" },
    );
  }

  function exitQuicklinkPrompt(restoreFocus = true) {
    if (!activeQuicklinkPrompt) return;
    activeQuicklinkPrompt = null;
    argErrorSlot?.clear();

    if (argBadgeEl) {
      argBadgeEl.textContent = "";
      argBadgeEl.hidden = true;
      argBadgeEl.style.display = "none";
    }
    if (argLabelEl) {
      argLabelEl.hidden = true;
      argLabelEl.style.display = "none";
    }
    if (argPreviewWrapEl) {
      argPreviewWrapEl.hidden = true;
      argPreviewWrapEl.style.display = "none";
    }
    if (argPreviewTextEl) {
      argPreviewTextEl.textContent = "";
    }

    if (inputEl) {
      inputEl.value = savedSearchQuery;
      const defaultLabel = t("Search commands, tasks, notes and snippets");
      inputEl.setAttribute("placeholder", defaultLabel);
      inputEl.setAttribute("aria-label", defaultLabel);
    }
    savedSearchQuery = "";
    renderResults(false);
    if (restoreFocus && opened) {
      inputEl?.focus?.();
      announce("Voltando para a busca da paleta.", { politeness: "polite" });
    }
  }

  async function launchQuicklink(item: PaletteItem, queryArg?: string) {
    if (!item.quicklinkId) return;
    try {
      await QuicklinksBridge.open(item.quicklinkId, queryArg ?? null);
      opts.index.recordRecent(item);
      close();
      announce(`Abrindo ${item.title}.`, { politeness: "polite" });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "Não foi possível abrir este quicklink.";
      if (opened && argErrorSlot && inputEl) {
        argErrorSlot.show(msg, {
          controls: inputEl,
          focusFirst: true,
          clearOnInput: true,
        });
      } else {
        announce(msg, { politeness: "assertive" });
      }
    }
  }

  async function submitQuicklinkPrompt() {
    if (!activeQuicklinkPrompt || !inputEl) return;
    const trimmed = (inputEl.value ?? "").trim();
    if (!trimmed) {
      argErrorSlot?.show("Informe um termo para a busca.", {
        controls: inputEl,
        focusFirst: true,
        clearOnInput: true,
      });
      return;
    }
    argErrorSlot?.clear();
    await launchQuicklink(activeQuicklinkPrompt, trimmed);
  }

  async function executeItem(item: PaletteItem) {
    if (item.kind === "quicklink") {
      if (item.hasQueryPlaceholder) {
        enterQuicklinkPrompt(item);
        return;
      }
      argErrorSlot?.clear();
      await launchQuicklink(item);
      return;
    }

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

    if (item.kind === "github-repo") {
      if (item.url) {
        void Bridge.openUrl(item.url);
      }
      return;
    }

    if (item.kind === "dictionary") {
      opts.navigate("dictionary");
      return;
    }

    if (item.kind === "calculator") {
      await copyPlainText(item.copyValue ?? item.title);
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
        const res = await FlowBridge.expandSnippet(text, true);
        if (!res || res.delivery === "failed") {
          const ok = await FlowBridge.copy(res?.text ?? text);
          if (ok === false) {
            announce(t("Could not copy snippet"), { politeness: "assertive" });
          } else {
            announce(t("Snippet copied to clipboard"), {
              politeness: "polite",
            });
          }
        } else if (res.delivery === "pasted") {
          announce("Trecho expandido e colado", { politeness: "polite" });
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
          void Bridge.triggerShortcut("openChat");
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
          try {
            const saved = await opts.setPrefs((p) => {
              p.enabled = nextEnabled;
            });
            if (saved !== false) {
              announce(
                nextEnabled ? t("Dictation enabled") : t("Dictation disabled"),
                { politeness: "polite" },
              );
            } else {
              announce("Não foi possível alterar o ditado. Tente novamente.", {
                politeness: "assertive",
              });
            }
          } catch {
            announce("Não foi possível alterar o ditado. Tente novamente.", {
              politeness: "assertive",
            });
          }
          break;
        }
        case "open-onboarding": {
          opts.navigate("onboarding");
          break;
        }
        case "create-quicklink": {
          opts.navigate("quicklinks", undefined, { quicklinkMode: "create" });
          break;
        }
      }
    }
  }

  function renderResults(announceCount = false, preserveSelection = false) {
    if (!resultsEl || !inputEl) return;
    const prevSelectedId =
      preserveSelection && (selectedIndex > 0 || actionsOpen)
        ? (renderedRows[selectedIndex]?.item.id ?? null)
        : null;
    const prevActionsItemId =
      preserveSelection && actionsOpen ? actionsItemId : null;
    if (!preserveSelection) {
      closeActionsMenu(false);
    }
    const rawQuery = inputEl.value ?? "";
    if (clearBtnEl) {
      clearBtnEl.style.display = rawQuery.length > 0 ? "" : "none";
    }

    const parsed = parsePaletteQuery(rawQuery, activeScope);
    updateTabStates(parsed.effectiveScope);

    const groups = opts.index.query(rawQuery, activeScope);
    clear(resultsEl);
    renderedRows = [];

    // Visually deduplicate items already surfaced in the Top Hits group.
    const topHitIds = new Set<string>();
    const topGroup = groups.find((g) => g.id === "top-hits");
    if (topGroup) {
      for (const item of topGroup.items) {
        topHitIds.add(item.id);
      }
    }

    const visibleGroups = groups
      .map((group) =>
        group.id === "top-hits" || topHitIds.size === 0
          ? group
          : {
              ...group,
              items: group.items.filter((item) => !topHitIds.has(item.id)),
            },
      )
      .filter((group) => group.items.length > 0);

    if (visibleGroups.length === 0) {
      if (actionsOpen) {
        closeActionsMenu(true);
      }
      selectedIndex = -1;
      resultsEl.hidden = true;
      resultsEl.style.display = "none";
      if (emptyEl) {
        emptyEl.textContent = t("No results found");
        emptyEl.hidden = false;
        emptyEl.style.display = "";
      }
      if (footerActionsBtnEl) footerActionsBtnEl.disabled = true;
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

    visibleGroups.forEach((group, groupIndex) => {
      const groupTitleId = `hub-palette-group-${groupIndex}`;
      const groupEl = h(
        "div",
        {
          class:
            group.id === "top-hits"
              ? "hub-palette-group hub-palette-group-top-hits"
              : group.id === "calculator"
                ? "hub-palette-group hub-palette-group-calculator"
                : "hub-palette-group",
          role: "group",
          "aria-labelledby": groupTitleId,
          "data-group-id": group.id,
        },
        h("div", {
          class: "hub-palette-group-title",
          id: groupTitleId,
          text: group.title,
        }),
      );

      for (const item of group.items) {
        const rowIndex = renderedRows.length;
        const isCalculator = item.kind === "calculator";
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
        });
        renderHighlightedText(
          titleEl,
          isCalculator ? (item.expression ?? item.title) : item.title,
          item.titleHighlights,
        );

        const titleLine =
          item.kind === "quicklink" && item.quicklinkAlias
            ? h(
                "div",
                { class: "hub-palette-row-title-line" },
                titleEl,
                h("span", {
                  class: "hub-palette-alias-badge",
                  text: item.quicklinkAlias,
                }),
              )
            : titleEl;

        const subtitleEl = h("div", {
          class: "hub-palette-row-subtitle",
        });
        renderHighlightedText(
          subtitleEl,
          item.subtitle,
          item.subtitleHighlights,
        );

        const textWrap = h(
          "div",
          { class: "hub-palette-row-text" },
          titleLine,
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
          text:
            item.kind === "clipboard" || isCalculator
              ? t("Enter · Copy")
              : "Enter",
          style: "display:none",
        });

        const rowActionsBtn = h(
          "span",
          {
            class: "hub-palette-row-actions-btn",
            "aria-hidden": "true",
            title: `${t("Actions")} (Alt+Enter)`,
            style: "display:none",
          },
          icon("dots"),
        );
        rowActionsBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          selectedIndex = rowIndex;
          updateSelection();
          openActionsMenu(item);
        });

        const rightMeta = h("div", { class: "hub-palette-row-meta" });
        if (isCalculator) {
          rightMeta.append(
            h("div", {
              class: "hub-palette-calc-value",
              text: item.title,
            }),
          );
        }
        if (item.shortcut) {
          rightMeta.append(
            h("kbd", {
              class: "hub-palette-shortcut",
              text: item.shortcut,
            }),
          );
        }
        if (isCalculator) {
          rightMeta.append(enterKbd, rowActionsBtn);
        } else {
          rightMeta.append(rowActionsBtn, enterKbd);
        }

        const rowEl = h(
          "div",
          {
            class: isCalculator
              ? "hub-palette-row hub-palette-row-calculator"
              : "hub-palette-row",
            role: "option",
            id: `hub-palette-opt-${rowIndex}`,
            "aria-selected": "false",
          },
          leftWrap,
          rightMeta,
        );

        rowEl.addEventListener("mouseenter", () => {
          if (actionsOpen) return;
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
    if (preserveSelection && prevSelectedId !== null) {
      const preservedIdx = renderedRows.findIndex(
        (row) => row.item.id === prevSelectedId,
      );
      selectedIndex = Math.max(preservedIdx, 0);
    } else {
      selectedIndex = 0;
    }
    updateSelection();
    if (preserveSelection && prevActionsItemId !== null) {
      const stillExists = renderedRows.some(
        (row) => row.item.id === prevActionsItemId,
      );
      if (!stillExists) {
        closeActionsMenu(true);
      }
    }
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
      if (activeQuicklinkPrompt) {
        clearBtn.style.display = "none";
        argErrorSlot?.clear();
        updateQuicklinkPreview();
      } else {
        renderResults(true);
      }
      input.focus();
    });

    const escKbd = h("kbd", { class: "hub-palette-kbd", text: "Esc" });

    const argBadge = h("span", {
      class: "hub-palette-arg-badge",
      hidden: true,
      style: "display:none",
    });
    argBadge.hidden = true;
    argBadge.style.display = "none";
    argBadgeEl = argBadge;

    const argLabel = h("span", {
      class: "hub-palette-arg-label",
      "aria-hidden": "true",
      text: "Busca",
      hidden: true,
      style: "display:none",
    });
    argLabel.hidden = true;
    argLabel.style.display = "none";
    argLabelEl = argLabel;

    const inputWrap = h(
      "div",
      { class: "hub-palette-input-wrap" },
      searchIcon,
      argBadge,
      argLabel,
      input,
      clearBtn,
      escKbd,
    );

    const argPreviewText = h("p", { class: "hub-palette-arg-preview-text" });
    argPreviewTextEl = argPreviewText;
    const argPreviewWrap = h(
      "div",
      {
        class: "hub-palette-arg-preview",
        hidden: true,
        style: "display:none",
      },
      argPreviewText,
    );
    argPreviewWrap.hidden = true;
    argPreviewWrap.style.display = "none";
    argPreviewWrapEl = argPreviewWrap;

    argErrorSlot = fieldErrorSlot({
      id: "hub-palette-arg-error",
      class: "hub-palette-arg-error",
      hideWhenEmpty: true,
    });

    const selectScope = (scope: PaletteScope, focusInput: boolean) => {
      if (activeQuicklinkPrompt) {
        exitQuicklinkPrompt(false);
      }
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
      argPreviewWrap,
      argErrorSlot.el,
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
    const footerActionsBtn = h(
      "button",
      {
        type: "button",
        class: "hub-palette-footer-actions-btn",
        tabindex: "-1",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
      },
      h("kbd", { class: "hub-palette-kbd sm", text: "Alt+Enter" }),
      h("span", { text: t("Actions") }),
    ) as HTMLButtonElement;
    footerActionsBtnEl = footerActionsBtn;
    footerActionsBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openActionsMenu();
    });

    const footerTabHint = h(
      "span",
      { class: "hub-palette-hint", style: "display:none" },
      h("kbd", { class: "hub-palette-kbd sm", text: "Tab" }),
      h("span", { text: "Editar busca" }),
    );
    footerTabHintEl = footerTabHint;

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
        footerTabHint,
        footerActionsBtn,
        h(
          "span",
          { class: "hub-palette-hint" },
          h("kbd", { class: "hub-palette-kbd sm", text: "> # @ / : !" }),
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
    modalEl = modal;

    modal.addEventListener("click", (e) => {
      if (
        actionsOpen &&
        actionsPopoverEl &&
        e.target instanceof Node &&
        !actionsPopoverEl.contains(e.target)
      ) {
        closeActionsMenu(true);
      }
    });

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
      if (activeQuicklinkPrompt) {
        if (clearBtnEl) {
          clearBtnEl.style.display =
            (input.value ?? "").length > 0 ? "" : "none";
        }
        argErrorSlot?.clear();
        updateQuicklinkPreview();
        return;
      }
      argErrorSlot?.clear();
      renderResults(true);
    });

    scrim.addEventListener("keydown", (e) => {
      if (actionsOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation?.();
          closeActionsMenu(true);
        }
        return;
      }

      if (activeQuicklinkPrompt) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation?.();
          suppressNextEscapeClose = true;
          exitQuicklinkPrompt(true);
        } else if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey) {
          if (isButtonOrTabTarget(e.target)) return;
          e.preventDefault();
          e.stopPropagation();
          void submitQuicklinkPrompt();
        }
        return;
      }

      if (
        e.key === "Tab" &&
        !e.shiftKey &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.target === input || document.activeElement === input)
      ) {
        const active = renderedRows[selectedIndex];
        if (
          active?.item.kind === "quicklink" &&
          active.item.hasQueryPlaceholder
        ) {
          e.preventDefault();
          e.stopPropagation();
          enterQuicklinkPrompt(active.item);
          return;
        }
      }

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
      } else if (e.key === "Enter" && (e.altKey || e.ctrlKey || e.metaKey)) {
        if (isButtonOrTabTarget(e.target)) return;
        const active = renderedRows[selectedIndex];
        if (active) {
          e.preventDefault();
          e.stopPropagation();
          openActionsMenu(active.item);
        }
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
      onEscape: () => {
        if (suppressNextEscapeClose) {
          suppressNextEscapeClose = false;
          return;
        }
        if (actionsOpen) {
          closeActionsMenu(true);
        } else if (activeQuicklinkPrompt) {
          exitQuicklinkPrompt(true);
        } else {
          close();
        }
      },
      autoFocus: true,
    });

    // Load local records asynchronously on demand without blocking typing or stealing focus.
    void opts.index.ensureLoaded().then((updated) => {
      if (opened && updated) {
        renderResults(false, true);
      }
    });
  }

  function close() {
    if (!opened) return;
    closeActionsMenu(false);
    activeQuicklinkPrompt = null;
    savedSearchQuery = "";
    argErrorSlot?.clear();
    argErrorSlot = null;
    opened = false;
    clearAnnounceTimer();
    untrap?.();
    untrap = null;
    listboxHandle?.destroy();
    listboxHandle = null;
    tablistHandle = null;
    scrimEl?.remove();
    scrimEl = null;
    modalEl = null;
    inputEl = null;
    clearBtnEl = null;
    resultsEl = null;
    emptyEl = null;
    footerActionsBtnEl = null;
    footerTabHintEl = null;
    argBadgeEl = null;
    argLabelEl = null;
    argPreviewWrapEl = null;
    argPreviewTextEl = null;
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
            renderResults(false, true);
          }
        });
      }
    },
    destroy() {
      close();
    },
  };
}
