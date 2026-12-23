import { sanitizeExternalText } from "./sanitizer";
import type { PrAttentionItem } from "./types";

export interface RawPrInput {
  repo: string;
  number: number;
  title: string;
  author: string;
  state?: "open" | "closed" | "merged" | "draft" | "unknown";
  reviewRequested?: boolean;
  ciStatus?: "failed" | "pending" | "passed" | "none" | "unavailable";
  approvals?: number | null;
  blocked?: boolean;
  headSha?: string | null;
  previousSha?: string | null;
  updatedAt?: string | null;
  url: string;
  sourceError?: "rate_limited" | "offline" | "insufficient_permission" | null;
}

/**
 * Classifica uma PR em leitura para responder:
 * "Quais PRs precisam da minha atenção hoje?"
 *
 * Regras absolutas (AU2a):
 * - Ausência de dados NUNCA vira sucesso.
 * - Se o SHA mudou em relação à análise anterior, marca `stale = true`.
 * - Apenas leitura: nenhuma ação de escrita.
 */
export function classifyPrAttention(input: RawPrInput): PrAttentionItem {
  const title = sanitizeExternalText(input.title, 180) || "(sem título)";
  const repo = sanitizeExternalText(input.repo, 120) || "(repo desconhecido)";
  const author =
    sanitizeExternalText(input.author, 80) || "(autor desconhecido)";
  const headSha = input.headSha ?? null;
  const stale = Boolean(
    input.previousSha && headSha && input.previousSha !== headSha,
  );

  let checksSummary: PrAttentionItem["checksSummary"] = "unavailable";
  let reason = "Informação de checks indisponível";
  let needsAttention = true;

  if (input.sourceError === "rate_limited") {
    checksSummary = "rate_limited";
    reason = "Limite da API do GitHub atingido — não verificado";
  } else if (input.sourceError === "offline") {
    checksSummary = "offline";
    reason = "Falha de conexão com o GitHub — não verificado";
  } else if (input.sourceError === "insufficient_permission") {
    checksSummary = "insufficient_permission";
    reason = "Permissão insuficiente para ler checks desta PR";
  } else if (input.ciStatus === "failed") {
    checksSummary = "ci_failed";
    reason = "Falha confirmada de CI";
  } else if (input.ciStatus === "pending") {
    checksSummary = "checks_pending";
    reason = "Checks pendentes";
  } else if (input.reviewRequested) {
    checksSummary =
      input.ciStatus === "passed"
        ? "passed"
        : input.ciStatus === "none"
          ? "no_checks"
          : "unavailable";
    reason = "Revisão solicitada";
  } else if (input.ciStatus === "none") {
    checksSummary = "no_checks";
    reason = "Ausência de verificações configuradas";
    needsAttention = Boolean(input.blocked);
  } else if (input.ciStatus === "passed") {
    checksSummary = "passed";
    reason = input.blocked
      ? "Bloqueio confirmado mesmo com CI aprovado"
      : "Sem pendências imediatas";
    needsAttention = Boolean(input.blocked);
  }

  if (stale) {
    reason = `Novo commit detectado (${headSha?.slice(0, 7)}) — análise anterior invalidada`;
    needsAttention = true;
  }

  return {
    repo,
    number: input.number,
    title,
    author,
    state: input.state ?? "unknown",
    reviewRequested: Boolean(input.reviewRequested),
    checksSummary,
    approvals: input.approvals ?? null,
    blocked: Boolean(input.blocked),
    headSha,
    updatedAt: input.updatedAt ?? null,
    url: input.url,
    reason,
    stale,
    needsAttention,
  };
}
