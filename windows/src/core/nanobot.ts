// Estado puro da conversa com o nanobot (NB1) para testar no Node sem DOM.

import type {
  NanobotMessage,
  NanobotProviderStatus,
  NanobotStatus,
  NanobotStreamEvent,
} from "./bridge";

export interface NanobotViewState {
  loaded: boolean;
  loading: boolean;
  status: NanobotStatus | null;
  messages: NanobotMessage[];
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
): NanobotViewState {
  const status = state.status ? { ...state.status } : null;
  if (event.kind === "start") {
    if (status) status.busy = true;
    return {
      ...state,
      status,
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
