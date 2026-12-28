// O resumo do dia e os vigias (J9): a parte pura. A página "Resumo e vigias" do Hub
// (hub/pages/vigia.ts) desenha o que estas funções projetam. Quem decide o que ler, quando e com que
// dose é o Rust (src-tauri/src/vigia/); aqui só se rotula e se chama o comando, sem DOM e sem timer.
// Tudo vem desligado. O nome de uma conversa só entra na tela como texto (textContent).

import { ask, type AskResult } from "./ask";
import type { PautaDia } from "./aba-dia";
import { t } from "../i18n/runtime";

export type VigiaKind =
  | "message"
  | "groupKeyword"
  | "mail"
  | "ci"
  | "prStatus"
  | "taskToday"
  | "quota"
  | "radar";
export type RunResult =
  | "ok"
  | "alert"
  | "failed"
  | "skipped"
  | "unknown"
  | "sent"
  | "disabled";
export type CiState = "passed" | "failed" | "running" | "neutral" | "unknown";

export interface HistEntry {
  atMs: number;
  result: RunResult;
}

export interface CiInfo {
  state: CiState;
  sha: string;
  workflow: string;
}

export interface Watcher {
  id: string;
  kind: VigiaKind;
  target: string;
  targetId: string;
  intervalMin: number;
  enabled: boolean;
  offByFailures: boolean;
  failures: number;
  nextMs: number;
  ci: CiInfo | null;
  radarStatus?: string | null;
  radarTrecho?: string | null;
  keywords?: string[];
  urgent?: boolean;
  cooldownMin?: number;
  history: HistEntry[];
}

export interface ChatOption {
  chatId: string;
  name: string;
  isGroup?: boolean;
}

export interface McResumoCounts {
  pausado: boolean;
  lidoEmMs: number | null;
  reposLidos: number;
  prsAbertas: number | null;
  abertasParcial?: boolean;
  prsFechadas: number | null;
  prsIntegradas: number | null;
  ciFalho: number | null;
  conflitos: number | null;
  revisaoPendente: number | null;
  mudancasPedidas: number | null;
  tarefasTotal: number | null;
  tarefasConcluidas: number | null;
  tarefasBloqueadas: number | null;
  sugestoes?: string[];
}

export interface SummaryCounts {
  waiting: number | null;
  waitingOther?: number | null;
  emailWaitingOther?: number | null;
  openPromises?: number | null;
  tasksToday: number | null;
  eventsToday: number | null;
  mailUnread: number | null;
  orbitOpen: number | null;
  claudePct: number | null;
  codexPct: number | null;
  ciTotal: number;
  ciFailed: number;
  ciUnknown: number;
  buildsOk: number;
  buildsFailed: number;
}

export interface SummaryBrief {
  atMs: number;
  counts: SummaryCounts;
}

export type AlertBriefKind =
  | "message"
  | "groupKeyword"
  | "mail"
  | "ci"
  | "prEvent"
  | "task"
  | "quota"
  | "radar"
  | "disabled";

export interface AlertBrief {
  atMs: number;
  kind: AlertBriefKind;
  repo: string;
  sha: string;
  workflow: string;
  tema?: string;
  sourceUrl?: string;
  excerpt?: string;
  prNumber?: number;
  estado?: string;
  prioridade?: string;
  origem?: string;
  idadeMs?: number;
  acaoSugerida?: string;
}

export interface ChatMessageBrief {
  fromMe: boolean;
  text: string;
}

export interface ChatBrief {
  name: string;
  waiting: boolean;
  messages: ChatMessageBrief[];
}

export interface MailBrief {
  sender: string;
  subject: string;
}

export interface BeforeBrief {
  atMs: number;
  title: string;
  minutes: number;
  chats: ChatBrief[];
  tasks: string[];
  mails: MailBrief[];
  promises: number;
  memoriaNotas?: string[];
}

export interface AfterBrief {
  atMs: number;
  title: string;
  todosCount: number;
  chats: string[];
  mailsCount: number;
  preparedCount: number;
  summary: string;
}

