// Componente reutilizável da fila unificada "Esperando você" (Hub e ilha grande).
// Todo conteúdo externo entra via `textContent` (`h(..., { text })`).
// Nenhuma ação envia ou grava sozinha: cada clique passa pelo token de uso único ou formulário de confirmação.

import {
  ALL_SOURCES,
  buildQueueSummary,
  filterActions,
  isActionExpired,
  isActionPending,
  quotaBadgeText,
  sourceLabel,
  type PreparedActionView,
  type SourceFilter,
} from "../core/esperando-voce";
import { alertBanner, liveBannerSlot, statusBanner } from "../core/live-region";
import { createInlineEditorScope } from "../hub/ui";
import { redrawPreservingFocus } from "./a11y";
import { h } from "./dom";

export interface EsperandoVoceViewOptions {
  items: PreparedActionView[];
  nowMs: number;
  filter: SourceFilter;
  /** Compacto para a aba "Meu dia" da ilha grande. */
  compact?: boolean;
  /** Subtítulo curto no cabeçalho para diferenciar aprovações prontas de triagem. */
  subtitle?: string | null;
  /** Fila carregando (inicial ou após clicar em "Tentar de novo"). */
  loading?: boolean;
  /** Falha ao carregar a fila: exibe aviso com botão "Tentar de novo". */
  loadError?: string | null;
  /** Tenta recarregar a fila após erro de leitura. */
  onRetry?: () => void;
  /** IDs de cartões com operação IPC em andamento (desabilita os botões do cartão). */
  busyIds?: ReadonlySet<string>;
  /** Mensagem de erro ou recibo recente da fila. */
  feedback?: string | null;
  onFilter: (filter: SourceFilter) => void;
  onExecute: (item: PreparedActionView) => void;
  onDismiss: (item: PreparedActionView) => void;
  onReprepare?: (item: PreparedActionView) => void;
  onConfirmTask: (
    item: PreparedActionView,
    input: { text: string; due_date: string | null },
  ) => Promise<void>;
}

export function buildEsperandoVoceQueue(
  opts: EsperandoVoceViewOptions,
): HTMLElement {
  const { items, nowMs, filter, compact = false } = opts;
  const summary = buildQueueSummary(items, nowMs);
  const actionableCount = summary.totalPending + summary.expiredCount;
  const visible = filterActions(items, filter, nowMs);

  const root = h("section", {
    class: compact ? "ev-queue ev-queue-compact pn-pane pn-list" : "ev-queue",
    "aria-label": "Esperando você",
  });

  const head = h(
    "div",
    { class: compact ? "pn-pane-head" : "ev-head" },
    h(compact ? "span" : "h2", {
      class: compact ? "pn-pane-title" : "av-title",
      text: "Esperando você",
    }),
    actionableCount > 0
      ? h("span", {
          class: compact ? "pn-dia-count" : "ev-count",
          text: String(actionableCount),
        })
      : null,
    opts.subtitle
      ? h("span", {
          class: "ev-subtitle",
          text: opts.subtitle,
        })
      : null,
  );
  root.append(head);

  if (!compact) {
    root.append(
      h("div", {
        class: "hub-note",
        text: "Rascunhos e propostas preparados para você revisar. Nada é enviado ou salvo sem o seu clique.",
      }),
    );
  }

  if (opts.loadError) {
    const errorBox = h(
      "div",
      { class: "ev-error" },
      alertBanner({
        class: compact ? "pn-error" : "hub-note ac-error",
        text: opts.loadError,
      }),
      opts.onRetry
        ? h("button", {
            type: "button",
            class: compact ? "pn-btn primary" : "hub-btn primary",
            "data-focus-key": "ev-retry",
            text: "Tentar de novo",
            onclick: () => opts.onRetry?.(),
          })
        : null,
    );
    root.append(errorBox);
    return root;
  }

  if (opts.loading) {
    root.append(
      h("div", {
        class: compact ? "pn-empty" : "hub-note",
        text: "Carregando…",
      }),
    );
    return root;
  }

  if (opts.feedback) {
    root.append(
      statusBanner({
        class: compact ? "pn-empty" : "hub-note",
        text: opts.feedback,
      }),
    );
  }

  const activeSources = ALL_SOURCES.filter((s) =>
    items.some((i) => i.source === s),
  );
  if (activeSources.length > 1) {
    const chips = h("div", {
      class: compact ? "pn-chips" : "av-actions",
      role: "toolbar",
      "aria-label": "Filtrar por origem",
    });
    const filters: SourceFilter[] = ["all", ...activeSources];
    for (const f of filters) {
      const selected = f === filter;
      const label = f === "all" ? "Tudo" : sourceLabel(f);
      chips.append(
        h("button", {
          type: "button",
          class: compact
            ? selected
              ? "pn-chip on"
              : "pn-chip"
            : selected
              ? "hub-btn primary"
              : "hub-btn",
          "aria-pressed": selected ? "true" : "false",
          "data-focus-key": `ev-filter-${f}`,
          text: label,
          onclick: () => opts.onFilter(f),
        }),
      );
    }
    root.append(chips);
  }

  if (visible.length === 0) {
    if (compact) {
      root.classList.add("ev-queue-empty");
      head.append(
        h("span", {
          class: "ev-empty-inline",
          text: "Nada esperando você agora.",
        }),
      );
      return root;
    }
    root.append(
      h("div", {
        class: "hub-note",
        text: "Nada esperando você agora.",
      }),
    );
    return root;
  }

  const list = h("div", { class: compact ? "pn-rows" : "av-list" });
  for (const item of visible) {
    list.append(buildActionCard(item, nowMs, compact, opts));
  }
  root.append(list);
  return root;
}

