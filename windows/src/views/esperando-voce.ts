// Componente reutilizável da fila unificada "Esperando você" (Hub e ilha grande).
// Todo conteúdo externo entra via `textContent` (`h(..., { text })`).
// Nenhuma ação envia ou grava sozinha: cada clique passa pelo token de uso único ou formulário de confirmação.

import "./esperando-voce.css";
import {
  ALL_SOURCES,
  buildPreparedActionChatContext,
  buildQueueSummary,
  canEditDraft,
  filterActions,
  formatPreparedActionPrompt,
  isActionExpired,
  isActionFailed,
  isActionPending,
  MAX_DRAFT_CHARS,
  quotaBadgeText,
  routineRecoveryReasonLabel,
  routineRiskLabel,
  sourceLabel,
  type PreparedActionView,
  type SourceFilter,
} from "../core/esperando-voce";
import { Bridge } from "../core/bridge";
import { alertBanner, fieldErrorSlot, statusBanner } from "../core/live-region";
import { nomeFerramenta } from "../core/rotinas-construtor";
import { SNOOZE_PRESETS, snoozePresetDurationMs } from "../core/snooze";
import {
  createInlineEditorScope,
  setContextualLabel,
  textInput,
} from "../hub/ui";
import { t } from "../i18n/i18n";
import { redrawPreservingFocus } from "./a11y";
import { wireToolbar } from "./a11y-toolbar";
import { h, setExpanded, toggleButton } from "./dom";

/**
 * Rascunho que o dono digitou e cujo resultado ainda não chegou (ou falhou). Fica fora do DOM para
 * sobreviver ao redesenho da fila; sai quando o cartão é confirmado.
 */
const rascunhosNaoEnviados = new Map<string, string>();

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
  onExecute: (item: PreparedActionView, draftOverride?: string) => void;
  onDismiss: (item: PreparedActionView) => void;
  onSnooze?: (
    item: PreparedActionView,
    durationMs: number,
    feedback: string,
  ) => void;
  onReprepare?: (item: PreparedActionView) => void;
  onAskLumen?: (item: PreparedActionView) => void;
  onConfirmTask: (
    item: PreparedActionView,
    input: { text: string; due_date: string | null },
  ) => Promise<void>;
  onConfirmMemory: (item: PreparedActionView) => void;
  onEditMemory: (item: PreparedActionView, novoValor: string) => Promise<void>;
  onForgetMemory: (item: PreparedActionView) => void;
  /** Ação explícita para enviar o trecho de uma mudança do radar para análise no chat do Lumen. */
  onAskRadarLumen: (prompt: string) => void;
}

