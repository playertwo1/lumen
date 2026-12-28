// Área principal da aba Agentes (NB1): conversa com o nanobot via ACP v1 stdio.
// Todo texto entra via textContent; nunca HTML cru. Sem nanobot ou Ollama, mostra
// apenas instruções manuais e nunca instala nem baixa nada.

import {
  NanobotBridge,
  type NanobotDelegationStatus,
  type NanobotMessage,
  type NanobotProviderStatus,
  type NanobotStreamEvent,
} from "../core/bridge";
import {
  alertBanner,
  announce,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import {
  findNanobotProvider,
  isNanobotBusy,
  isNanobotReady,
  type NanobotDelegationCard,
  type NanobotDelegationDecision,
  type NanobotToolCall,
  type NanobotViewState,
} from "../core/nanobot";
import { userErrorText } from "../core/user-error";
import { t } from "../i18n/i18n";
import { armedActionButton, h, scrollableRegion } from "../views/dom";
import { type BottomPin, pinToBottom } from "../views/stick-to-bottom";

const DELEGATION_CLICK_GUARD_MS = 600;

export interface NanobotPaneCallbacks {
  onSend: (text: string) => void;
  onStop: () => void;
  onClear: () => void;
  onRetry: () => void;
  onDraftChange: (draft: string) => void;
  onTogglePicker: () => void;
  onSelectProvider: (provider: string) => void;
  onPickerModelChange: (model: string) => void;
  onPickerApiBaseChange: (apiBase: string) => void;
  onSaveModel: (
    provider: string,
    model: string,
    apiBase: string,
    apiKey?: string,
  ) => boolean | Promise<boolean> | undefined;
  onDeleteKey: (provider: string) => void;
  onLogin: (provider: string, model: string) => void;
}

const DELEGATION_STATUS_LABELS: Record<NanobotDelegationStatus, string> = {
  pending: "Aguardando aprovação",
  working: "Trabalhando…",
  started: "Sessão aberta",
  failed: "Falha ao abrir sessão",
  denied: "Negado",
  timed_out: "Expirado sem clique",
  cancelled: "Cancelado",
  paused: "Cancelado pela pausa",
};

function toolCallStatusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case "pending":
      return "pendente";
    case "in_progress":
    case "running":
      return "em andamento";
    case "completed":
    case "done":
      return "concluída";
    case "failed":
    case "error":
      return "falhou";
    default:
      return status;
  }
}

function toolCallItem(tc: NanobotToolCall): HTMLElement {
  const statusText = toolCallStatusLabel(tc.status);
  return h(
    "div",
    {
      class: "pn-nb-tool-call",
      "data-tool-call-id": tc.toolCallId,
      "data-status": tc.status,
    },
    h("span", {
      class: "pn-nb-tool-call-title",
      text: `Ferramenta: ${tc.title}`,
    }),
    h("span", {
      class: "pn-nb-tool-call-status",
      text: statusText,
    }),
  );
}

function sessaoIdCurto(sessaoId: string): string {
  return sessaoId.length > 16 ? `${sessaoId.slice(0, 14)}…` : sessaoId;
}

interface DelegationDecisionUi {
  submitting: NanobotDelegationDecision | null;
  error: string | null;
}

function delegationSignature(
  card: NanobotDelegationCard,
  decisionUi?: DelegationDecisionUi,
): string {
  const submitting =
    card.status === "pending"
      ? (decisionUi?.submitting ?? card.submittingDecision ?? "")
      : "";
  const submitError =
    card.status === "pending"
      ? (decisionUi?.error ?? card.submitError ?? "")
      : "";
  return JSON.stringify([
    card.propostaId,
    card.requestId,
    card.agente,
    card.rotulo,
    card.pasta,
    card.tarefa,
    card.status,
    card.error ?? "",
    card.sessaoId ?? "",
    card.acao ?? "",
    card.permissoes ?? "",
    card.shownAt,
    card.afterMessageId ?? "",
    submitting,
    submitError,
  ]);
}

function delegationStatusLabel(card: NanobotDelegationCard): string {
  if (card.status === "working") {
    return "Trabalhando…";
  }
  if (card.acao === "instrucao" && card.status === "started") {
    return "Instrução enviada";
  }
  if (card.acao === "instrucao" && card.status === "failed") {
    return "Falha ao enviar instrução";
  }
  if (card.acao === "encerrar" && card.status === "started") {
    return "Sessão encerrada";
  }
  if (card.acao === "encerrar" && card.status === "failed") {
    return "Falha ao encerrar sessão";
  }
  return DELEGATION_STATUS_LABELS[card.status] ?? card.status;
}

function delegationPermissionsText(card: NanobotDelegationCard): string | null {
  if (card.permissoes) return card.permissoes;
  if (!card.acao || card.acao === "abrir") {
    return card.agente === "codex"
      ? "Edita arquivos nesta pasta, em caixa de areia sem rede."
      : "Lê e edita arquivos nesta pasta. Não roda comandos.";
  }
  return null;
}

