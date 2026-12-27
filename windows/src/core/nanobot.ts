// Estado puro da conversa com o nanobot (NB1) para testar no Node sem DOM.

import type {
  NanobotDelegationEvent,
  NanobotMessage,
  NanobotProviderStatus,
  NanobotStatus,
  NanobotStreamEvent,
  NanobotToolCallEvent,
} from "./bridge";

export type NanobotDelegationDecision = "allow" | "deny";

const EXTERNAL_DELEGATION_TOOLS = new Set([
  "propor_delegacao",
  "propor_instrucao_sessao",
  "encerrar_sessao_agente",
]);

export function isExternalDelegationTool(
  tool: string | null | undefined,
): boolean {
  return typeof tool === "string" && EXTERNAL_DELEGATION_TOOLS.has(tool);
}
export interface NanobotDelegationCard extends NanobotDelegationEvent {
  shownAt: number;
  afterMessageId?: string | null;
  submittingDecision?: NanobotDelegationDecision | null;
  submitError?: string | null;
}

export interface NanobotToolCall {
  toolCallId: string;
  title: string;
  status: string;
  kind: string | null;
}

export interface NanobotViewState {
  loaded: boolean;
  loading: boolean;
  status: NanobotStatus | null;
  messages: NanobotMessage[];
  delegations: NanobotDelegationCard[];
  toolCalls: NanobotToolCall[];
  streamingId: string | null;
  streamingText: string;
  draft: string;
  error: string | null;
  pickerOpen: boolean;
  pickerProvider: string;
  pickerModel: string;
  pickerApiBase: string;
  pickerBusy: boolean;
  pickerMessage: string | null;
  pickerError: string | null;
}

export function createNanobotViewState(): NanobotViewState {
  return {
    loaded: false,
    loading: false,
    status: null,
    messages: [],
    delegations: [],
    toolCalls: [],
    streamingId: null,
    streamingText: "",
    draft: "",
    error: null,
    pickerOpen: false,
    pickerProvider: "ollama",
    pickerModel: "ollama/llama3.2",
    pickerApiBase: "",
    pickerBusy: false,
    pickerMessage: null,
    pickerError: null,
  };
}

