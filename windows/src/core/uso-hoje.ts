// O gasto de hoje no cartão de uso: tokens e custo estimado por modelo do Claude Code e do Codex.
// A leitura dos arquivos locais e a tabela de preços são do Rust (uso_agentes/custo.rs); aqui só se
// pede (quando o cartão abre, no máximo a cada 60 s enquanto ele fica aberto), filtra por agente e
// escreve os números. Frases em português puro, escritas direto (sem passar por `t`).

import { ask } from "./ask";

export interface ModelUsageRow {
  agent: "claude" | "codex";
  model: string;
  totalTokens: number;
  /** `null` quando o modelo não está na tabela de preços. */
  costUsd: number | null;
}

export interface TodayUsage {
  day: string;
  totalTokens: number;
  costUsd: number;
  partial: boolean;
  models: ModelUsageRow[];
  /** Quando a tabela de preços foi conferida (aaaa-mm-dd). */
  pricesFrom: string;
}

/** "US$ 3,40" (duas casas; menos de um centavo vira "< US$ 0,01"). */
export function formatUsd(value: number): string {
  if (!(value > 0)) return "US$ 0,00";
  if (value < 0.01) return "< US$ 0,01";
  return `US$ ${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "950", "12 mil", "1,2 mi". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000)
    return `${Math.round(n / 1000).toLocaleString("pt-BR")} mil`;
  const millions = n / 1_000_000;
  return `${millions.toLocaleString("pt-BR", { maximumFractionDigits: millions < 10 ? 1 : 0 })} mi`;
}

/** "claude-sonnet-4-5-20250929" → "Sonnet 4.5"; "gpt-5-codex" → "GPT-5 Codex". */
export function modelLabel(model: string): string {
  const name = model.toLowerCase().replace(/-\d{8}$/, "");
  const claude = /(?:claude-)?(opus|sonnet|haiku)-(\d+)(?:-(\d+))?/.exec(name);
  if (claude) {
    const family = claude[1][0].toUpperCase() + claude[1].slice(1);
    return `${family} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  }
  if (name.startsWith("gpt-")) {
    const [version, ...rest] = name.slice(4).split("-");
    return [
      `GPT-${version}`,
      ...rest
        .filter(Boolean)
        .map((part) => part[0].toUpperCase() + part.slice(1)),
    ].join(" ");
  }
  return model;
}

export interface AgentToday {
  totalTokens: number;
  costUsd: number;
  partial: boolean;
  models: ModelUsageRow[];
}

/** O que cabe ao agente do cartão aberto. */
export function forAgent(
  today: TodayUsage,
  agent: "claude" | "codex",
): AgentToday {
  const models = today.models.filter((m) => m.agent === agent);
  return {
    totalTokens: models.reduce((sum, m) => sum + m.totalTokens, 0),
    costUsd: models.reduce((sum, m) => sum + (m.costUsd ?? 0), 0),
    partial: models.some((m) => m.costUsd == null),
    models,
  };
}

/** "Hoje: ~US$ 3,40 · 1,2 mi tokens". */
export function todayLine(usage: AgentToday): string {
  const cost = `${usage.partial ? "≥ " : "~"}${formatUsd(usage.costUsd)}`;
  return `Hoje: ${cost} · ${formatTokens(usage.totalTokens)} tokens`;
}

/** Uma linha do detalhe por modelo. */
export function modelRowText(row: ModelUsageRow): {
  name: string;
  value: string;
} {
  return {
    name: modelLabel(row.model),
    value: `${formatTokens(row.totalTokens)} tokens · ${row.costUsd == null ? "sem preço" : `~${formatUsd(row.costUsd)}`}`,
  };
}

const REFRESH_MS = 60_000;

export const UsoHoje = {
  today: null as TodayUsage | null,
  loadedAt: 0,
  loading: false,
  error: null as string | null,

  /** Lê o que foi acrescentado desde a última vez. Chamado quando o cartão de uso abre. */
  async load(force = false): Promise<boolean> {
    if (
      this.loading ||
      (!force && this.today && Date.now() - this.loadedAt < REFRESH_MS)
    )
      return false;
    this.loading = true;
    try {
      const result = await ask<TodayUsage>("usage_today");
      if (result.ok) {
        this.today = result.value;
        this.error = null;
      } else {
        this.error = result.error;
      }
      this.loadedAt = Date.now();
      return true;
    } finally {
      this.loading = false;
    }
  },
};