function delegationCard(
  card: NanobotDelegationCard,
  decisionUi: DelegationDecisionUi | undefined,
  onDecide: (
    card: NanobotDelegationCard,
    decision: NanobotDelegationDecision,
  ) => void,
  options?: { silentFailure?: boolean },
): HTMLElement {
  const statusLabel = delegationStatusLabel(card);
  const submitting =
    card.status === "pending"
      ? (decisionUi?.submitting ?? card.submittingDecision ?? null)
      : null;
  const submitError =
    card.status === "pending"
      ? (decisionUi?.error ?? card.submitError ?? null)
      : null;
  const titleText =
    card.acao === "instrucao"
      ? "Próxima instrução na sessão"
      : card.acao === "encerrar"
        ? "Encerramento de sessão"
        : "Pedido de delegação";
  const taskLabel =
    card.acao === "instrucao"
      ? "Instrução:"
      : card.acao === "encerrar"
        ? "Detalhe:"
        : "Tarefa:";
  const guarded = (decision: NanobotDelegationDecision) => () => {
    if (card.status !== "pending" || submitting !== null) return;
    if (performance.now() - card.shownAt < DELEGATION_CLICK_GUARD_MS) return;
    onDecide(card, decision);
  };
  const guardDisabledKey = (ev: Event) => {
    const key = (ev as KeyboardEvent).key;
    if (submitting !== null && (key === "Enter" || key === " ")) {
      ev.preventDefault();
    }
  };

  const actions =
    card.status === "pending"
      ? h(
          "div",
          { class: "pn-nb-delegation-actions" },
          h("button", {
            type: "button",
            class: "pn-btn pn-nb-delegation-deny",
            text: submitting === "deny" ? "Negando…" : "Negar",
            "aria-disabled": submitting !== null ? "true" : undefined,
            onclick: guarded("deny"),
            onkeydown: guardDisabledKey,
          }),
          h("button", {
            type: "button",
            class: "pn-btn primary pn-nb-delegation-approve",
            text: submitting === "allow" ? "Aprovando…" : "Aprovar",
            "aria-disabled": submitting !== null ? "true" : undefined,
            onclick: guarded("allow"),
            onkeydown: guardDisabledKey,
          }),
        )
      : null;

  const errorEl =
    card.status === "failed" && card.error
      ? alertBanner({
          class: "pn-nb-delegation-error",
          text: `Motivo da falha: ${card.error}`,
          dedupeKey: `nanobot-delegation-fail:${card.propostaId}`,
          silent: options?.silentFailure,
        })
      : submitError
        ? alertBanner({
            class: "pn-nb-delegation-error",
            text: submitError,
            dedupeKey: `nanobot-delegation-err:${card.propostaId}`,
          })
        : null;

  const sessionMeta = card.sessaoId
    ? h(
        "div",
        { class: "pn-nb-delegation-meta" },
        h("span", { class: "pn-nb-delegation-label", text: "Sessão: " }),
        h("code", {
          class: "pn-nb-delegation-session",
          title: card.sessaoId,
          text: sessaoIdCurto(card.sessaoId),
        }),
      )
    : null;

  const folderMeta = card.pasta
    ? h(
        "div",
        { class: "pn-nb-delegation-meta" },
        h("span", { class: "pn-nb-delegation-label", text: "Pasta: " }),
        h("code", { class: "pn-nb-delegation-folder", text: card.pasta }),
      )
    : null;

  const permText = delegationPermissionsText(card);
  const permissionsMeta = permText
    ? h(
        "div",
        { class: "pn-nb-delegation-meta pn-nb-delegation-permissions" },
        h("span", { class: "pn-nb-delegation-label", text: "Permissões: " }),
        h("span", { text: permText }),
      )
    : null;

  const taskWrap = card.tarefa
    ? h(
        "div",
        { class: "pn-nb-delegation-task-wrap" },
        h("div", { class: "pn-nb-delegation-label", text: taskLabel }),
        h("div", { class: "pn-nb-delegation-task", text: card.tarefa }),
      )
    : null;

  const cardAttrs: Record<string, string> = {
    class: `pn-nb-delegation pn-nb-delegation-${card.status}`,
    tabindex: "-1",
    "data-proposta-id": card.propostaId,
    "data-request-id": card.requestId,
    "data-status": card.status,
  };
  if (card.sessaoId) cardAttrs["data-sessao-id"] = card.sessaoId;
  if (card.acao) cardAttrs["data-acao"] = card.acao;
  if (submitting) {
    cardAttrs["aria-busy"] = "true";
    cardAttrs["data-submitting"] = submitting;
  }

  return h(
    "div",
    cardAttrs,
    h(
      "div",
      { class: "pn-nb-delegation-head" },
      h(
        "div",
        { class: "pn-nb-delegation-head-left" },
        h("span", {
          class: "pn-nb-delegation-title",
          text: titleText,
        }),
        card.acao === "encerrar"
          ? null
          : h("span", {
              class: "pn-nb-delegation-risk",
              text: "Risco alto",
            }),
      ),
      statusBanner({
        tag: "span",
        class: "pn-nb-delegation-status",
        text: statusLabel,
        silent: true,
      }),
    ),
    h(
      "div",
      { class: "pn-nb-delegation-meta" },
      h("span", { class: "pn-nb-delegation-label", text: "Agente: " }),
      h("span", { class: "pn-nb-delegation-agent", text: card.rotulo }),
    ),
    sessionMeta,
    folderMeta,
    permissionsMeta,
    taskWrap,
    errorEl,
    actions,
  );
}

function classifyNoteKind(
  content: string,
): "resultado" | "encerramento" | "desfecho" {
  if (content.startsWith("Resultado da sessão")) return "resultado";
  if (content.startsWith("Sessão ") && content.includes("encerrada")) {
    return "encerramento";
  }
  return "desfecho";
}

function messageBubble(
  role: string,
  content: string,
  streaming = false,
  streamingId: string | null = null,
): HTMLElement {
  if (role === "note") {
    const kind = classifyNoteKind(content);
    const noteCls =
      kind === "resultado"
        ? "pn-nb-msg note note-result"
        : kind === "encerramento"
          ? "pn-nb-msg note note-closed"
          : "pn-nb-msg note";
    return h(
      "div",
      { class: noteCls, "data-role": "note", "data-note-kind": kind },
      h("div", { class: "pn-nb-msg-text", text: content }),
    );
  }
  const isUser = role === "user";
  const cls = streaming
    ? "pn-nb-msg assistant streaming"
    : isUser
      ? "pn-nb-msg user"
      : "pn-nb-msg assistant";
  const attrs: Record<string, string> = {
    class: cls,
    "data-role": isUser ? "user" : "assistant",
  };
  if (streaming && streamingId) {
    attrs["data-streaming-id"] = streamingId;
  }
  return h("div", attrs, h("div", { class: "pn-nb-msg-text", text: content }));
}

export function patchNanobotStreamingText(
  root: ParentNode,
  state: NanobotViewState,
): boolean {
  if (state.streamingId === null) return false;
  const bubble = root.querySelector(
    ".pn-nb-msg.streaming",
  ) as HTMLElement | null;
  if (!bubble) return false;
  if (bubble.getAttribute("data-streaming-id") !== state.streamingId) {
    return false;
  }
  const textEl = bubble.querySelector(".pn-nb-msg-text") as HTMLElement | null;
  if (!textEl) return false;
  textEl.textContent = state.streamingText || t("Thinking…");
  return true;
}

function setupNotice(
  title: string,
  body: string,
  codeLines: string[],
  configPath: string | null,
  onRetry: () => void,
): HTMLElement {
  return h(
    "div",
    { class: "pn-nb-notice" },
    h("div", { class: "pn-nb-notice-title", text: title }),
    h("p", { class: "pn-nb-notice-body", text: body }),
    h(
      "div",
      { class: "pn-nb-codes" },
      ...codeLines.map((line) =>
        h("code", { class: "pn-nb-code", text: line }),
      ),
    ),
    configPath
      ? h(
          "div",
          { class: "pn-nb-config-path" },
          h("span", { text: `${t("Config file")}: ` }),
          h("code", { text: configPath }),
        )
      : null,
    h(
      "div",
      { class: "pn-nb-notice-actions" },
      h("button", {
        type: "button",
        class: "pn-btn",
        "data-focus-key": "nanobot:retry",
        text: t("Check again"),
        onclick: onRetry,
      }),
    ),
  );
}