function buildActionCard(
  item: PreparedActionView,
  nowMs: number,
  compact: boolean,
  opts: EsperandoVoceViewOptions,
): HTMLElement {
  const pending = isActionPending(item, nowMs);
  const expired = isActionExpired(item, nowMs);
  const busy = opts.busyIds?.has(item.id) ?? false;
  const badge = quotaBadgeText(item, nowMs);
  const formSlot = h("div", { class: "ev-task-form" });
  const taskFormScope = createInlineEditorScope();
  let cardPrimaryBtn: HTMLButtonElement | null = null;
  let cardDismissBtn: HTMLButtonElement | null = null;

  const card = h("div", {
    class: compact ? "pn-dia-row ev-card" : "av-card ev-card",
    "data-source": item.source,
    "data-kind": item.kind,
    "data-state": expired ? "expired" : item.state,
  });

  const meta = h(
    "div",
    { class: "ev-meta" },
    h("span", { class: "ev-badge", text: sourceLabel(item.source) }),
    badge ? h("span", { class: "hub-note ev-ttl", text: badge }) : null,
  );

  const textBox = h(
    "div",
    { class: compact ? "pn-row-text" : "ev-body" },
    meta,
    h(compact ? "div" : "h3", {
      class: compact ? "pn-row-title" : "av-title",
      text: item.title,
    }),
    item.context
      ? h("div", {
          class: compact ? "pn-row-sub" : "hub-note",
          text: item.context,
        })
      : null,
  );

  if (item.draftPreview && !expired) {
    textBox.append(
      h("div", {
        class: compact ? "pn-row-sub ev-preview" : "av-quote ev-preview",
        text: item.draftPreview,
      }),
    );
  }

  if (item.quotaState === "noQuota" && pending) {
    textBox.append(
      h("div", {
        class: "hub-note",
        text: "Cota abaixo de 10%: rascunho automático pulado. Clique para abrir manualmente.",
      }),
    );
  }

  if (item.receipt) {
    textBox.append(
      statusBanner({
        class: "hub-note ev-receipt",
        text: item.receipt.message,
      }),
    );
  } else if (expired) {
    textBox.append(
      h("div", {
        class: "hub-note ev-receipt",
        text: "Rascunho expirado após 24 horas. Prepare um novo antes de continuar.",
      }),
    );
  }

  card.append(textBox);

  if (pending) {
    const actionsRow = h("div", {
      class: compact ? "pn-dia-acts" : "av-actions",
    });

    const primaryBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn primary" : "hub-btn primary",
      text: item.actionLabel,
      "data-focus-key": `ev-primary-${item.id}`,
      ...(busy ? { "aria-disabled": "true" } : {}),
      onclick: () => {
        if (busy) return;
        if (item.kind === "create_task_proposal") {
          openTaskForm();
        } else {
          opts.onExecute(item);
        }
      },
    }) as HTMLButtonElement;
    cardPrimaryBtn = primaryBtn;

    const dismissBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn plain" : "hub-btn",
      text: "Dispensar",
      "data-focus-key": `ev-dismiss-${item.id}`,
      ...(busy ? { "aria-disabled": "true" } : {}),
      onclick: () => {
        if (busy) return;
        opts.onDismiss(item);
      },
    }) as HTMLButtonElement;
    cardDismissBtn = dismissBtn;

    actionsRow.append(primaryBtn, dismissBtn);
    if (busy) {
      actionsRow.append(
        h("span", { class: "hub-note ev-busy", text: "Processando…" }),
      );
    }
    card.append(actionsRow, formSlot);
  } else if (expired && item.state !== "confirmed" && item.state !== "denied") {
    const actionsRow = h("div", {
      class: compact ? "pn-dia-acts" : "av-actions",
    });

    if (item.kind === "open_mail_draft" && opts.onReprepare) {
      const reprepareBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn primary" : "hub-btn primary",
        text: "Preparar novo rascunho",
        "data-focus-key": `ev-reprepare-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          opts.onReprepare?.(item);
        },
      }) as HTMLButtonElement;
      actionsRow.append(reprepareBtn);
    }

    const dismissBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn plain" : "hub-btn",
      text: "Dispensar",
      "data-focus-key": `ev-dismiss-${item.id}`,
      ...(busy ? { "aria-disabled": "true" } : {}),
      onclick: () => {
        if (busy) return;
        opts.onDismiss(item);
      },
    }) as HTMLButtonElement;

    actionsRow.append(dismissBtn);
    if (busy) {
      actionsRow.append(
        h("span", { class: "hub-note ev-busy", text: "Processando…" }),
      );
    }
    card.append(actionsRow);
  }

  function closeTaskForm(restoreFocus: boolean) {
    redrawPreservingFocus(
      formSlot,
      () => {
        /* esvazia o formulário preservando foco antes de devolver ao gatilho */
      },
      { fallback: () => cardPrimaryBtn },
    );
    taskFormScope.close(restoreFocus);
  }

  function openTaskForm() {
    if (formSlot.childNodes.length > 0) return;
    const draft = item.taskDraft ?? {
      title: item.title,
      dueDate: null,
      dateNote: "Defina o prazo se quiser.",
    };
    const titleInput = h("input", {
      type: "text",
      class: compact ? "pn-dia-input" : "hub-input",
      value: draft.title,
      "aria-label": "Título da tarefa",
    }) as HTMLInputElement;
    titleInput.value = draft.title;

    // Datas ambíguas ficam em branco para o dono preencher explicitamente.
    const dateInput = h("input", {
      type: "date",
      class: compact ? "pn-dia-input" : "hub-input",
      value: draft.dueDate ?? "",
      "aria-label": "Prazo da tarefa",
    }) as HTMLInputElement;
    dateInput.value = draft.dueDate ?? "";

    const status = liveBannerSlot({
      class: "hub-note",
      politeness: "polite",
    });

    const confirmBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn primary" : "hub-btn primary",
      text: "Confirmar tarefa",
      onclick: () => {
        const text = titleInput.value.trim();
        if (!text) {
          status.show("Escreva o título da tarefa antes de confirmar.", {
            force: true,
          });
          return;
        }
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        if (cardPrimaryBtn) cardPrimaryBtn.disabled = true;
        if (cardDismissBtn) cardDismissBtn.disabled = true;
        void opts
          .onConfirmTask(item, { text, due_date: dateInput.value || null })
          .then(() => {
            closeTaskForm(true);
          })
          .catch((err: unknown) => {
            confirmBtn.disabled = false;
            cancelBtn.disabled = false;
            if (cardPrimaryBtn) cardPrimaryBtn.disabled = false;
            if (cardDismissBtn) cardDismissBtn.disabled = false;
            const msg =
              err instanceof Error && err.message
                ? err.message
                : "Não foi possível salvar a tarefa.";
            status.show(msg, { force: true });
          });
      },
    }) as HTMLButtonElement;

    const cancelBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn plain" : "hub-btn",
      text: "Cancelar",
      onclick: () => closeTaskForm(true),
    }) as HTMLButtonElement;

    if (draft.dateNote) {
      formSlot.append(h("div", { class: "hub-note", text: draft.dateNote }));
    }
    formSlot.append(
      h("div", { class: "av-actions" }, titleInput, dateInput),
      status.el,
      h("div", { class: "av-actions" }, confirmBtn, cancelBtn),
    );
    taskFormScope.open({
      container: formSlot,
      initialFocus: titleInput,
      trigger: () => cardPrimaryBtn,
      onEscape: () => closeTaskForm(true),
    });
  }

  return card;
}
