// Gaveta de histórico de conversas do chat (compacta na ilha e deslizante no painel):
// busca por título ou conteúdo, troca de conversa, nova conversa, renomear e excluir.

import {
  Bridge,
  type ChatPlainTurn,
  type ChatThreadSummary,
} from "../core/bridge";
import { announce, liveBannerSlot } from "../core/live-region";
import { Sound } from "../core/sound";
import { State, type ChatMessage } from "../core/state";
import { userErrorText } from "../core/user-error";
import { redrawPreservingFocus } from "./a11y";
import { h, scrollableRegion, svg } from "./dom";
import { ICONS } from "./icons";

export interface HistoryDrawerOptions {
  /** Verdadeiro no painel grande (gaveta lateral deslizante); falso na ilha (compacta). */
  embedded: boolean;
  /** Bloqueia troca/criação de conversa enquanto há turno em andamento. */
  isBusy: () => boolean;
  /** Chamado quando a gaveta abre ou fecha. */
  onToggle: (open: boolean) => void;
  /** Chamado após carregar, criar ou limpar a conversa ativa. */
  onThreadChanged: () => void;
  /** Devolve o foco ao botão ou campo principal ao fechar. */
  onReturnFocus: () => void;
}

export interface HistoryDrawerHandle {
  el: HTMLElement;
  open: () => void;
  close: (restoreFocus?: boolean) => void;
  sync: () => void;
  handleEscape: () => boolean;
  readonly isOpen: boolean;
}

let restoredMsgId = 1_000_000;
const SEARCH_DEBOUNCE_MS = 150;
let historyTitleSeq = 0;

function toChatMessages(turns: ChatPlainTurn[]): ChatMessage[] {
  return turns.map((turn) => ({
    id: restoredMsgId++,
    role: turn.role === "user" ? "user" : "assistant",
    content: turn.content,
  }));
}