function providerLabel(p: NanobotProviderStatus): string {
  return p.id === "custom" ? t("OpenAI-compatible") : p.label;
}

interface ModelPickerHandle {
  readonly el: HTMLElement;
  sync(state: NanobotViewState): void;
  disarm(): boolean;
  destroy(): void;
}

function createModelPicker(
  initialState: NanobotViewState,
  cb: NanobotPaneCallbacks,
): ModelPickerHandle {
  let currentState = initialState;
  let lastProviderId = initialState.pickerProvider;
  let lastProviderIdsKey = "";

  const groups: Array<{
    kind: NanobotProviderStatus["kind"];
    title: string;
    note?: string;
  }> = [
    {
      kind: "oauth",
      title: t("Subscription (login)"),
      note: t("Claude subscription is not available in nanobot: API key only."),
    },
    { kind: "api_key", title: t("API key") },
    { kind: "local", title: t("Local") },
  ];

  let radios: Array<{
    id: string;
    el: HTMLButtonElement;
    badgeEl: HTMLElement | null;
  }> = [];

  const radiogroup = h("div", {
    class: "pn-nb-radiogroup",
    role: "radiogroup",
    "aria-labelledby": "pn-nb-picker-title",
  });

  function buildRadios(providers: NanobotProviderStatus[]) {
    radios = [];
    while (radiogroup.firstChild) radiogroup.firstChild.remove();
    for (const g of groups) {
      const items = providers.filter((p) => p.kind === g.kind);
      const groupLabelId = `pn-nb-picker-group-${g.kind}`;
      const groupEl = h(
        "div",
        { class: "pn-nb-picker-group", "data-group": g.kind },
        h("div", {
          id: groupLabelId,
          class: "pn-nb-picker-group-label",
          text: g.title,
        }),
        g.note ? h("p", { class: "pn-nb-picker-note", text: g.note }) : null,
        h(
          "div",
          {
            class: "pn-nb-provider-list",
            role: "group",
            "aria-labelledby": groupLabelId,
          },
          ...items.map((p) => {
            const badge =
              p.kind !== "local"
                ? h("span", {
                    class: p.configured
                      ? "pn-nb-provider-badge ready"
                      : "pn-nb-provider-badge",
                    text: p.configured ? t("Ready") : t("Set up"),
                  })
                : null;
            const btn = h(
              "button",
              {
                type: "button",
                role: "radio",
                "aria-checked": "false",
                tabindex: "-1",
                class: "pn-nb-provider",
                "data-provider": p.id,
                "data-focus-key": `nanobot:provider:${p.id}`,
                onclick: () => cb.onSelectProvider(p.id),
              },
              h("span", { text: providerLabel(p) }),
              badge,
            ) as HTMLButtonElement;
            radios.push({ id: p.id, el: btn, badgeEl: badge });
            return btn;
          }),
        ),
      );
      radiogroup.append(groupEl);
    }
  }

  radiogroup.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (currentState.pickerBusy || ev.altKey || ev.ctrlKey || ev.metaKey)
      return;
    if (radios.length === 0) return;
    const activeEl = document.activeElement as HTMLElement | null;
    const currentIndex = radios.findIndex(
      (r) => r.el === activeEl || r.el === ev.target,
    );
    if (currentIndex === -1) return;
    let nextIndex = -1;
    if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % radios.length;
    } else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + radios.length) % radios.length;
    } else if (ev.key === "Home") {
      nextIndex = 0;
    } else if (ev.key === "End") {
      nextIndex = radios.length - 1;
    }
    if (nextIndex === -1) return;
    ev.preventDefault();
    for (let i = 0; i < radios.length; i++) {
      const isNext = i === nextIndex;
      radios[i].el.setAttribute("tabindex", isNext ? "0" : "-1");
      radios[i].el.tabIndex = isNext ? 0 : -1;
    }
    const next = radios[nextIndex];
    next.el.focus();
    cb.onSelectProvider(next.id);
  });

  const modelInput = h("input", {
    type: "text",
    class: "pn-nb-field-input pn-nb-model-input",
    "data-focus-key": "nanobot:picker:model",
    "aria-label": t("Model"),
  }) as HTMLInputElement;
  modelInput.addEventListener("input", () => {
    cb.onPickerModelChange(modelInput.value);
  });
  const modelField = h(
    "label",
    { class: "pn-nb-field" },
    h("span", { class: "pn-nb-field-label", text: t("Model") }),
    modelInput,
  );

  const baseInput = h("input", {
    type: "url",
    class: "pn-nb-field-input pn-nb-base-input",
    "data-focus-key": "nanobot:picker:api-base",
    "aria-label": t("API address"),
  }) as HTMLInputElement;
  baseInput.addEventListener("input", () => {
    cb.onPickerApiBaseChange(baseInput.value);
  });
  const baseField = h(
    "label",
    { class: "pn-nb-field" },
    h("span", { class: "pn-nb-field-label", text: t("API address") }),
    baseInput,
  );

  const keyInput = h("input", {
    type: "password",
    autocomplete: "off",
    class: "pn-nb-field-input pn-nb-key-input",
    "data-focus-key": "nanobot:picker:api-key",
    "aria-label": t("API key"),
  }) as HTMLInputElement;
  const keyField = h(
    "label",
    { class: "pn-nb-field" },
    h("span", { class: "pn-nb-field-label", text: t("API key") }),
    keyInput,
  );
  const keyNote = h("p", {
    class: "pn-nb-picker-note pn-nb-key-note",
    text: t(
      "Saved in Credential Manager. Leave blank to keep the current key, or paste a new key to replace it.",
    ),
  });

  const loginBtn = h("button", {
    type: "button",
    class: "pn-btn pn-nb-login-btn",
    "data-focus-key": "nanobot:picker:login",
    text: t("Sign in"),
    onclick: () => {
      const selected = findNanobotProvider(
        currentState.status,
        currentState.pickerProvider,
      );
      if (selected) cb.onLogin(selected.cliName, modelInput.value);
    },
  }) as HTMLButtonElement;

  const saveBtn = h("button", {
    type: "button",
    class: "pn-btn primary pn-nb-save-model-btn",
    "data-focus-key": "nanobot:picker:save-model",
    text: t("Save"),
    onclick: () => {
      const selected = findNanobotProvider(
        currentState.status,
        currentState.pickerProvider,
      );
      if (!selected) return;
      const targetProvider = selected.id;
      const needsBase = selected.requiresApiBase || selected.kind === "local";
      const apiBase = needsBase ? baseInput.value : "";
      const apiKey = selected.kind === "api_key" ? keyInput.value : "";
      const result = cb.onSaveModel(
        targetProvider,
        modelInput.value,
        apiBase,
        apiKey,
      );
      const clearIfSame = (ok: boolean | undefined) => {
        if (
          ok === true &&
          currentState.pickerOpen &&
          currentState.pickerProvider === targetProvider
        ) {
          keyInput.value = "";
        }
      };
      if (typeof result === "boolean") {
        clearIfSame(result);
      } else if (
        result &&
        typeof (result as Promise<boolean>).then === "function"
      ) {
        void (result as Promise<boolean>).then(clearIfSame);
      }
    },
  }) as HTMLButtonElement;

  const deleteKeyBtn = armedActionButton({
    idleText: t("Delete key"),
    armedText: t("Confirm: delete key"),
    manageBusy: false,
    isBusy: () => currentState.pickerBusy,
    attrs: {
      class: "pn-btn pn-nb-delete-key-btn",
      "data-focus-key": "nanobot:picker:delete-key",
    },
    onConfirm: () => {
      const selected = findNanobotProvider(
        currentState.status,
        currentState.pickerProvider,
      );
      if (selected) cb.onDeleteKey(selected.id);
    },
  });

  const actionsRow = h("div", { class: "pn-nb-picker-actions" });
  const formEl = h(
    "div",
    { class: "pn-nb-picker-form" },
    modelField,
    actionsRow,
  );

  let msgBanner: HTMLElement | null = null;
  let msgText: string | null = null;
  let errBanner: HTMLElement | null = null;
  let errText: string | null = null;

  const closeBtn = h("button", {
    type: "button",
    class: "pn-btn",
    "data-focus-key": "nanobot:picker:close",
    text: t("Close"),
    onclick: cb.onTogglePicker,
  }) as HTMLButtonElement;

  const pickerEl = h(
    "div",
    {
      id: "pn-nb-picker",
      class: "pn-nb-picker",
      role: "region",
      "aria-label": t("Choose model and account"),
    },
    h(
      "div",
      { class: "pn-nb-picker-head" },
      h("div", {
        id: "pn-nb-picker-title",
        class: "pn-nb-picker-title",
        text: t("Choose model and account"),
      }),
      closeBtn,
    ),
    radiogroup,
  );

  pickerEl.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    if (deleteKeyBtn.state === "armed") {
      deleteKeyBtn.disarm();
      return;
    }
    cb.onTogglePicker();
  });

  function syncChildrenOrder(parent: HTMLElement, expected: HTMLElement[]) {
    const keep = new Set(expected);
    for (const child of Array.from(parent.children)) {
      if (!keep.has(child as HTMLElement)) {
        child.remove();
      }
    }
    for (let i = 0; i < expected.length; i++) {
      const node = expected[i];
      const currentAtIdx = parent.children[i] ?? null;
      if (currentAtIdx !== node) {
        parent.insertBefore(node, currentAtIdx);
      }
    }
  }

  function sync(state: NanobotViewState) {
    currentState = state;
    const providers = state.status?.providers ?? [];
    const providerIdsKey = providers.map((p) => p.id).join(",");
    const active = document.activeElement as HTMLElement | null;
    const focusWasInsidePicker = Boolean(active && pickerEl.contains(active));

    if (providerIdsKey !== lastProviderIdsKey) {
      buildRadios(providers);
      lastProviderIdsKey = providerIdsKey;
    }

    const selected = findNanobotProvider(state.status, state.pickerProvider);
    const switchedProvider = state.pickerProvider !== lastProviderId;
    if (switchedProvider) {
      lastProviderId = state.pickerProvider;
      keyInput.value = "";
      deleteKeyBtn.disarm();
    }

    const providerById = new Map(providers.map((p) => [p.id, p]));
    let hasTabbableRadio = false;
    for (const r of radios) {
      const p = providerById.get(r.id);
      const isSelected = selected?.id === r.id;
      if (isSelected) hasTabbableRadio = true;
      r.el.setAttribute("aria-checked", String(isSelected));
      r.el.setAttribute("tabindex", isSelected ? "0" : "-1");
      r.el.tabIndex = isSelected ? 0 : -1;
      r.el.className = isSelected ? "pn-nb-provider on" : "pn-nb-provider";
      setDisabled(r.el, state.pickerBusy);
      if (r.badgeEl && p) {
        r.badgeEl.className = p.configured
          ? "pn-nb-provider-badge ready"
          : "pn-nb-provider-badge";
        r.badgeEl.textContent = p.configured ? t("Ready") : t("Set up");
      }
    }
    if (radios.length > 0 && !hasTabbableRadio) {
      radios[0].el.setAttribute("tabindex", "0");
      radios[0].el.tabIndex = 0;
    }

    if (!selected) {
      if (formEl.parentNode) formEl.remove();
      if (!state.pickerMessage) {
        resetBannerDedupe("nanobot-picker-msg", "polite");
      }
      if (!state.pickerError) {
        resetBannerDedupe("nanobot-picker-err", "assertive");
      }
    } else {
      if (formEl.parentNode !== pickerEl) {
        pickerEl.append(formEl);
      }

      modelInput.placeholder = selected.defaultModel;
      modelInput.setAttribute("placeholder", selected.defaultModel);
      setDisabled(modelInput, state.pickerBusy);
      if (switchedProvider || modelInput.value !== state.pickerModel) {
        modelInput.value = state.pickerModel;
      }

      const needsBase = selected.requiresApiBase || selected.kind === "local";
      if (needsBase) {
        const basePlaceholder =
          selected.defaultApiBase || "https://api.example.com/v1";
        baseInput.placeholder = basePlaceholder;
        baseInput.setAttribute("placeholder", basePlaceholder);
        setDisabled(baseInput, state.pickerBusy);
        if (switchedProvider || baseInput.value !== state.pickerApiBase) {
          baseInput.value = state.pickerApiBase;
        }
      }

      const isApiKey = selected.kind === "api_key";
      if (isApiKey) {
        const keyPlaceholder = selected.configured
          ? t("Leave blank to keep the current key")
          : t("API key");
        keyInput.placeholder = keyPlaceholder;
        keyInput.setAttribute("placeholder", keyPlaceholder);
        setDisabled(keyInput, state.pickerBusy);
      }

      if (!state.pickerMessage) {
        resetBannerDedupe("nanobot-picker-msg", "polite");
        if (msgBanner) {
          msgBanner.remove();
          msgBanner = null;
          msgText = null;
        }
      } else if (!msgBanner || msgText !== state.pickerMessage) {
        if (msgBanner) msgBanner.remove();
        msgBanner = statusBanner({
          class: "pn-nb-picker-msg",
          text: state.pickerMessage,
          dedupeKey: "nanobot-picker-msg",
        });
        msgText = state.pickerMessage;
      }

      if (!state.pickerError) {
        resetBannerDedupe("nanobot-picker-err", "assertive");
        if (errBanner) {
          errBanner.remove();
          errBanner = null;
          errText = null;
        }
      } else if (!errBanner || errText !== state.pickerError) {
        if (errBanner) errBanner.remove();
        errBanner = alertBanner({
          class: "pn-nb-picker-err",
          text: state.pickerError,
          dedupeKey: "nanobot-picker-err",
        });
        errText = state.pickerError;
      }

      const expectedActions: HTMLElement[] = [];
      if (selected.kind === "oauth") {
        setDisabled(
          loginBtn,
          state.pickerBusy || !state.status?.nanobotInstalled,
        );
        expectedActions.push(loginBtn);
      }
      setDisabled(saveBtn, state.pickerBusy);
      expectedActions.push(saveBtn);
      if (isApiKey && selected.configured) {
        if (state.pickerBusy) deleteKeyBtn.disarm();
        setDisabled(deleteKeyBtn.el, state.pickerBusy);
        expectedActions.push(deleteKeyBtn.el);
      } else {
        deleteKeyBtn.disarm();
      }
      syncChildrenOrder(actionsRow, expectedActions);

      const expectedFormChildren: HTMLElement[] = [modelField];
      if (needsBase) expectedFormChildren.push(baseField);
      if (isApiKey) expectedFormChildren.push(keyField);
      if (isApiKey && selected.configured) expectedFormChildren.push(keyNote);
      if (msgBanner) expectedFormChildren.push(msgBanner);
      if (errBanner) expectedFormChildren.push(errBanner);
      expectedFormChildren.push(actionsRow);
      syncChildrenOrder(formEl, expectedFormChildren);
    }

    if (focusWasInsidePicker && active) {
      const detached = !pickerEl.contains(active);
      const nowDisabled =
        Boolean((active as HTMLButtonElement).disabled) ||
        active.hasAttribute("disabled");
      if (detached || nowDisabled) {
        closeBtn.focus();
      }
    }
  }

  sync(initialState);

  return {
    el: pickerEl,
    sync,
    disarm() {
      if (deleteKeyBtn.state === "armed") {
        deleteKeyBtn.disarm();
        return true;
      }
      return false;
    },
    destroy() {
      keyInput.value = "";
      deleteKeyBtn.disarm();
      pickerEl.remove();
    },
  };
}

