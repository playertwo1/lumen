// Cartões de ação (OpenBot no Lúmen 01): a parte pura. A página do Hub (hub/pages/actioncards.ts) desenha o que
// estas funções projetam. A decisão e o estado do cartão são do Rust (src-tauri/src/action_cards.rs); aqui só se
// transforma o que o Rust manda em linhas e rótulos, sem DOM e sem rede, para testar no Node.
// Frases só em pt-BR (Fase L do fork).

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";

// ── Leitura de CI ──

export interface CiRun {
  id: string;
  repo: string;
  workflow: string;
  job: string;
  sha: string;
  conclusion: "success" | "failure" | string;
  failureKind: "code" | "runner_unavailable" | string | null;
  /** ISO 8601. */
  finishedAt: string;
  url: string;
  /** Texto do check: dado, sempre mostrado como texto. */
  summary: string;
}

export interface CiSnapshot {
  source: string;
  fetchedAtMs: number;
  runs: CiRun[];
  error: string | null;
}

export type CiCardState = "loading" | "empty" | "stale" | "failed" | "ready";
export type Tone = "ok" | "bad" | "warn" | "neutral";

/** Depois disso a leitura é tratada como desatualizada. */
export const CI_STALE_AFTER_MS = 10 * 60 * 1000;

export interface CiRunRow {
  id: string;
  repo: string;
  workflow: string;
  job: string;
  shortSha: string;
  tone: Tone;
  label: string;
  finishedLabel: string;
  /** Só `https://github.com/...`; qualquer outro vira `null` e a linha não oferece o link. */
  url: string | null;
  summary: string;
}

export interface CiCardView {
  state: CiCardState;
  message: string;
  sourceLabel: string;
  fetchedLabel: string;
  rows: CiRunRow[];
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** `https://github.com/...` sem credencial embutida nem porta; o resto não abre. */
export function safeGithubUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  const ok = parsed.protocol === "https:" && parsed.hostname === "github.com" && !parsed.username && !parsed.password && !parsed.port;
  return ok ? parsed.href : null;
}