function nowTimestamp(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function hydrateNanobotDelegations(
  prev: NanobotDelegationCard[],
  incoming: NanobotDelegationEvent[] | undefined,
  now = nowTimestamp(),
): NanobotDelegationCard[] {
  if (incoming == null) return prev;
  if (incoming.length === 0) return [];
  const prevById = new Map(prev.map((d) => [d.propostaId, d]));
  return incoming.map((ev) => {
    const existing = prevById.get(ev.propostaId);
    const pending = ev.status === "pending";
    return {
      ...ev,
      pasta: ev.pasta || existing?.pasta || "",
      tarefa: ev.tarefa || existing?.tarefa || "",
      shownAt: existing?.shownAt ?? now,
      afterMessageId: existing?.afterMessageId ?? null,
      submittingDecision: pending
        ? (existing?.submittingDecision ?? null)
        : null,
      submitError: pending ? (existing?.submitError ?? null) : null,
    };
  });
}

const MAX_TOOL_CALLS = 20;

function upsertToolCall(
  list: NanobotToolCall[],
  ev: NanobotToolCallEvent,
): NanobotToolCall[] {
  const idx = list.findIndex((item) => item.toolCallId === ev.toolCallId);
  if (idx >= 0) {
    const existing = list[idx];
    const updated: NanobotToolCall = {
      toolCallId: existing.toolCallId,
      title: ev.title ?? existing.title,
      status: ev.status ?? existing.status,
      kind: ev.kind ?? existing.kind,
    };
    const next = list.slice();
    next[idx] = updated;
    return next;
  }
  const next = [
    ...list,
    {
      toolCallId: ev.toolCallId,
      title: ev.title ?? "ferramenta",
      status: ev.status ?? "pending",
      kind: ev.kind ?? null,
    },
  ];
  return next.length > MAX_TOOL_CALLS
    ? next.slice(next.length - MAX_TOOL_CALLS)
    : next;
}

function upsertDelegation(
  list: NanobotDelegationCard[],
  ev: NanobotDelegationEvent,
  now: number,
  afterMessageId: string | null,
): NanobotDelegationCard[] {
  const idx = list.findIndex((item) => item.propostaId === ev.propostaId);
  const pending = ev.status === "pending";
  if (idx >= 0) {
    const existing = list[idx];
    const next = list.slice();
    next[idx] = {
      ...ev,
      pasta: ev.pasta || existing.pasta,
      tarefa: ev.tarefa || existing.tarefa,
      shownAt: existing.shownAt,
      afterMessageId: existing.afterMessageId ?? afterMessageId,
      submittingDecision: pending
        ? (existing.submittingDecision ?? null)
        : null,
      submitError: pending ? (existing.submitError ?? null) : null,
    };
    return next;
  }
  const next = [
    ...list,
    {
      ...ev,
      shownAt: now,
      afterMessageId,
      submittingDecision: null,
      submitError: null,
    },
  ];
  return next.length > 10 ? next.slice(next.length - 10) : next;
}

export function beginNanobotDelegationDecision(
  state: NanobotViewState,
  requestId: string,
  decision: NanobotDelegationDecision,
): NanobotViewState {
  const idx = state.delegations.findIndex(
    (item) => item.requestId === requestId,
  );
  if (idx < 0) return state;
  const card = state.delegations[idx];
  if (card.status !== "pending" || card.submittingDecision) return state;
  const delegations = state.delegations.slice();
  delegations[idx] = {
    ...card,
    submittingDecision: decision,
    submitError: null,
  };
  return { ...state, delegations };
}

export function failNanobotDelegationDecision(
  state: NanobotViewState,
  requestId: string,
  error: string,
): NanobotViewState {
  const idx = state.delegations.findIndex(
    (item) => item.requestId === requestId,
  );
  if (idx < 0) return state;
  const card = state.delegations[idx];
  if (card.status !== "pending") return state;
  const delegations = state.delegations.slice();
  delegations[idx] = {
    ...card,
    submittingDecision: null,
    submitError: error,
  };
  return { ...state, delegations };
}

export function findNanobotProvider(
  status: NanobotStatus | null,
  providerId: string,
): NanobotProviderStatus | null {
  if (!status?.providers?.length) return null;
  return (
    status.providers.find(
      (p) => p.id === providerId || p.cliName === providerId,
    ) ?? null
  );
}

export function openNanobotPicker(state: NanobotViewState): NanobotViewState {
  const status = state.status;
  const activeId = status?.provider || "ollama";
  const def = findNanobotProvider(status, activeId);
  return {
    ...state,
    pickerOpen: true,
    pickerProvider: def?.id ?? activeId,
    pickerModel: status?.model || def?.defaultModel || "",
    pickerApiBase: def?.apiBase || def?.defaultApiBase || "",
    pickerMessage: null,
    pickerError: null,
  };
}

export function selectNanobotProvider(
  state: NanobotViewState,
  providerId: string,
): NanobotViewState {
  const def = findNanobotProvider(state.status, providerId);
  const current = state.status?.provider === def?.id;
  return {
    ...state,
    pickerProvider: def?.id ?? providerId,
    pickerModel: current
      ? state.status?.model || def?.defaultModel || ""
      : def?.defaultModel || "",
    pickerApiBase: def?.apiBase || def?.defaultApiBase || "",
    pickerMessage: null,
    pickerError: null,
  };
}

export function applyNanobotEvent(
  state: NanobotViewState,
  event: NanobotStreamEvent,
  now = nowTimestamp(),
): NanobotViewState {
  const status = state.status ? { ...state.status } : null;
  if (event.kind === "start") {
    if (status) status.busy = true;
    return {
      ...state,
      status,
      toolCalls: [],
      streamingId: event.messageId ?? "streaming",
      streamingText: "",
      error: null,
    };
  }
  if (event.kind === "delta") {
    const chunk = event.text ?? "";
    if (!chunk) return state;
    if (status) status.busy = true;
    return {
      ...state,
      status,
      streamingId: event.messageId ?? state.streamingId ?? "streaming",
      streamingText: state.streamingText + chunk,
    };
  }
  if (event.kind === "tool_call" || event.kind === "tool_call_update") {
    if (!event.toolCall) return state;
    if (status) status.busy = true;
    return {
      ...state,
      status,
      toolCalls: upsertToolCall(state.toolCalls, event.toolCall),
    };
  }
  if (event.kind === "delegation_status") {
    if (!event.delegation) return state;
    const anchorId = state.messages.at(-1)?.id ?? null;
    return {
      ...state,
      delegations: upsertDelegation(
        state.delegations,
        event.delegation,
        now,
        anchorId,
      ),
    };
  }
  if (event.kind === "done") {
    if (status) status.busy = false;
    const text = event.text ?? state.streamingText;
    const id = event.messageId ?? state.streamingId ?? `nb-${Date.now()}`;
    const alreadySaved = state.messages.some((m) => m.id === id);
    const messages =
      text && !alreadySaved
        ? [
            ...state.messages,
            { id, role: "assistant", content: text, ts: Date.now() },
          ]
        : state.messages;
    return {
      ...state,
      status,
      messages,
      toolCalls: [],
      streamingId: null,
      streamingText: "",
      error: null,
    };
  }
  if (event.kind === "note") {
    const text = event.text ?? "";
    const id = event.messageId ?? `nb-note-${Date.now()}`;
    const alreadySaved = state.messages.some((m) => m.id === id);
    if (!text || alreadySaved) return state;
    return {
      ...state,
      messages: [
        ...state.messages,
        { id, role: "note", content: text, ts: Date.now() },
      ],
    };
  }
  if (event.kind === "error") {
    if (status) status.busy = false;
    return {
      ...state,
      status,
      toolCalls: [],
      streamingId: null,
      streamingText: "",
      error: event.error ?? "Erro no nanobot.",
    };
  }
  return state;
}

export function isNanobotReady(status: NanobotStatus | null): boolean {
  if (!status) return false;
  if (!status.nanobotInstalled) return false;
  if (status.usesLocalOllama && !status.ollamaReachable) return false;
  return true;
}

export function isNanobotBusy(state: NanobotViewState): boolean {
  return Boolean(state.status?.busy || state.streamingId !== null);
}