export interface VigiaView {
  summaryOn: boolean;
  summaryHour: number;
  summaryMin: number;
  summaryDay: string;
  beforeOn: boolean;
  afterOn?: boolean;
  mcResumoPausado?: boolean;
  mcResumo?: McResumoCounts | null;
  ownChat: boolean;
  vigias: Watcher[];
  chats: ChatOption[];
  recent: HistEntry[];
  latestSummary: SummaryBrief | null;
  recentAlerts: AlertBrief[];
  recentBefores: BeforeBrief[];
  recentAfters?: AfterBrief[];
  snoozedBriefs?: Partial<
    Record<"antes" | "depois" | "resumo" | "vigia", number>
  >;
  maxVigias: number;
  minInterval: number;
  maxInterval: number;
  defaults: Record<VigiaKind, number>;
  running: boolean;
}

export interface VigiaTestItem {
  atMs: number;
  sha?: string;
  workflow?: string;
  detail: string;
}

export interface VigiaTestPreview {
  kind: VigiaKind;
  target: string;
  windowDays: number;
  total: number;
  items: VigiaTestItem[];
  note?: string;
}

export type VigiaResult<T> = AskResult<T>;

export interface EmailCobrarResult {
  saved: boolean;
  provider: string;
  note: string;
  webUrl: string | null;
}

export interface RadarAmostra {
  amostra: string;
  isolado: boolean;
  motivo: string | null;
}

export const VigiaBridge = {
  view: () => ask<VigiaView>("vigia_view"),
  /** AP01.2: a pauta de hoje para o Meu dia (só leitura; o aviso do dia não muda com ela). */
  pautaDoDia: () => ask<PautaDia>("vigia_pauta_do_dia"),
  /** L-DU10: prepara rascunho de cobrança para uma conversa do WhatsApp (sem enviar). */
  cobrarConversa: (id: string) =>
    ask<unknown>("proativo_followup_draft", { id }),
  /** L-DU10: salva rascunho de resposta na conta pessoal e abre a URL (sem enviar). */
  cobrarEmail: (id: string) =>
    ask<EmailCobrarResult>("vigia_pauta_cobrar_email", { id }),
  setSummary: (enabled: boolean, hour: number, minute: number) =>
    ask<VigiaView>("vigia_set_summary", { enabled, hour, minute }),
  setBefore: (enabled: boolean) =>
    ask<VigiaView>("vigia_set_before", { enabled }),
  setAfter: (enabled: boolean) =>
    ask<VigiaView>("vigia_set_after", { enabled }),
  setMcResumoPausado: (pausado: boolean) =>
    ask<VigiaView>("vigia_set_mc_resumo_pausado", { pausado }),
  add: (
    kind: VigiaKind,
    target: string,
    intervalMin: number,
    options?: {
      keywords?: string[];
      urgent?: boolean;
      cooldownMin?: number;
      radarTrecho?: string;
    },
  ) =>
    ask<VigiaView>("vigia_add", {
      kind,
      target,
      intervalMin,
      ...(options?.keywords ? { keywords: options.keywords } : {}),
      ...(options?.urgent !== undefined ? { urgent: options.urgent } : {}),
      ...(options?.cooldownMin !== undefined
        ? { cooldownMin: options.cooldownMin }
        : {}),
      ...(options?.radarTrecho !== undefined &&
      options.radarTrecho.trim() !== ""
        ? { radarTrecho: options.radarTrecho.trim() }
        : {}),
    }),
  update: (
    id: string,
    target: string,
    options?: {
      keywords?: string[];
      urgent?: boolean;
      cooldownMin?: number;
      radarTrecho?: string;
    },
  ) =>
    ask<VigiaView>("vigia_update", {
      id,
      target,
      ...(options?.keywords ? { keywords: options.keywords } : {}),
      ...(options?.urgent !== undefined ? { urgent: options.urgent } : {}),
      ...(options?.cooldownMin !== undefined
        ? { cooldownMin: options.cooldownMin }
        : {}),
      ...(options?.radarTrecho !== undefined
        ? { radarTrecho: options.radarTrecho }
        : {}),
    }),
  radarAmostra: (url: string, trecho: string | null) =>
    ask<RadarAmostra>("vigia_radar_amostra", { url, trecho }),
  setEnabled: (id: string, enabled: boolean) =>
    ask<VigiaView>("vigia_set_enabled", { id, enabled }),
  setInterval: (id: string, minutes: number) =>
    ask<VigiaView>("vigia_set_interval", { id, minutes }),
  remove: (id: string) => ask<VigiaView>("vigia_remove", { id }),
  checkNow: (id: string) => ask<VigiaView>("vigia_check_now", { id }),
  test: (
    kind: VigiaKind,
    target: string,
    options?: {
      keywords?: string[];
      cooldownMin?: number;
    },
  ) =>
    ask<VigiaTestPreview>("vigia_test", {
      kind,
      target,
      ...(options?.keywords ? { keywords: options.keywords } : {}),
      ...(options?.cooldownMin !== undefined
        ? { cooldownMin: options.cooldownMin }
        : {}),
    }),
  summaryNow: () => ask<VigiaView>("vigia_summary_now"),
  noteBuild: (status: number) => ask<null>("vigia_note_build", { status }),
};