export interface NanobotPaneController {
  readonly el: HTMLElement;
  sync(state: NanobotViewState): void;
  applyEvent(state: NanobotViewState, event: NanobotStreamEvent): void;
  disarmPicker(): boolean;
  followStreaming(state?: NanobotViewState): void;
  stickToBottom(): void;
  destroy(): void;
}

function setDisabled(
  el: HTMLButtonElement | HTMLTextAreaElement | HTMLInputElement,
  disabled: boolean,
) {
  el.disabled = disabled;
  if (disabled) el.setAttribute("disabled", "");
  else el.removeAttribute("disabled");
}

function bannerSignature(state: NanobotViewState): string {
  const s = state.status;
  if (!s) return "none";
  return [
    s.ephemeral ? "1" : "0",
    s.nanobotInstalled ? "1" : "0",
    s.usesLocalOllama ? "1" : "0",
    s.ollamaReachable ? "1" : "0",
    s.configPath ?? "",
  ].join("|");
}

function pickerSignature(state: NanobotViewState): string {
  if (!state.pickerOpen) return "closed";
  const s = state.status;
  const providers = (s?.providers ?? [])
    .map((p) => `${p.id}:${p.configured ? "1" : "0"}:${p.apiBase}`)
    .join(",");
  return [
    state.pickerProvider,
    state.pickerBusy ? "1" : "0",
    state.pickerMessage ?? "",
    state.pickerError ?? "",
    s?.model ?? "",
    s?.nanobotInstalled ? "1" : "0",
    providers,
  ].join("|");
}

