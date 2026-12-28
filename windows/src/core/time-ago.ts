// "Tempo atrás" curto ("agora", "5m", "2h", "3d"), usado pelas pílulas, pelas integrações e pelo WhatsApp.

import { t } from "../i18n/runtime";

export interface TimeAgoOptions {
  now?: number;
  /** O texto de "agora" (abaixo de um minuto). */
  justNow?: string;
  /** `5m`, `2h`, `3d` escritos direto, sem passar pela tabela de tradução. */
  plainUnits?: boolean;
}

/** `value` é um instante (ms ou texto de data); devolve "" quando não é uma data. */
export function timeAgo(value: unknown, opts: TimeAgoOptions = {}): string {
  const date =
    typeof value === "number" ? new Date(value) : new Date(String(value));
  const secs = ((opts.now ?? Date.now()) - date.getTime()) / 1000;
  if (!Number.isFinite(secs)) return "";
  if (secs < 60) return opts.justNow ?? t("just now");
  if (secs < 3600)
    return opts.plainUnits
      ? `${Math.floor(secs / 60)}m`
      : t("{n}m", { n: Math.floor(secs / 60) });
  if (secs < 86400)
    return opts.plainUnits
      ? `${Math.floor(secs / 3600)}h`
      : t("{n}h", { n: Math.floor(secs / 3600) });
  return opts.plainUnits
    ? `${Math.floor(secs / 86400)}d`
    : t("{n}d", { n: Math.floor(secs / 86400) });
}