export const KINDS: VigiaKind[] = [
  "message",
  "groupKeyword",
  "mail",
  "ci",
  "prStatus",
  "taskToday",
  "quota",
  "radar",
];

export function kindLabel(kind: VigiaKind): string {
  switch (kind) {
    case "message":
      return t("A person's message");
    case "groupKeyword":
      return t("Keyword in a WhatsApp group");
    case "mail":
      return t("An e-mail from a sender");
    case "ci":
      return t("CI failed in a repository");
    case "prStatus":
      return t("Pull requests in a repository");
    case "taskToday":
      return t("A task is due today");
    case "quota":
      return t("Quota under 20%");
    case "radar":
      return t("Radar page change");
  }
}

export function kindNote(kind: VigiaKind): string {
  switch (kind) {
    case "message":
      return t(
        "Warns when the person sends a new message. Reads the encrypted copy of the conversation.",
      );
    case "groupKeyword":
      return t(
        "Warns when a message in the chosen group matches up to 10 whole words (case and accent insensitive). Reads the encrypted copy without a model and never logs words or excerpts.",
      );
    case "mail":
      return t(
        "Warns about a new unread e-mail whose address contains the text. Reads what MailCraft already read.",
      );
    case "ci":
      return t(
        "Warns when the latest run of the repository fails. Reads through your own gh login, with no token in Lumen. With no network the state is unknown, never passed.",
      );
    case "prStatus":
      return t(
        "Watches pull requests in a repository (failing checks, conflicts, requested changes, pending review, merged or closed without merge). Starts off and only notifies inside Lumen.",
      );
    case "taskToday":
      return t("Warns once for each task that is due today.");
    case "quota":
      return t("Warns once when the worst subscription falls under 20%.");
    case "radar":
      return t(
        "Warns when an allowed page linked to a radar topic changes meaningfully. Never uses a model and blocks redirects outside allowed domains.",
      );
  }
}

/** Só o tipo que precisa de alvo (o Rust confere de novo). */
export function needsTarget(kind: VigiaKind): boolean {
  return (
    kind === "message" ||
    kind === "groupKeyword" ||
    kind === "mail" ||
    kind === "ci" ||
    kind === "prStatus" ||
    kind === "radar"
  );
}

