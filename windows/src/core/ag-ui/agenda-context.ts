export interface AgendaBusyBlock {
  startMs: number;
  endMs: number;
  source: string;
}

export interface AgendaFreeSlot {
  startMs: number;
  endMs: number;
  timezone: string;
}

export interface AgendaCheckResult {
  timezone: string;
  available: boolean;
  ambiguous: boolean;
  conflict: boolean;
  slots: AgendaFreeSlot[];
  missingSources: string[];
}

/**
 * AU7 — Cruza disponibilidade e conflitos sem criar evento.
 * Retorna até 2 horários livres quando possível.
 */
export function checkAgendaSlots(params: {
  dayStartMs: number;
  dayEndMs: number;
  durationMs: number;
  timezone: string;
  busy: readonly AgendaBusyBlock[];
  missingSources?: readonly string[];
  ambiguous?: boolean;
}): AgendaCheckResult {
  const missingSources = [...(params.missingSources ?? [])];
  if (params.ambiguous) {
    return {
      timezone: params.timezone,
      available: false,
      ambiguous: true,
      conflict: false,
      slots: [],
      missingSources,
    };
  }

  const sorted = [...params.busy].sort((a, b) => a.startMs - b.startMs);
  const slots: AgendaFreeSlot[] = [];
  let cursor = params.dayStartMs;

  for (const b of sorted) {
    if (b.startMs - cursor >= params.durationMs && slots.length < 2) {
      slots.push({
        startMs: cursor,
        endMs: cursor + params.durationMs,
        timezone: params.timezone,
      });
    }
    if (b.endMs > cursor) cursor = b.endMs;
  }
  if (params.dayEndMs - cursor >= params.durationMs && slots.length < 2) {
    slots.push({
      startMs: cursor,
      endMs: cursor + params.durationMs,
      timezone: params.timezone,
    });
  }

  return {
    timezone: params.timezone,
    available: slots.length > 0,
    ambiguous: false,
    conflict: slots.length === 0,
    slots,
    missingSources,
  };
}