function stamp(value: Date): string {
  return value.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function when(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? "hora desconhecida" : stamp(parsed);
}

function sourceLabel(source: string): string {
  return source === "fixture" ? "Fixture sintética" : source;
}

function conclusion(run: CiRun): { tone: Tone; label: string } {
  if (run.conclusion === "success") return { tone: "ok", label: "Passou" };
  if (run.conclusion === "failure") {
    if (run.failureKind === "runner_unavailable") return { tone: "warn", label: "Indisponível: runner fora do ar" };
    if (run.failureKind === "code") return { tone: "bad", label: "Falhou: erro de código" };
    return { tone: "bad", label: "Falhou" };
  }
  return { tone: "neutral", label: "Sem conclusão" };
}

/**
 * O cartão de CI a partir do que o Rust leu. `undefined` = ainda carregando; `null` = a leitura falhou.
 */
export function projectCiCard(snapshot: CiSnapshot | null | undefined, nowMs: number): CiCardView {
  if (snapshot === undefined) {
    return { state: "loading", message: "Carregando as execuções de CI…", sourceLabel: "", fetchedLabel: "", rows: [] };
  }
  if (snapshot === null) {
    return { state: "failed", message: "Não foi possível ler as execuções de CI.", sourceLabel: "", fetchedLabel: "", rows: [] };
  }
  const base = { sourceLabel: sourceLabel(snapshot.source), fetchedLabel: stamp(new Date(snapshot.fetchedAtMs)) };
  if (snapshot.error) return { ...base, state: "failed", message: snapshot.error, rows: [] };
  if (snapshot.runs.length === 0) {
    return { ...base, state: "empty", message: "Nenhuma execução de CI para mostrar.", rows: [] };
  }
  const rows: CiRunRow[] = snapshot.runs.map((run) => ({
    id: run.id,
    repo: run.repo,
    workflow: run.workflow,
    job: run.job,
    shortSha: shortSha(run.sha),
    ...conclusion(run),
    finishedLabel: when(run.finishedAt),
    url: safeGithubUrl(run.url),
    summary: run.summary,
  }));
  const stale = nowMs - snapshot.fetchedAtMs > CI_STALE_AFTER_MS;
  return {
    ...base,
    state: stale ? "stale" : "ready",
    message: stale ? "Leitura desatualizada: atualize para ver o estado de agora." : "",
    rows,
  };
}

// ── Cartão de ação simulada ──

export type ActionCardState =
  | "proposed" | "awaiting" | "allowed" | "denied" | "expired"
  | "executing" | "confirmed" | "failed" | "indeterminate";

export interface ActionReceipt {
  outcome: ActionCardState;
  message: string;
  verification: string;
  atMs: number;
  simulation: boolean;
}

export interface ActionCard {
  id: string;
  version: number;
  origin: string;
  tool: string;
  toolLabel: string;
  target: string;
  reason: string;
  deadlineMs: number;
  state: ActionCardState;
  simulation: boolean;
  decisionToken: string | null;
  receipt: ActionReceipt | null;
}

export type DecisionId = "allow" | "deny" | "cancel";

export interface ActionCardView {
  badge: "Simulação";
  toolLabel: string;
  stateLabel: string;
  tone: Tone;
  target: string;
  reason: string;
  expiresLabel: string;
  canDecide: boolean;
  buttons: { id: "allow" | "deny"; label: string }[];
  receipt: { message: string; verification: string; atLabel: string } | null;
}

const STATE_LABELS: Record<ActionCardState, { label: string; tone: Tone }> = {
  proposed: { label: "Proposto", tone: "neutral" },
  awaiting: { label: "Aguardando sua decisão", tone: "warn" },
  allowed: { label: "Permitido", tone: "neutral" },
  denied: { label: "Negado", tone: "neutral" },
  expired: { label: "Expirado", tone: "neutral" },
  executing: { label: "Executando (simulação)", tone: "neutral" },
  confirmed: { label: "Confirmado (simulação)", tone: "ok" },
  failed: { label: "Falhou", tone: "bad" },
  indeterminate: { label: "Indeterminado", tone: "warn" },
};

/** O que a página mostra do cartão e o que deixa clicar. O selo Simulação vale antes e depois da decisão. */
export function projectActionCard(card: ActionCard, nowMs: number): ActionCardView {
  const shown = STATE_LABELS[card.state] ?? { label: card.state, tone: "neutral" as Tone };
  const canDecide = card.state === "awaiting" && !!card.decisionToken && nowMs < card.deadlineMs;
  return {
    badge: "Simulação",
    toolLabel: card.toolLabel,
    stateLabel: shown.label,
    tone: shown.tone,
    target: card.target,
    reason: card.reason,
    expiresLabel: `Expira às ${new Date(card.deadlineMs).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`,
    canDecide,
    buttons: canDecide
      ? [{ id: "allow", label: "Permitir uma vez" }, { id: "deny", label: "Negar" }]
      : [],
    receipt: card.receipt
      ? { message: card.receipt.message, verification: card.receipt.verification, atLabel: stamp(new Date(card.receipt.atMs)) }
      : null,
  };
}

// ── Ponte com o Rust ──

export type BridgeResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<BridgeResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: typeof err === "string" ? err : "Falha ao falar com o aplicativo." };
  }
}

export type DemoScenario = "success" | "failure" | "indeterminate";

export const ActionCardsBridge = {
  /** A flag do piloto (desligada por padrão): sem ela o Hub não ganha página nem item no menu. */
  enabled: async (): Promise<boolean> => {
    const r = await ask<boolean>("action_cards_enabled");
    return r.ok && r.value === true;
  },
  ci: () => ask<CiSnapshot>("action_cards_ci"),
  propose: (scenario: DemoScenario) => ask<ActionCard>("action_cards_demo_propose", { scenario }),
  get: async (cardId: string): Promise<ActionCard | null> => {
    const r = await ask<ActionCard | null>("action_cards_get", { cardId });
    return r.ok ? r.value : null;
  },
  decide: (card: ActionCard, decision: DecisionId) =>
    ask<ActionCard>("action_cards_decide", {
      cardId: card.id,
      token: card.decisionToken ?? "",
      decision,
      seenTarget: card.target,
    }),
  openLink: (url: string) => {
    const safe = safeGithubUrl(url);
    return safe ? ask<void>("action_cards_open_link", { url: safe }) : Promise.resolve({ ok: false, error: "Link não permitido." } as const);
  },
};