/** `null` quando o alvo serve; senão a frase do erro. */
export function targetError(kind: VigiaKind, value: string): string | null {
  const v = value.trim();
  switch (kind) {
    case "message":
      return v === "" ? t("Choose the conversation.") : null;
    case "groupKeyword":
      return v === "" ? t("Choose the group.") : null;
    case "mail":
      return /^[A-Za-z0-9@._+-]{3,80}$/.test(v)
        ? null
        : t(
            "Type part of the sender's address (3 to 80 characters, no spaces).",
          );
    case "ci":
    case "prStatus":
      return /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(v)
        ? null
        : t("Use the form owner/repository.");
    case "radar": {
      const sep = v.indexOf("|");
      if (sep <= 0) {
        return t("Use the form interest-id|https://allowed-domain.com/page.");
      }
      const id = v.slice(0, sep).trim();
      const rawUrl = v.slice(sep + 1).trim();
      if (!/^int-[A-Za-z0-9_-]{1,60}$/.test(id)) {
        return t("Use the form interest-id|https://allowed-domain.com/page.");
      }
      try {
        const parsed = new URL(rawUrl);
        if (
          (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
          !parsed.hostname
        ) {
          return t("Use the form interest-id|https://allowed-domain.com/page.");
        }
        return null;
      } catch {
        return t("Use the form interest-id|https://allowed-domain.com/page.");
      }
    }
    default:
      return null;
  }
}

/** Normaliza e valida até 10 palavras-chave separadas por vírgula ou quebra de linha. */
export function parseKeywords(raw: string): {
  keywords: string[];
  error: string | null;
} {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const clean = part.trim().replace(/\s+/g, " ");
    if (!clean) continue;
    const len = clean.length;
    if (len < 2 || len > 40) {
      return {
        keywords: [],
        error: t("Each keyword must have 2 to 40 characters."),
      };
    }
    const key = clean
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      keywords.push(clean);
    }
  }
  if (keywords.length === 0) {
    return {
      keywords: [],
      error: t("Type at least one keyword."),
    };
  }
  if (keywords.length > 10) {
    return {
      keywords: [],
      error: t("Use at most 10 keywords."),
    };
  }
  return { keywords, error: null };
}

export function clampInterval(value: number, min = 1, max = 1440): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function resultLabel(result: RunResult): string {
  switch (result) {
    case "ok":
      return t("Checked: nothing new");
    case "alert":
      return t("Warned you");
    case "failed":
      return t("Reading failed");
    case "skipped":
      return t("Window skipped");
    case "unknown":
      return t("Could not read");
    case "sent":
      return t("Delivered");
    case "disabled":
      return t("Turned off after failures");
  }
}

export function ciLabel(ci: CiInfo): string {
  switch (ci.state) {
    case "passed":
      return t("Last run passed");
    case "failed":
      return t("Last run failed");
    case "running":
      return t("Last run in progress");
    case "neutral":
      return t("Last run cancelled, skipped or none");
    case "unknown":
      return t("Last run unknown: could not read");
  }
}

/** "Commit abc1234, workflow CI", ou vazio sem commit. */
export function ciDetail(ci: CiInfo): string {
  if (!ci.sha) return "";
  return t("Commit {sha}, workflow {workflow}", {
    sha: ci.sha,
    workflow: ci.workflow || "—",
  });
}

const two = (n: number) => String(n).padStart(2, "0");

/** "7" e "5" -> "07:05". */
export function timeLabel(hour: number, minute: number): string {
  return `${two(hour)}:${two(minute)}`;
}

/** "05/12 14:30", na hora local do computador. */
export function clock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "14:30", na hora local do computador. */
export function shortClock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Contagem legível no resumo: `null` nunca vira zero. */
export function countValue(n: number | null): string {
  return n === null ? t("Unavailable") : String(n);
}

/** Saldo de cota formatado para a grade do resumo. */
export function quotaSummaryValue(
  claudePct: number | null,
  codexPct: number | null,
): string {
  const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);
  return `Claude ${pct(claudePct)} / ChatGPT ${pct(codexPct)}`;
}

/** Estado agregado do CI na grade do resumo. */
export function ciSummaryValue(c: SummaryCounts): string {
  if (c.ciTotal <= 0) return "—";
  if (c.ciFailed > 0) {
    return t("{failed} failed of {total}", {
      failed: String(c.ciFailed),
      total: String(c.ciTotal),
    });
  }
  if (c.ciUnknown > 0) {
    return t("{unknown} unknown of {total}", {
      unknown: String(c.ciUnknown),
      total: String(c.ciTotal),
    });
  }
  return t("{total} passed", { total: String(c.ciTotal) });
}

/** Contagem de builds locais na grade do resumo. */
export function buildsSummaryValue(c: SummaryCounts): string {
  if (c.buildsOk + c.buildsFailed === 0) return "—";
  return t("{ok} passed / {failed} failed", {
    ok: String(c.buildsOk),
    failed: String(c.buildsFailed),
  });
}

export function prEventStateLabel(estado: string): string {
  switch (estado) {
    case "ci_falhou":
      return t("checks failed");
    case "conflito":
      return t("merge conflict");
    case "mudancas_pedidas":
      return t("changes requested");
    case "revisao_pendente":
      return t("review pending");
    case "integrada":
      return t("merged");
    case "fechada_sem_merge":
      return t("closed without merge");
    default:
      return t("status changed");
  }
}

