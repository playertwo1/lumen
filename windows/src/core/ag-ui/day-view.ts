import { sanitizeExternalText } from "./sanitizer";

export type DaySourceId = "github" | "mail" | "whatsapp" | "agenda" | "tasks";

export interface DaySourceItem {
  source: DaySourceId;
  id: string;
  title: string;
  reason: string;
  url?: string;
  updatedAtMs: number;
  priority: 1 | 2 | 3;
}

export interface DaySourceStatus {
  source: DaySourceId;
  ok: boolean;
  error?: string;
}

export interface DayViewResult {
  items: DaySourceItem[];
  sourceStatuses: DaySourceStatus[];
  generatedAtMs: number;
}

/**
 * AU9 — Combina somente fontes aprovadas pelo dono.
 * - Nunca funde pessoas só pelo nome.
 * - Falha ou lentidão em uma fonte nunca oculta pendências de outras.
 */
export function buildDayView(params: {
  approvedSources: readonly DaySourceId[];
  items: readonly DaySourceItem[];
  statuses: readonly DaySourceStatus[];
  nowMs?: number;
}): DayViewResult {
  const allowed = new Set(params.approvedSources);
  const items = params.items
    .filter((i) => allowed.has(i.source))
    .map((i) => ({
      ...i,
      title: sanitizeExternalText(i.title, 160),
      reason: sanitizeExternalText(i.reason, 180),
    }))
    .sort((a, b) => a.priority - b.priority || b.updatedAtMs - a.updatedAtMs);

  const sourceStatuses = params.statuses
    .filter((s) => allowed.has(s.source))
    .map((s) => ({
      ...s,
      ...(s.error ? { error: sanitizeExternalText(s.error, 140) } : {}),
    }));

  return {
    items,
    sourceStatuses,
    generatedAtMs: params.nowMs ?? Date.now(),
  };
}