function formatThreadTime(updatedAt: number): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
  const now = Date.now();
  const diffMs = Math.max(0, now - updatedAt);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "agora";
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d`;
  try {
    return new Date(updatedAt).toLocaleDateString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
    });
  } catch {
    return "";
  }
}

export function buildHistoryDrawer(
  opts: HistoryDrawerOptions,
): HistoryDrawerHandle {
  let isOpen = false;
  let threads: ChatThreadSummary[] = [];
  let renamingId: string | null = null;
  let searchSeq = 0;
  let loading = false;
  let searchTimer: number | undefined;

  function cancelPendingSearch() {
    if (searchTimer !== undefined) {
      window.clearTimeout(searchTimer);
      searchTimer = undefined;
    }
  }

  const titleId = `chat-history-title-${++historyTitleSeq}`;
  const titleEl = h("h2", {
    id: titleId,
    class: "chat-history-title",
    text: "Conversas",
  });
  const newBtn = h(
    "button",
    {
      type: "button",
      class: "chat-history-new",
      title: "Nova conversa",
      "aria-label": "Nova conversa",
    },
    svg(ICONS.plus, 11),
    h("span", { text: "Nova" }),
  ) as HTMLButtonElement;
  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "chat-history-close",
      title: "Fechar histórico",
      "aria-label": "Fechar histórico",
    },
    svg(ICONS.xmark, 11),
  ) as HTMLButtonElement;

  const head = h(
    "div",
    { class: "chat-history-head" },
    titleEl,
    h("div", { class: "chat-history-head-actions" }, newBtn, closeBtn),
  );

  const searchInput = h("input", {
    type: "search",
    class: "chat-history-search",
    placeholder: "Buscar conversas…",
    "aria-label": "Buscar conversas",
    spellcheck: "false",
  }) as HTMLInputElement;

  const noticeBanner = liveBannerSlot({
    class: "chat-history-notice",
    politeness: "polite",
    hideWhenEmpty: true,
  });

  const errorBanner = liveBannerSlot({
    class: "chat-history-error",
    politeness: "assertive",
    hideWhenEmpty: true,
  });

  const listEl = scrollableRegion(
    h("div", { class: "chat-history-list", role: "list" }),
    "Lista de conversas",
  );

  const emptyEl = h("div", {
    class: "chat-history-empty",
    hidden: true,
  });

  const el = h(
    "section",
    {
      class: opts.embedded
        ? "chat-history-drawer embedded"
        : "chat-history-drawer compact",
      "aria-labelledby": titleId,
      hidden: true,
    },
    head,
    searchInput,
    noticeBanner.el,
    errorBanner.el,
    listEl,
    emptyEl,
  );

  function setError(msg: string) {
    if (msg) errorBanner.show(msg, { politeness: "assertive" });
    else errorBanner.clear();
  }

  function syncNotice() {
    const notice = State.chatStoreNotice ?? "";
    if (notice) noticeBanner.show(notice, { politeness: "polite" });
    else noticeBanner.clear();
  }

  function syncBusy() {
    const busy = opts.isBusy();
    newBtn.disabled = busy;
    for (const sel of [".chat-history-item-btn", ".chat-history-action-btn"]) {
      for (const btn of el.querySelectorAll<HTMLButtonElement>(sel)) {
        btn.disabled = busy;
      }
    }
  }

  async function refreshList(announceResults = false) {
    const seq = ++searchSeq;
    loading = true;
    setError("");
    renderList();
    const query = searchInput.value.trim();
    try {
      const res = query
        ? await Bridge.chatThreadsSearch(query)
        : await Bridge.chatThreadsList();
      if (seq !== searchSeq) return;
      loading = false;
      threads = Array.isArray(res) ? res : [];
      renderList();
      if (announceResults) {
        const count = threads.length;
        const msg =
          count === 0
            ? "Nenhuma conversa encontrada."
            : count === 1
              ? "1 conversa encontrada."
              : `${count} conversas encontradas.`;
        announce(msg, { politeness: "polite", throttleMs: 300 });
      }
    } catch (err) {
      if (seq !== searchSeq) return;
      loading = false;
      setError(
        userErrorText(
          err,
          query
            ? "Não foi possível buscar as conversas."
            : "Não foi possível carregar as conversas.",
          {
            context: query
              ? "views.chat.history.search"
              : "views.chat.history.list",
          },
        ),
      );
      renderList();
    }
  }

  async function selectThread(id: string) {
    if (opts.isBusy()) return;
    setError("");
    try {
      const loaded = await Bridge.chatThreadLoad(id);
      State.droppedFile = null;
      State.droppedFileReady = false;
      State.promptContext = null;
      State.setChatThread(loaded.id, toChatMessages(loaded.turns));
      Sound.play("blip");
      close(false);
      opts.onThreadChanged();
    } catch (err) {
      setError(
        userErrorText(err, "Não foi possível abrir a conversa.", {
          context: "views.chat.history.load",
        }),
      );
    }
  }

  async function createNewThread() {
    if (opts.isBusy()) return;
    setError("");
    try {
      const state = await Bridge.chatThreadCreate();
      State.droppedFile = null;
      State.droppedFileReady = false;
      State.promptContext = null;
      State.setChatThread(
        state?.activeThreadId ?? null,
        [],
        state?.notice ?? undefined,
      );
      Sound.play("blip");
      close(false);
      opts.onThreadChanged();
    } catch (err) {
      setError(
        userErrorText(err, "Não foi possível criar uma nova conversa.", {
          context: "views.chat.history.create",
        }),
      );
    }
  }

  async function commitRename(id: string, rawTitle: string) {
    const clean = rawTitle.trim();
    const restoreKey = `chat-history:${id}:rename`;
    if (!clean) {
      renamingId = null;
      renderList(restoreKey);
      return;
    }
    setError("");
    try {
      const updated = await Bridge.chatThreadRename(id, clean);
      renamingId = null;
      threads = threads.map((item) => (item.id === id ? updated : item));
      renderList(restoreKey);
    } catch (err) {
      setError(
        userErrorText(err, "Não foi possível renomear a conversa.", {
          context: "views.chat.history.rename",
        }),
      );
    }
  }

  async function removeThread(id: string) {
    if (opts.isBusy()) return;
    setError("");
    const removed = threads.find((item) => item.id === id);
    try {
      const res = await Bridge.chatThreadDelete(id);
      if (renamingId === id) renamingId = null;
      threads = threads.filter((item) => item.id !== id);
      if (res.clearedActive || State.activeThreadId === id) {
        State.droppedFile = null;
        State.droppedFileReady = false;
        State.promptContext = null;
        State.setChatThread(null, []);
        opts.onThreadChanged();
      }
      renderList();
      announce(
        removed?.title
          ? `Conversa "${removed.title}" excluída.`
          : "Conversa excluída.",
        { politeness: "polite" },
      );
    } catch (err) {
      setError(
        userErrorText(err, "Não foi possível excluir a conversa.", {
          context: "views.chat.history.delete",
        }),
      );
    }
  }

  function renderList(restoreFocusKey?: string) {
    syncNotice();
    const busy = opts.isBusy();
    const active = document.activeElement as HTMLElement | null;
    const hadFocusInList = Boolean(active && listEl.contains(active));

    redrawPreservingFocus(
      listEl,
      () => {
        if (threads.length === 0) {
          const hasQuery = searchInput.value.trim().length > 0;
          listEl.hidden = true;
          emptyEl.textContent = loading
            ? "Carregando conversas…"
            : hasQuery
              ? "Nenhuma conversa encontrada."
              : "Nenhuma conversa salva ainda.";
          emptyEl.hidden = false;
          return;
        }

        listEl.hidden = false;
        emptyEl.hidden = true;
        emptyEl.textContent = "";

        let restoreTarget: HTMLElement | null = null;

        for (const item of threads) {
          const isActive = item.id === State.activeThreadId;
          const row = h("div", {
            class: isActive ? "chat-history-item active" : "chat-history-item",
            role: "listitem",
            "data-thread-id": item.id,
          });

          if (renamingId === item.id) {
            const renameInput = h("input", {
              type: "text",
              class: "chat-history-rename-input",
              value: item.title,
              "aria-label": "Novo título da conversa",
              "data-focus-key": `chat-history:${item.id}:rename-input`,
              spellcheck: "false",
            }) as HTMLInputElement;
            const saveBtn = h("button", {
              type: "button",
              class: "chat-history-action-btn chat-history-save-btn",
              title: "Salvar título",
              "aria-label": "Salvar título",
              "data-focus-key": `chat-history:${item.id}:save`,
              text: "Salvar",
              onclick: () => void commitRename(item.id, renameInput.value),
            });
            const cancelBtn = h("button", {
              type: "button",
              class: "chat-history-action-btn chat-history-cancel-btn",
              title: "Cancelar renomeação",
              "aria-label": "Cancelar renomeação",
              "data-focus-key": `chat-history:${item.id}:cancel`,
              text: "Cancelar",
              onclick: () => {
                renamingId = null;
                renderList(`chat-history:${item.id}:rename`);
              },
            });
            renameInput.addEventListener("keydown", (e) => {
              const key = (e as KeyboardEvent).key;
              if (key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void commitRename(item.id, renameInput.value);
              } else if (key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                renamingId = null;
                renderList(`chat-history:${item.id}:rename`);
              }
            });
            row.append(
              renameInput,
              h(
                "div",
                { class: "chat-history-item-actions" },
                saveBtn,
                cancelBtn,
              ),
            );
            listEl.append(row);
            renameInput.focus();
            continue;
          }

          const timeLabel = formatThreadTime(item.updatedAt);
          const selectKey = `chat-history:${item.id}:select`;
          const selectBtn = h(
            "button",
            {
              type: "button",
              class: "chat-history-item-btn",
              disabled: busy,
              "aria-current": isActive ? "true" : undefined,
              "data-focus-key": selectKey,
              onclick: () => void selectThread(item.id),
            },
            h(
              "div",
              { class: "chat-history-item-top" },
              h("span", {
                class: "chat-history-item-title",
                text: item.title,
              }),
              ...(timeLabel
                ? [
                    h("span", {
                      class: "chat-history-item-time",
                      text: timeLabel,
                    }),
                  ]
                : []),
            ),
            ...(item.preview
              ? [
                  h("span", {
                    class: "chat-history-item-preview",
                    text: item.preview,
                  }),
                ]
              : []),
          );

          const renameKey = `chat-history:${item.id}:rename`;
          const renameBtn = h("button", {
            type: "button",
            class: "chat-history-action-btn chat-history-rename-btn",
            disabled: busy,
            title: "Renomear conversa",
            "aria-label": `Renomear ${item.title}`,
            "data-focus-key": renameKey,
            text: "Renomear",
            onclick: (e: Event) => {
              e.stopPropagation();
              renamingId = item.id;
              renderList();
            },
          });
          const deleteKey = `chat-history:${item.id}:delete`;
          const deleteBtn = h(
            "button",
            {
              type: "button",
              class: "chat-history-action-btn chat-history-delete-btn",
              disabled: busy,
              title: "Excluir conversa",
              "aria-label": `Excluir ${item.title}`,
              "data-focus-key": deleteKey,
              onclick: (e: Event) => {
                e.stopPropagation();
                void removeThread(item.id);
              },
            },
            svg(ICONS.trash, 11, { stroke: 1.8 }),
          );

          if (restoreFocusKey === renameKey) restoreTarget = renameBtn;
          else if (restoreFocusKey === selectKey) restoreTarget = selectBtn;

          row.append(
            selectBtn,
            h(
              "div",
              { class: "chat-history-item-actions" },
              renameBtn,
              deleteBtn,
            ),
          );
          listEl.append(row);
        }

        if (hadFocusInList && restoreTarget) {
          restoreTarget.focus();
        }
      },
      { fallback: searchInput },
    );
  }

  newBtn.addEventListener("click", () => void createNewThread());
  closeBtn.addEventListener("click", () => close(true));
  searchInput.addEventListener("input", () => {
    cancelPendingSearch();
    if (!searchInput.value.trim()) {
      void refreshList(true);
      return;
    }
    searchTimer = window.setTimeout(() => {
      searchTimer = undefined;
      void refreshList(true);
    }, SEARCH_DEBOUNCE_MS);
  });
  searchInput.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (searchInput.value) {
        cancelPendingSearch();
        searchInput.value = "";
        void refreshList(true);
      } else {
        close(true);
      }
    }
  });

  function open() {
    if (isOpen) return;
    isOpen = true;
    el.hidden = false;
    el.classList.add("on");
    renamingId = null;
    syncNotice();
    syncBusy();
    opts.onToggle(true);
    void refreshList();
    searchInput.focus();
  }

  function close(restoreFocus = false) {
    if (!isOpen) return;
    cancelPendingSearch();
    isOpen = false;
    renamingId = null;
    el.classList.remove("on");
    el.hidden = true;
    opts.onToggle(false);
    if (restoreFocus) opts.onReturnFocus();
  }

  function handleEscape(): boolean {
    if (!isOpen) return false;
    if (renamingId !== null) {
      const id = renamingId;
      renamingId = null;
      renderList(`chat-history:${id}:rename`);
      return true;
    }
    close(true);
    return true;
  }

  return {
    el,
    open,
    close,
    sync() {
      syncNotice();
      if (isOpen) {
        syncBusy();
      }
    },
    handleEscape,
    get isOpen() {
      return isOpen;
    },
  };
}