export function relativeAgeLabel(idadeMs?: number): string {
  if (!idadeMs || idadeMs <= 0) return "";
  const min = Math.floor(idadeMs / 60_000);
  if (min < 1) return t("just now");
  if (min < 60) return t("{n}m ago", { n: String(min) });
  const hrs = Math.floor(min / 60);
  if (hrs < 48) return t("{n}h ago", { n: String(hrs) });
  const days = Math.floor(hrs / 24);
  return t("{n}d ago", { n: String(days) });
}

export function safeExternalPrUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Linha legível de um alerta recente de vigia (sem jargão técnico). */
export function alertBriefText(a: AlertBrief): string {
  switch (a.kind) {
    case "message":
      return t("New message from a watched person");
    case "groupKeyword":
      return t("Keyword detected in a watched group");
    case "mail":
      return t("New e-mail from a watched sender");
    case "task":
      return t("A task is due today");
    case "quota":
      return t("Quota under 20%");
    case "prEvent": {
      const origin = a.origem
        ? `${a.origem} · ${a.repo || "—"}`
        : a.repo || "—";
      const label = prEventStateLabel(a.estado ?? "");
      const age = relativeAgeLabel(a.idadeMs);
      const prLabel = a.prNumber && a.prNumber > 0 ? `PR #${a.prNumber}` : "PR";
      const head = age
        ? `${prLabel} (${origin}, ${age}): ${label}.`
        : `${prLabel} (${origin}): ${label}.`;
      return a.acaoSugerida ? `${head} ${a.acaoSugerida}` : head;
    }
    case "radar": {
      const base = a.tema
        ? t("Radar noticed a change in {topic}", { topic: a.tema })
        : t("Radar noticed a change");
      let sourceLabel = "";
      if (a.sourceUrl) {
        try {
          sourceLabel = new URL(a.sourceUrl).hostname || a.sourceUrl;
        } catch {
          sourceLabel = a.sourceUrl;
        }
      }
      const withSource = sourceLabel ? `${base} (${sourceLabel})` : base;
      const excerpt = a.excerpt?.trim();
      return excerpt ? `${withSource}: ${excerpt}` : withSource;
    }
    case "disabled":
      return t("A watcher was turned off after 10 failures in a row");
    case "ci": {
      const base = t("CI failed in {repo}", { repo: a.repo || "—" });
      if (!a.sha) return base;
      if (a.workflow) {
        return `${base} (${t("commit {sha}, workflow {workflow}", {
          sha: a.sha,
          workflow: a.workflow,
        })})`;
      }
      return `${base} (${t("commit {sha}", { sha: a.sha })})`;
    }
  }
}

/** Quando o vigia confere de novo, ou vazio se está desligado ou ainda não rodou. */
export function nextLabel(w: Watcher): string {
  if (!w.enabled || w.nextMs <= 0) return "";
  return t("Next check: {time}", { time: clock(w.nextMs) });
}

/** A frase de falhas: vazia sem falha. */
export function failureNote(w: Watcher): string {
  if (w.offByFailures)
    return t("Turned off after 10 failures in a row. Turn it on to try again.");
  return w.failures > 0
    ? t("{count} failures in a row", { count: String(w.failures) })
    : "";
}

/** Título resumido da prévia de simulação de 7 dias (pt-BR). */
export function testPreviewSummary(total: number, windowDays = 7): string {
  if (total <= 0) {
    return `Nenhum alerta nos últimos ${windowDays} dias`;
  }
  if (total === 1) {
    return `1 alerta nos últimos ${windowDays} dias`;
  }
  return `${total} alertas nos últimos ${windowDays} dias`;
}

/** Rótulo legível de um item da prévia de simulação (pt-BR). */
export function testPreviewItemDetail(
  kind: VigiaKind,
  item: VigiaTestItem,
): string {
  if (kind === "ci") {
    const parts: string[] = [];
    if (item.sha) parts.push(`commit ${item.sha}`);
    if (item.workflow) parts.push(item.workflow);
    return parts.join(" · ") || "Falha de CI";
  }
  return item.detail || "Evento correspondente";
}