export function createNanobotPaneController(
  initialState: NanobotViewState,
  cb: NanobotPaneCallbacks,
): NanobotPaneController {
  let currentState = initialState;
  let destroyed = false;

  const modelBtn = h("button", {
    type: "button",
    class: "pn-btn pn-nb-model-btn",
    "data-focus-key": "nanobot:model-btn",
    "aria-expanded": "false",
    "aria-controls": "pn-nb-picker",
    text: t("Model"),
    onclick: cb.onTogglePicker,
  }) as HTMLButtonElement;

  const clearBtn = armedActionButton({
    idleText: t("Clear conversation"),
    armedText: t("Confirm: clear conversation"),
    manageBusy: false,
    isBusy: () => isNanobotBusy(currentState),
    attrs: {
      class: "pn-btn pn-nb-clear",
      "data-focus-key": "nanobot:clear",
    },
    onConfirm: () => {
      cb.onClear();
    },
  });

  const stopClearBtn = armedActionButton({
    idleText: t("Stop and clear"),
    armedText: t("Confirm: clear conversation"),
    manageBusy: false,
    attrs: {
      class: "pn-btn pn-nb-clear",
      "data-focus-key": "nanobot:clear",
    },
    onConfirm: () => {
      cb.onClear();
    },
  });

  const head = h(
    "div",
    { class: "pn-nb-head" },
    h(
      "div",
      { class: "pn-nb-head-left" },
      h("h2", { class: "pn-title pn-nb-title", text: "nanobot" }),
      modelBtn,
    ),
  );

  const log = scrollableRegion(
    h("div", {
      class: "pn-nb-log",
      "data-focus-key": "nanobot:log",
      role: "log",
      "aria-live": "polite",
    }),
    t("Conversation with nanobot"),
  );
  const pin: BottomPin = pinToBottom(log);

  let emptyEl: HTMLElement | null = null;
  const messageNodes = new Map<string, HTMLElement>();
  let toolCallEls: HTMLElement[] = [];
  const delegationNodes = new Map<
    string,
    { el: HTMLElement; sig: string; status: NanobotDelegationStatus }
  >();
  const delegationDecisions = new Map<string, DelegationDecisionUi>();
  let streamingEl: HTMLElement | null = null;
  let streamingTextEl: HTMLElement | null = null;

  async function decideDelegation(
    card: NanobotDelegationCard,
    decision: NanobotDelegationDecision,
  ) {
    if (destroyed || card.status !== "pending") return;
    const prev = delegationDecisions.get(card.requestId);
    if (prev?.submitting) return;
    delegationDecisions.set(card.requestId, {
      submitting: decision,
      error: null,
    });
    resetBannerDedupe(`nanobot-delegation-err:${card.propostaId}`, "assertive");
    announce(decision === "allow" ? "Aprovando…" : "Negando…", {
      politeness: "polite",
    });
    syncMessages(currentState);
    try {
      const aceita = await NanobotBridge.approvalDecision(
        card.requestId,
        decision,
      );
      if (aceita === false) throw new Error("Este pedido já expirou.");
    } catch (err) {
      if (destroyed) return;
      const latest = currentState.delegations.find(
        (d) => d.requestId === card.requestId,
      );
      if (latest?.status !== "pending") return;
      delegationDecisions.set(card.requestId, {
        submitting: null,
        error: userErrorText(
          err,
          "Não foi possível enviar a decisão. Tente novamente.",
        ),
      });
      syncMessages(currentState);
    }
  }

  let pickerCtrl: ModelPickerHandle | null = null;
  let lastPickerKey = "closed";

  let bannerEls: HTMLElement[] = [];
  let lastBannerKey = "";

  let errorEl: HTMLElement | null = null;
  let errorTextEl: HTMLElement | null = null;
  let retryBtn: HTMLButtonElement | null = null;

  const textarea = h("textarea", {
    class: "pn-nb-input",
    "data-focus-key": "nanobot:input",
    rows: "2",
    placeholder: t("Ask nanobot or request work for your agents…"),
    "aria-label": t("nanobot message"),
  }) as HTMLTextAreaElement;

  const updateSendDisabled = () => {
    const ready = isNanobotReady(currentState.status);
    setDisabled(sendBtn, !ready || !textarea.value.trim());
  };

  const submit = () => {
    const text = textarea.value.trim();
    if (
      !text ||
      isNanobotBusy(currentState) ||
      !isNanobotReady(currentState.status)
    ) {
      return;
    }
    textarea.value = "";
    cb.onDraftChange("");
    updateSendDisabled();
    cb.onSend(text);
  };

  const sendBtn = h("button", {
    type: "button",
    class: "pn-btn primary pn-nb-send",
    "data-focus-key": "nanobot:action",
    text: t("Send"),
    onclick: submit,
  }) as HTMLButtonElement;

  const stopBtn = h("button", {
    type: "button",
    class: "pn-btn pn-nb-stop",
    "data-focus-key": "nanobot:action",
    text: t("Stop"),
    onclick: cb.onStop,
  }) as HTMLButtonElement;

  let activeActionBtn: HTMLButtonElement = sendBtn;

  textarea.addEventListener("input", () => {
    cb.onDraftChange(textarea.value);
    if (activeActionBtn === sendBtn) updateSendDisabled();
  });
  textarea.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      submit();
    }
  });

  const composer = h(
    "form",
    {
      class: "pn-nb-composer",
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        submit();
      },
    },
    textarea,
    sendBtn,
  );

  const root = h(
    "section",
    {
      class: "pn-nb",
      "aria-label": t("Conversation with nanobot"),
    },
    head,
    log,
    composer,
  );

  function ensureEmptyNotice() {
    if (!emptyEl) {
      emptyEl = h("div", {
        class: "pn-nb-empty",
        text: t(
          "Start a conversation with nanobot. Work requests for Claude, Codex or agy appear as a card and only run after your click.",
        ),
      });
    }
    if (emptyEl.parentNode !== log) {
      log.append(emptyEl);
    }
  }

  function removeEmptyNotice() {
    if (emptyEl?.parentNode) emptyEl.remove();
  }

  function removeStreamingBubble() {
    if (streamingEl) {
      streamingEl.remove();
      streamingEl = null;
      streamingTextEl = null;
    }
  }

  function ensureStreamingBubble(text: string, streamingId: string | null) {
    removeEmptyNotice();
    const display = text || t("Thinking…");
    if (!streamingEl) {
      streamingEl = messageBubble("assistant", display, true, streamingId);
      streamingTextEl = streamingEl.firstElementChild as HTMLElement | null;
      log.append(streamingEl);
      return;
    }
    if (streamingId) {
      streamingEl.setAttribute("data-streaming-id", streamingId);
    } else {
      streamingEl.removeAttribute("data-streaming-id");
    }
    if (streamingTextEl) streamingTextEl.textContent = display;
    if (log.children[log.children.length - 1] !== streamingEl) {
      log.append(streamingEl);
    }
  }

  function syncHeader(state: NanobotViewState) {
    const busy = isNanobotBusy(state);
    const hasMessages =
      state.messages.length > 0 ||
      state.streamingId !== null ||
      state.delegations.length > 0 ||
      state.toolCalls.length > 0;
    const modelButtonText = state.status?.model
      ? `${t("Model")}: ${state.status.model}`
      : t("Model");
    modelBtn.textContent = modelButtonText;
    modelBtn.className = state.pickerOpen
      ? "pn-btn primary pn-nb-model-btn"
      : "pn-btn pn-nb-model-btn";
    modelBtn.setAttribute("aria-expanded", String(state.pickerOpen));

    if (busy) {
      clearBtn.disarm();
      if (clearBtn.el.parentNode) clearBtn.el.remove();
      if (stopClearBtn.el.parentNode !== head) head.append(stopClearBtn.el);
      if (stopClearBtn.state === "idle") {
        stopClearBtn.setIdleText(t("Stop and clear"));
      }
    } else if (hasMessages) {
      stopClearBtn.disarm();
      if (stopClearBtn.el.parentNode) stopClearBtn.el.remove();
      if (clearBtn.el.parentNode !== head) head.append(clearBtn.el);
      setDisabled(clearBtn.el, false);
      if (clearBtn.state === "idle") {
        clearBtn.setIdleText(t("Clear conversation"));
      }
    } else {
      clearBtn.disarm();
      stopClearBtn.disarm();
      if (clearBtn.el.parentNode) clearBtn.el.remove();
      if (stopClearBtn.el.parentNode) stopClearBtn.el.remove();
    }
  }

  function syncPicker(state: NanobotViewState) {
    const nextKey = pickerSignature(state);
    if (nextKey === lastPickerKey) return;
    lastPickerKey = nextKey;
    if (!state.pickerOpen) {
      resetBannerDedupe("nanobot-picker-msg", "polite");
      resetBannerDedupe("nanobot-picker-err", "assertive");
      if (pickerCtrl) {
        pickerCtrl.destroy();
        pickerCtrl = null;
      }
      return;
    }
    if (!pickerCtrl) {
      pickerCtrl = createModelPicker(state, cb);
      const anchor = bannerEls[0] ?? log;
      root.insertBefore(pickerCtrl.el, anchor);
    } else {
      pickerCtrl.sync(state);
    }
  }

  function syncBanners(state: NanobotViewState) {
    const nextKey = bannerSignature(state);
    if (nextKey === lastBannerKey) return;
    lastBannerKey = nextKey;
    for (const el of bannerEls) el.remove();
    bannerEls = [];
    const status = state.status;
    if (status?.ephemeral) {
      bannerEls.push(
        statusBanner({
          class: "pn-nb-ephemeral",
          text: t(
            "System vault unavailable: this conversation stays in memory only.",
          ),
          dedupeKey: "nanobot-ephemeral",
        }),
      );
    } else {
      resetBannerDedupe("nanobot-ephemeral", "polite");
    }
    if (status && !status.nanobotInstalled) {
      bannerEls.push(
        setupNotice(
          t("nanobot is not installed"),
          t(
            "Lumen does not install nanobot or download models automatically. Install it manually in your terminal and check again.",
          ),
          ["uv tool install nanobot-ai", "pip install nanobot-ai"],
          status.configPath,
          cb.onRetry,
        ),
      );
    } else if (status?.usesLocalOllama && !status.ollamaReachable) {
      bannerEls.push(
        setupNotice(
          t("Ollama is not reachable locally"),
          t(
            "Start Ollama locally (ollama serve) and pull a model (for example: ollama pull llama3.2). Lumen never downloads models automatically. You can change the model in config.json.",
          ),
          ["ollama serve", "ollama pull llama3.2"],
          status.configPath,
          cb.onRetry,
        ),
      );
    }
    for (const el of bannerEls) {
      root.insertBefore(el, log);
    }
  }

  function syncMessages(state: NanobotViewState) {
    const messages = state.messages as NanobotMessage[];
    const hasItems =
      messages.length > 0 ||
      state.streamingId !== null ||
      state.delegations.length > 0 ||
      state.toolCalls.length > 0;
    if (!hasItems) {
      const active = document.activeElement as HTMLElement | null;
      const focusedRemovedDelegation =
        active !== null &&
        [...delegationNodes.values()].some((entry) =>
          entry.el.contains(active),
        );
      for (const el of messageNodes.values()) el.remove();
      messageNodes.clear();
      for (const el of toolCallEls) el.remove();
      toolCallEls = [];
      for (const [id, entry] of delegationNodes) {
        resetBannerDedupe(`nanobot-delegation-err:${id}`, "assertive");
        resetBannerDedupe(`nanobot-delegation-fail:${id}`, "assertive");
        entry.el.remove();
      }
      delegationNodes.clear();
      delegationDecisions.clear();
      removeStreamingBubble();
      ensureEmptyNotice();
      if (focusedRemovedDelegation) {
        textarea.focus();
      }
      return;
    }
    removeEmptyNotice();

    const nextIds = new Set(messages.map((m) => m.id));
    for (const [id, el] of messageNodes) {
      if (!nextIds.has(id)) {
        el.remove();
        messageNodes.delete(id);
      }
    }

    for (const el of toolCallEls) el.remove();
    toolCallEls = state.toolCalls.map((tc) => toolCallItem(tc));

    const nextDelegationIds = new Set(
      state.delegations.map((c) => c.propostaId),
    );
    const pendingReqIds = new Set(
      state.delegations
        .filter((c) => c.status === "pending")
        .map((c) => c.requestId),
    );
    for (const reqId of delegationDecisions.keys()) {
      if (!pendingReqIds.has(reqId)) {
        delegationDecisions.delete(reqId);
      }
    }
    const activeBeforeRemove = document.activeElement as HTMLElement | null;
    let removedFocusedDelegation = false;
    for (const [id, entry] of delegationNodes) {
      if (!nextDelegationIds.has(id)) {
        if (activeBeforeRemove && entry.el.contains(activeBeforeRemove)) {
          removedFocusedDelegation = true;
        }
        resetBannerDedupe(`nanobot-delegation-err:${id}`, "assertive");
        resetBannerDedupe(`nanobot-delegation-fail:${id}`, "assertive");
        entry.el.remove();
        delegationNodes.delete(id);
      }
    }
    if (removedFocusedDelegation) {
      textarea.focus();
    }
    const anchoredDelegations = new Map<string, HTMLElement[]>();
    const trailingDelegationEls: HTMLElement[] = [];
    for (const card of state.delegations) {
      const decisionUi = delegationDecisions.get(card.requestId);
      const sig = delegationSignature(card, decisionUi);
      let entry = delegationNodes.get(card.propostaId);
      if (!entry) {
        entry = {
          el: delegationCard(
            card,
            decisionUi,
            (c, d) => {
              void decideDelegation(c, d);
            },
            { silentFailure: true },
          ),
          sig,
          status: card.status,
        };
        delegationNodes.set(card.propostaId, entry);
      } else if (entry.sig !== sig) {
        const active = document.activeElement as HTMLElement | null;
        const hadFocus = Boolean(active && entry.el.contains(active));
        const focusCls = hadFocus
          ? active?.classList.contains("pn-nb-delegation-approve")
            ? ".pn-nb-delegation-approve"
            : active?.classList.contains("pn-nb-delegation-deny")
              ? ".pn-nb-delegation-deny"
              : null
          : null;
        const prevStatus = entry.status;
        const nextEl = delegationCard(card, decisionUi, (c, d) => {
          void decideDelegation(c, d);
        });
        entry.el.replaceWith(nextEl);
        if (hadFocus) {
          const target =
            (focusCls
              ? (nextEl.querySelector(focusCls) as HTMLElement | null)
              : null) ?? nextEl;
          target.focus();
        }
        if (
          prevStatus !== card.status &&
          !(card.status === "failed" && card.error)
        ) {
          announce(delegationStatusLabel(card), { politeness: "polite" });
        }
        entry = { el: nextEl, sig, status: card.status };
        delegationNodes.set(card.propostaId, entry);
      }
      if (card.afterMessageId && nextIds.has(card.afterMessageId)) {
        const bucket = anchoredDelegations.get(card.afterMessageId);
        if (bucket) bucket.push(entry.el);
        else anchoredDelegations.set(card.afterMessageId, [entry.el]);
      } else {
        trailingDelegationEls.push(entry.el);
      }
    }

    const expectedNodes: HTMLElement[] = [];
    for (const msg of messages) {
      let node = messageNodes.get(msg.id);
      if (!node) {
        node = messageBubble(msg.role, msg.content);
        messageNodes.set(msg.id, node);
      } else {
        const textEl = node.firstElementChild as HTMLElement | null;
        if (textEl && textEl.textContent !== msg.content) {
          textEl.textContent = msg.content;
        }
      }
      expectedNodes.push(node);
      const anchored = anchoredDelegations.get(msg.id);
      if (anchored) expectedNodes.push(...anchored);
    }
    expectedNodes.push(...toolCallEls, ...trailingDelegationEls);

    for (let i = 0; i < expectedNodes.length; i++) {
      const node = expectedNodes[i];
      const currentAtIdx = log.children[i] ?? null;
      if (currentAtIdx !== node) {
        log.insertBefore(node, currentAtIdx);
      }
    }

    if (state.streamingId !== null) {
      ensureStreamingBubble(state.streamingText, state.streamingId);
    } else {
      removeStreamingBubble();
    }
  }

  function syncError(state: NanobotViewState) {
    const loadFailed = state.loaded && !state.loading && state.status === null;
    const message =
      state.error ?? (loadFailed ? t("Could not load nanobot.") : null);
    if (!message) {
      resetBannerDedupe("nanobot:error", "assertive");
      if (errorEl) {
        errorEl.remove();
        errorEl = null;
        errorTextEl = null;
        retryBtn = null;
      }
      return;
    }
    const showRetry = state.status === null;
    if (!errorEl) {
      errorTextEl = h("span", {
        class: "pn-nb-error-text",
        text: message,
      });
      errorEl = alertBanner(
        {
          class: "pn-nb-error",
          dedupeKey: "nanobot:error",
        },
        errorTextEl,
      );
      root.insertBefore(errorEl, composer);
    } else if (errorTextEl && errorTextEl.textContent !== message) {
      errorTextEl.textContent = message;
      announce(message, { politeness: "assertive" });
    }

    if (showRetry) {
      if (!retryBtn) {
        retryBtn = h("button", {
          type: "button",
          class: "pn-btn pn-nb-retry",
          text: t("Retry"),
          onclick: cb.onRetry,
        }) as HTMLButtonElement;
      }
      if (retryBtn.parentNode !== errorEl) {
        errorEl.append(retryBtn);
      }
    } else if (retryBtn?.parentNode) {
      retryBtn.remove();
    }
  }

  function syncComposer(state: NanobotViewState) {
    const busy = isNanobotBusy(state);
    const ready = isNanobotReady(state.status);
    const active = document.activeElement as HTMLElement | null;
    const focusOnComposerInput = active === textarea;
    const focusOnActionBtn = active === activeActionBtn;
    setDisabled(textarea, busy || !ready);
    if (textarea.value !== state.draft) {
      textarea.value = state.draft;
    }
    const desiredBtn = busy ? stopBtn : sendBtn;
    if (activeActionBtn !== desiredBtn) {
      activeActionBtn.replaceWith(desiredBtn);
      activeActionBtn = desiredBtn;
    }
    if (!busy) updateSendDisabled();
    if (focusOnComposerInput && (busy || !ready)) {
      if (!desiredBtn.disabled) desiredBtn.focus();
      else modelBtn.focus();
    } else if (focusOnActionBtn && desiredBtn.disabled) {
      if (!textarea.disabled) textarea.focus();
      else modelBtn.focus();
    } else if (focusOnActionBtn && document.activeElement !== desiredBtn) {
      desiredBtn.focus();
    }
  }

  function sync(state: NanobotViewState) {
    if (destroyed) return;
    currentState = state;
    syncHeader(state);
    syncPicker(state);
    syncBanners(state);
    syncMessages(state);
    syncError(state);
    syncComposer(state);
  }

  function followIfNearBottom() {
    const gap = log.scrollHeight - log.scrollTop - (log.clientHeight || 0);
    if (log.scrollHeight > 0 && gap >= 80) return;
    pin.follow();
  }

  function applyEvent(state: NanobotViewState, event: NanobotStreamEvent) {
    if (destroyed) return;
    currentState = state;
    if (event.kind === "delta") {
      const created = !streamingEl;
      ensureStreamingBubble(state.streamingText, state.streamingId);
      if (created) {
        syncHeader(state);
        syncComposer(state);
      }
      followIfNearBottom();
      return;
    }
    if (event.kind === "start") {
      ensureStreamingBubble(state.streamingText, state.streamingId);
      syncError(state);
      syncHeader(state);
      syncComposer(state);
      followIfNearBottom();
      return;
    }
    if (event.kind === "done") {
      removeStreamingBubble();
      syncMessages(state);
      syncError(state);
      syncHeader(state);
      syncComposer(state);
      followIfNearBottom();
      return;
    }
    if (
      event.kind === "tool_call" ||
      event.kind === "tool_call_update" ||
      event.kind === "delegation_status"
    ) {
      syncMessages(state);
      syncHeader(state);
      syncComposer(state);
      followIfNearBottom();
      return;
    }
    if (event.kind === "note") {
      syncMessages(state);
      syncHeader(state);
      followIfNearBottom();
      return;
    }
    if (event.kind === "error") {
      removeStreamingBubble();
      syncMessages(state);
      syncError(state);
      syncHeader(state);
      syncComposer(state);
      followIfNearBottom();
      return;
    }
    sync(state);
  }

  sync(initialState);

  return {
    el: root,
    sync,
    applyEvent,
    disarmPicker() {
      return pickerCtrl?.disarm() ?? false;
    },
    followStreaming(state?: NanobotViewState) {
      if (destroyed) return;
      if (state) currentState = state;
      followIfNearBottom();
    },
    stickToBottom() {
      if (!destroyed) pin.stick();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      pin.destroy();
      clearBtn.disarm();
      stopClearBtn.disarm();
      messageNodes.clear();
      toolCallEls = [];
      delegationNodes.clear();
      streamingEl = null;
      streamingTextEl = null;
      if (pickerCtrl) {
        pickerCtrl.destroy();
        pickerCtrl = null;
      }
      bannerEls = [];
      errorEl = null;
      errorTextEl = null;
      retryBtn = null;
    },
  };
}

export function nanobotPane(
  state: NanobotViewState,
  cb: NanobotPaneCallbacks,
): HTMLElement {
  return createNanobotPaneController(state, cb).el;
}
