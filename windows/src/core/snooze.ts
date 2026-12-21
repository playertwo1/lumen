// Durações predefinidas de adiamento ("Depois") compartilhadas entre Esperando você,
// Vigia Hub e Ilha Dinâmica. Todas as durações respeitam os limites da política local
// (5 minutos a 24 horas) e nunca persistem texto pessoal.

/** Duração padrão do botão "Depois": 1 hora. */
export const DEFAULT_SNOOZE_MS = 60 * 60_000;
/** Limite mínimo de adiamento local: 5 minutos. */
export const MIN_SNOOZE_MS = 5 * 60_000;
/** Limite máximo de adiamento local: 24 horas. */
export const MAX_SNOOZE_MS = 24 * 60 * 60_000;

export type SnoozePresetId = "1h" | "later_today" | "tomorrow";

export interface SnoozePreset {
  id: SnoozePresetId;
  label: string;
  feedback: string;
}

export const SNOOZE_PRESETS: readonly SnoozePreset[] = [
  {
    id: "1h",
    label: "1 hora",
    feedback: "Adiado por 1 hora.",
  },
  {
    id: "later_today",
    label: "Mais tarde hoje",
    feedback: "Adiado para mais tarde hoje.",
  },
  {
    id: "tomorrow",
    label: "Amanhã",
    feedback: "Adiado para amanhã.",
  },
];

export function clampSnoozeMs(durationMs: number): number {
  if (!Number.isFinite(durationMs)) return DEFAULT_SNOOZE_MS;
  return Math.max(
    MIN_SNOOZE_MS,
    Math.min(MAX_SNOOZE_MS, Math.round(durationMs)),
  );
}

/**
 * Calcula a duração em milissegundos para um preset de adiamento, sempre limitada
 * entre 5 minutos e 24 horas (`MIN_SNOOZE_MS`..`MAX_SNOOZE_MS`).
 */
export function snoozePresetDurationMs(
  preset: SnoozePresetId,
  now = new Date(),
): number {
  switch (preset) {
    case "1h":
      return DEFAULT_SNOOZE_MS;
    case "later_today":
      return clampSnoozeMs(3 * 60 * 60_000);
    case "tomorrow": {
      const tomorrowMorning = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        9,
        0,
        0,
        0,
      );
      return clampSnoozeMs(tomorrowMorning.getTime() - now.getTime());
    }
  }
}