export function buildEsperandoVoceQueue(
  opts: EsperandoVoceViewOptions,
): HTMLElement {
  const { items, nowMs, filter, compact = false } = opts;
  const summary = buildQueueSummary(items, nowMs);
  const actionableCount = summary.totalPending + summary.expiredCount;
  const activeSources = ALL_SOURCES.filter((s) =>
    items.some((i) => i.source === s),
  );
  const effectiveFilter: SourceFilter =
    filter !== "all" && activeSources.includes(filter) ? filter : "all";
  const visible = filterActions(items, effectiveFilter, nowMs);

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

  if (activeSources.length > 1) {
    const chips = h("div", {
      class: compact ? "pn-chips" : "av-actions",
    });
    const filters: SourceFilter[] = ["all", ...activeSources];
    const chipBtns: HTMLButtonElement[] = [];
    for (const f of filters) {
      const selected = f === effectiveFilter;
      const label = f === "all" ? "Tudo" : sourceLabel(f);
      const btn = toggleButton({
        pressed: selected,
        text: label,
        activeClass: compact ? "on" : "primary",
        attrs: {
          class: compact ? "pn-chip" : "hub-btn",
          "data-focus-key": `ev-filter-${f}`,
        },
        onClick: () => opts.onFilter(f),
      });
      chipBtns.push(btn);
      chips.append(btn);
    }
    wireToolbar({
      toolbar: chips,
      label: "Filtrar por origem",
      orientation: "horizontal",
      items: chipBtns,
    });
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
  if (item.state === "confirmed") rascunhosNaoEnviados.delete(item.id);
  const pending = isActionPending(item, nowMs);
  const expired = isActionExpired(item, nowMs);
  const editableDraft = canEditDraft(item, nowMs);
  const busy = opts.busyIds?.has(item.id) ?? false;
  const badge = quotaBadgeText(item, nowMs);
  const formSlot = h("div", { class: "ev-task-form" });
  const taskFormScope = createInlineEditorScope();
  formSlot.hidden = true;
  const draftSlot = h("div", { class: "ev-draft-form" });
  const draftEditorScope = createInlineEditorScope();
  draftSlot.hidden = true;
  const snoozeSlot = h("div", { class: "ev-snooze-presets" });
  const snoozeScope = createInlineEditorScope();
  snoozeSlot.hidden = true;
  let cardPrimaryBtn: HTMLButtonElement | null = null;
  let cardEditMemoryBtn: HTMLButtonElement | null = null;
  let cardSnoozeBtn: HTMLButtonElement | null = null;
  let cardDismissBtn: HTMLButtonElement | null = null;
  let cardEditDraftBtn: HTMLButtonElement | null = null;
  let previewEl: HTMLElement | null = null;
  let submitDraftEditor: (() => void) | null = null;
  const isMemoryConfirm =
    item.kind === "confirm_memory" && Boolean(item.memoryProposal);

  const card = h("div", {
    class: compact ? "pn-dia-row ev-card" : "av-card ev-card",
    "data-source": item.source,
    "data-kind": item.kind,
    "data-state": expired ? "expired" : item.state,
  });

  const routineStep =
    item.kind === "routine_step" ? (item.routineStep ?? null) : null;
  const routineRecovery =
    item.kind === "routine_recovery" ? (item.routineRecovery ?? null) : null;
  const agendaProposal =
    item.kind === "agenda_proposal" ? (item.agendaProposal ?? null) : null;

  const meta = h(
    "div",
    { class: "ev-meta" },
    h("span", { class: "ev-badge", text: sourceLabel(item.source) }),
    agendaProposal
      ? h("span", {
          class: "ev-badge",
          text: agendaProposal.complete
            ? t("Agenda")
            : `${t("Agenda")} · completar`,
        })
      : null,
    routineStep
      ? h("span", {
          class: `ev-badge ev-risk ev-risk-${routineStep.risk}`,
          text: routineRiskLabel(routineStep.risk),
        })
      : null,
    routineRecovery
      ? h("span", {
          class: "ev-badge",
          text: routineRecoveryReasonLabel(routineRecovery.reason),
        })
      : null,
    badge ? h("span", { class: "ev-note ev-ttl", text: badge }) : null,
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
    previewEl = h("div", {
      class: compact ? "pn-row-sub ev-preview" : "av-quote ev-preview",
      text: item.draftPreview,
    });
    textBox.append(previewEl);
  }

  if (item.quotaState === "noQuota" && pending) {
    textBox.append(
      h("div", {
        class: "ev-note",
        text: "Cota abaixo de 10%: rascunho automático pulado. Clique para abrir manualmente.",
      }),
    );
  }

  const passosSeguintes = routineStep?.remainingTools ?? [];
  if (passosSeguintes.length > 0 && pending) {
    // Depois do clique, os passos seguintes rodam em ordem até o próximo que peça confirmação.
    const nomes = passosSeguintes.map((id) => nomeFerramenta(id)).join(", ");
    textBox.append(
      h("div", {
        class: "ev-note",
        text: `Depois deste, rodam sozinhos em ordem, até o próximo que pedir sua confirmação: ${nomes}.`,
      }),
    );
  }

  if (item.receipt) {
    textBox.append(
      statusBanner({
        class: "ev-note ev-receipt",
        text: item.receipt.message,
      }),
    );
  } else if (expired) {
    const expiredText =
      item.kind === "routine_step"
        ? "Confirmação expirada após 24 horas. Execute a rotina novamente se quiser continuar."
        : item.kind === "routine_recovery"
          ? "Recuperação expirada após 24 horas. Execute a rotina manualmente se ainda precisar."
          : "Rascunho expirado após 24 horas. Prepare um novo antes de continuar.";
    textBox.append(
      h("div", {
        class: "ev-note ev-receipt",
        text: expiredText,
      }),
    );
  }

  card.append(textBox);

  if (pending) {
    const actionsRow = h("div", {
      class: compact ? "pn-dia-acts" : "av-actions",
    });

    const primaryLabel = isMemoryConfirm ? t("Confirm") : item.actionLabel;
    const primaryBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn primary" : "hub-btn primary",
      text: primaryLabel,
      "data-focus-key": `ev-primary-${item.id}`,
      ...(busy ? { "aria-disabled": "true" } : {}),
      onclick: () => {
        if (busy) return;
        if (isMemoryConfirm) {
          opts.onConfirmMemory(item);
        } else if (item.kind === "create_task_proposal") {
          openTaskForm();
        } else if (submitDraftEditor) {
          submitDraftEditor();
        } else if (editableDraft && rascunhosNaoEnviados.has(item.id)) {
          // Falha com o cartão ainda pendente: o texto do dono volta ao editor, não vai o original em silêncio.
          openDraftEditor();
        } else {
          opts.onExecute(item);
        }
      },
    }) as HTMLButtonElement;
    setContextualLabel(primaryBtn, primaryLabel, item.title);
    if (item.kind === "create_task_proposal") {
      setExpanded(primaryBtn, false, { controls: null });
    }
    cardPrimaryBtn = primaryBtn;

    actionsRow.append(primaryBtn);

    if (editableDraft) {
      const editDraftBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn plain" : "hub-btn",
        text: "Editar rascunho",
        "data-focus-key": `ev-edit-draft-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          if (draftSlot.childNodes.length > 0) {
            closeDraftEditor(true);
          } else {
            openDraftEditor();
          }
        },
      }) as HTMLButtonElement;
      setContextualLabel(editDraftBtn, "Editar rascunho", item.title);
      setExpanded(editDraftBtn, false, { controls: null });
      cardEditDraftBtn = editDraftBtn;
      actionsRow.append(editDraftBtn);
    }

    if (isMemoryConfirm) {
      const editBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn plain" : "hub-btn",
        text: t("Edit"),
        "data-focus-key": `ev-edit-memory-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          if (formSlot.hidden) openMemoryEditForm();
          else closeTaskForm(true);
        },
      }) as HTMLButtonElement;
      setContextualLabel(editBtn, t("Edit"), item.title);
      setExpanded(editBtn, false, { controls: null });
      cardEditMemoryBtn = editBtn;
      actionsRow.append(editBtn);
    }

    if (opts.onAskLumen) {
      const askBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn plain" : "hub-btn",
        text: "Perguntar à Lúmen",
        "data-focus-key": `ev-ask-lumen-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          opts.onAskLumen?.(item);
        },
      }) as HTMLButtonElement;
      setContextualLabel(askBtn, "Perguntar à Lúmen", item.title);
      actionsRow.append(askBtn);
    }

    if (
      item.source === "watcher" &&
      item.title.toLowerCase().includes("radar")
    ) {
      const askBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn plain" : "hub-btn",
        text: "Analisar no chat",
        "data-focus-key": `ev-ask-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          // Título e contexto do radar vêm de páginas de terceiros: entram como dado não confiável.
          const prompt = formatPreparedActionPrompt(
            buildPreparedActionChatContext(item),
            "Analise esta mudança detectada pelo radar e sugira próximos passos:",
          );
          opts.onAskRadarLumen(prompt);
        },
      }) as HTMLButtonElement;
      setContextualLabel(askBtn, "Analisar no chat", item.title);
      actionsRow.append(askBtn);
    }

    const dismissLabel = isMemoryConfirm ? t("Forget") : "Dispensar";
    const dismissBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn plain" : "hub-btn",
      text: dismissLabel,
      "data-focus-key": `ev-dismiss-${item.id}`,
      ...(busy ? { "aria-disabled": "true" } : {}),
      onclick: () => {
        if (busy) return;
        if (isMemoryConfirm) {
          opts.onForgetMemory(item);
        } else {
          opts.onDismiss(item);
        }
      },
    }) as HTMLButtonElement;
    setContextualLabel(dismissBtn, dismissLabel, item.title);
    cardDismissBtn = dismissBtn;

    if (opts.onSnooze && !isMemoryConfirm) {
      const snoozeBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn plain" : "hub-btn",
        text: "Depois",
        "data-focus-key": `ev-snooze-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          if (snoozeSlot.hidden) openSnoozePresets();
          else closeSnoozePresets(true);
        },
      }) as HTMLButtonElement;
      setContextualLabel(snoozeBtn, "Depois", item.title);
      setExpanded(snoozeBtn, false, { controls: null });
      cardSnoozeBtn = snoozeBtn;
      actionsRow.append(snoozeBtn);
    }

    if (item.source === "integration") {
      const muteBtn = h("button", {
        type: "button",
        class: compact ? "pn-btn plain" : "hub-btn",
        text: "Silenciar",
        "data-focus-key": `ev-mute-${item.id}`,
        ...(busy ? { "aria-disabled": "true" } : {}),
        onclick: () => {
          if (busy) return;
          void Bridge.proativoRegistrar(
            "integracao",
            "calou",
            item.draftPreview ?? item.id,
          );
          opts.onDismiss(item);
        },
      }) as HTMLButtonElement;
      setContextualLabel(muteBtn, "Silenciar", item.title);
      actionsRow.append(muteBtn);
    }

    actionsRow.append(dismissBtn);
    if (busy) {
      actionsRow.append(
        h("span", { class: "ev-note ev-busy", text: "Processando…" }),
      );
    }
    card.append(actionsRow, draftSlot, snoozeSlot, formSlot);
  } else if (
    (expired || isActionFailed(item)) &&
    item.state !== "confirmed" &&
    item.state !== "denied"
  ) {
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
      setContextualLabel(reprepareBtn, "Preparar novo rascunho", item.title);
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
    setContextualLabel(dismissBtn, "Dispensar", item.title);

    actionsRow.append(dismissBtn);
    if (busy) {
      actionsRow.append(
        h("span", { class: "ev-note ev-busy", text: "Processando…" }),
      );
    }
    card.append(actionsRow);
  }

  function closeDraftEditor(restoreFocus: boolean) {
    submitDraftEditor = null;
    redrawPreservingFocus(
      draftSlot,
      () => {
        /* esvazia o editor inline preservando foco antes de devolver ao botão Editar rascunho */
      },
      { fallback: () => cardEditDraftBtn },
    );
    draftSlot.hidden = true;
    if (previewEl) previewEl.hidden = false;
    if (cardEditDraftBtn) {
      setExpanded(cardEditDraftBtn, false, { controls: null });
    }
    draftEditorScope.close(restoreFocus);
  }

  function openDraftEditor() {
    if (draftSlot.childNodes.length > 0) return;
    const textarea = h("textarea", {
      class: compact
        ? "pn-dia-input ev-draft-input"
        : "hub-input ev-draft-input",
      rows: compact ? "3" : "4",
      maxlength: String(MAX_DRAFT_CHARS),
      "data-focus-key": `ev-draft-input-${item.id}`,
      "aria-label": `Editar rascunho: ${item.title}`,
    }) as HTMLTextAreaElement;
    textarea.value = rascunhosNaoEnviados.get(item.id) ?? item.draftFull ?? "";

    const status = fieldErrorSlot({
      class: compact ? "pn-error" : "ev-note ac-error",
      politeness: "assertive",
      hideWhenEmpty: true,
      idPrefix: "ev-draft-err",
    });

    // Cancelar ou Esc descartam o texto guardado: o botão principal volta a executar o original.
    const descartarRascunho = () => {
      status.clear();
      rascunhosNaoEnviados.delete(item.id);
      closeDraftEditor(true);
    };

    const handleSubmit = () => {
      const nextDraft = textarea.value.trim();
      if (!nextDraft) {
        status.show("Escreva o texto do rascunho antes de confirmar.", {
          force: true,
          controls: textarea,
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      status.clear();
      // Guarda o texto até o resultado: se a entrega falhar, ele continua recuperável no cartão.
      rascunhosNaoEnviados.set(item.id, nextDraft);
      closeDraftEditor(false);
      // Sem mudança, a entrega é a de sempre (o texto que o Rust já guarda); só texto editado vai no override.
      const mudou = nextDraft !== (item.draftFull ?? "").trim();
      opts.onExecute(item, mudou ? nextDraft : undefined);
    };
    submitDraftEditor = handleSubmit;

    const confirmBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn primary" : "hub-btn primary",
      text: item.actionLabel,
      "data-focus-key": `ev-draft-confirm-${item.id}`,
      onclick: handleSubmit,
    }) as HTMLButtonElement;
    setContextualLabel(confirmBtn, item.actionLabel, item.title);

    const cancelBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn plain" : "hub-btn",
      text: "Cancelar",
      "data-focus-key": `ev-draft-cancel-${item.id}`,
      onclick: descartarRascunho,
    }) as HTMLButtonElement;

    if (previewEl) previewEl.hidden = true;
    draftSlot.hidden = false;
    draftSlot.append(
      textarea,
      status.el,
      h("div", { class: "ev-form-actions" }, confirmBtn, cancelBtn),
    );
    if (cardEditDraftBtn) {
      setExpanded(cardEditDraftBtn, true, {
        controls: draftSlot,
        controlsIdPrefix: "ev-draft-form",
      });
    }
    draftEditorScope.open({
      container: draftSlot,
      initialFocus: textarea,
      trigger: () => cardEditDraftBtn,
      onEscape: descartarRascunho,
    });
  }

  function closeSnoozePresets(restoreFocus: boolean) {
    redrawPreservingFocus(
      snoozeSlot,
      () => {
        /* esvazia os presets preservando foco antes de devolver ao botão Depois */
      },
      { fallback: () => cardSnoozeBtn },
    );
    snoozeSlot.hidden = true;
    if (cardSnoozeBtn) {
      setExpanded(cardSnoozeBtn, false, { controls: null });
    }
    snoozeScope.close(restoreFocus);
  }

  function openSnoozePresets() {
    if (!opts.onSnooze || snoozeSlot.childNodes.length > 0) return;
    const presetBtns: HTMLButtonElement[] = [];
    snoozeSlot.hidden = false;
    redrawPreservingFocus(snoozeSlot, () => {
      for (const preset of SNOOZE_PRESETS) {
        const btn = h("button", {
          type: "button",
          class: compact ? "pn-btn plain" : "hub-btn",
          text: preset.label,
          "data-focus-key": `ev-snooze-preset-${item.id}-${preset.id}`,
          onclick: () => {
            if (busy) return;
            const durationMs = snoozePresetDurationMs(
              preset.id,
              new Date(nowMs),
            );
            closeSnoozePresets(false);
            opts.onSnooze?.(item, durationMs, preset.feedback);
          },
        }) as HTMLButtonElement;
        setContextualLabel(btn, `Adiar ${preset.label}`, item.title);
        presetBtns.push(btn);
        snoozeSlot.append(btn);
      }
    });
    if (cardSnoozeBtn) {
      setExpanded(cardSnoozeBtn, true, {
        controls: snoozeSlot,
        controlsIdPrefix: "ev-snooze-presets",
      });
    }
    snoozeScope.open({
      container: snoozeSlot,
      initialFocus: presetBtns[0] ?? null,
      trigger: () => cardSnoozeBtn,
      onEscape: () => closeSnoozePresets(true),
    });
  }

  function closeTaskForm(restoreFocus: boolean) {
    redrawPreservingFocus(
      formSlot,
      () => {
        /* esvazia o formulário preservando foco antes de devolver ao gatilho */
      },
      {
        fallback: () => (isMemoryConfirm ? cardEditMemoryBtn : cardPrimaryBtn),
      },
    );
    formSlot.hidden = true;
    if (cardPrimaryBtn && item.kind === "create_task_proposal") {
      setExpanded(cardPrimaryBtn, false, { controls: null });
    }
    if (cardEditMemoryBtn && isMemoryConfirm) {
      setExpanded(cardEditMemoryBtn, false, { controls: null });
    }
    taskFormScope.close(restoreFocus);
  }

  function openMemoryEditForm() {
    if (!item.memoryProposal || formSlot.childNodes.length > 0) {
      return;
    }
    const proposal = item.memoryProposal;
    const valueField = textInput(t("Correct memory"), {
      type: "text",
      value: proposal.value,
      placeholder: t("New value for this memory"),
      inputClass: compact ? "pn-dia-input" : undefined,
    });
    const valueInput = valueField.input;
    const status = fieldErrorSlot({
      class: compact ? "pn-error" : "ev-note ac-error",
      politeness: "assertive",
      hideWhenEmpty: true,
      idPrefix: "ev-mem-err",
    });

    const save = () => {
      const novoValor = valueInput.value.trim();
      if (!novoValor) {
        status.show(t("Enter the new value for this memory."), {
          force: true,
          controls: valueInput,
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      status.clear();
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      if (cardPrimaryBtn) cardPrimaryBtn.disabled = true;
      if (cardEditMemoryBtn) cardEditMemoryBtn.disabled = true;
      if (cardDismissBtn) cardDismissBtn.disabled = true;
      void opts
        .onEditMemory(item, novoValor)
        .then(() => {
          closeTaskForm(true);
        })
        .catch((err: unknown) => {
          saveBtn.disabled = false;
          cancelBtn.disabled = false;
          if (cardPrimaryBtn) cardPrimaryBtn.disabled = false;
          if (cardEditMemoryBtn) cardEditMemoryBtn.disabled = false;
          if (cardDismissBtn) cardDismissBtn.disabled = false;
          const msg =
            err instanceof Error && err.message
              ? err.message
              : t("Could not read what Lumen learned right now.");
          status.show(msg, { force: true });
        });
    };

    valueInput.addEventListener("keydown", (ev) => {
      if ((ev as KeyboardEvent).key === "Enter") {
        ev.preventDefault?.();
        save();
      }
    });

    const saveBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn primary" : "hub-btn primary",
      text: t("Save correction"),
      onclick: save,
    }) as HTMLButtonElement;

    const cancelBtn = h("button", {
      type: "button",
      class: compact ? "pn-btn plain" : "hub-btn",
      text: t("Cancel"),
      onclick: () => {
        status.clear();
        closeTaskForm(true);
      },
    }) as HTMLButtonElement;

    formSlot.hidden = false;
    formSlot.append(
      h("div", { class: "ev-form-row" }, valueField.el),
      status.el,
      h("div", { class: "ev-form-actions" }, saveBtn, cancelBtn),
    );
    if (cardEditMemoryBtn) {
      setExpanded(cardEditMemoryBtn, true, {
        controls: formSlot,
        controlsIdPrefix: "ev-memory-form",
      });
    }
    taskFormScope.open({
      container: formSlot,
      initialFocus: valueInput,
      trigger: () => cardEditMemoryBtn,
      onEscape: () => closeTaskForm(true),
    });
  }

  function openTaskForm() {
    if (formSlot.childNodes.length > 0) return;
    const draft = item.taskDraft ?? {
      title: item.title,
      dueDate: null,
      dateNote: "Defina o prazo se quiser.",
    };
    const titleField = textInput("Título da tarefa", {
      type: "text",
      value: draft.title,
      inputClass: compact ? "pn-dia-input" : undefined,
    });
    const titleInput = titleField.input;

    // Datas ambíguas ficam em branco para o dono preencher explicitamente.
    const dateField = textInput("Prazo da tarefa", {
      type: "date",
      value: draft.dueDate ?? "",
      inputClass: compact ? "pn-dia-input" : undefined,
    });
    const dateInput = dateField.input;

    const status = fieldErrorSlot({
      class: compact ? "pn-error" : "ev-note ac-error",
      politeness: "assertive",
      hideWhenEmpty: true,
      idPrefix: "ev-task-err",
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
            controls: titleInput,
            focusFirst: true,
            clearOnInput: true,
          });
          return;
        }
        status.clear();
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
      onclick: () => {
        status.clear();
        closeTaskForm(true);
      },
    }) as HTMLButtonElement;

    formSlot.hidden = false;
    if (draft.dateNote) {
      formSlot.append(h("div", { class: "ev-note", text: draft.dateNote }));
    }
    formSlot.append(
      h("div", { class: "ev-form-row" }, titleField.el, dateField.el),
      status.el,
      h("div", { class: "ev-form-actions" }, confirmBtn, cancelBtn),
    );
    if (cardPrimaryBtn) {
      setExpanded(cardPrimaryBtn, true, {
        controls: formSlot,
        controlsIdPrefix: "ev-task-form",
      });
    }
    taskFormScope.open({
      container: formSlot,
      initialFocus: titleInput,
      trigger: () => cardPrimaryBtn,
      onEscape: () => closeTaskForm(true),
    });
  }

  const naoEnviado = rascunhosNaoEnviados.get(item.id);
  if (naoEnviado && !pending) {
    card.append(
      h("div", {
        class: "ev-note",
        text: "Seu texto ainda não foi enviado. Copie se precisar:",
      }),
      h("div", { class: "ev-note", text: naoEnviado }),
    );
  }
  return card;
}
