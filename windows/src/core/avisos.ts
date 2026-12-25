// Os avisos do Lumen pró-ativo (J6): a parte pura. A página "Avisos" do Hub (hub/pages/avisos.ts) e a
// ilha desenham o que estas funções projetam. Quem decide o que avisar, quando e com que dose é o
// Rust (src-tauri/src/proativo/); aqui só se rotula e se chama o comando, sem DOM e sem timer.
// O pró-ativo propõe: nada daqui grava ou envia algo a alguém, e o texto de conversa só entra na tela
// como texto (textContent).

import { ask, type AskResult } from "./ask";
import { call } from "./bridge";
import { t } from "../i18n/i18n";

export type AvisoKind =
  | "waiting"
  | "followUp"
  | "promise"
  | "suggestion"
  | "quota"
  | "autoPaused";
export type PromiseState = "open" | "reminded" | "done" | "dismissed";
export type FeedbackAction =
  | "useful"
  | "notUseful"
  | "muteChat"
  | "waitMore"
  | "muteSuggestion";
export type SuppressionRuleKind =
  | "muteChat"
  | "muteSuggestionAgenda"
  | "muteSuggestionRotina";

export interface LearnedRule {
  id: string;
  kind: SuppressionRuleKind;
  name: string;
}

export type AvisoChannel = "whatsapp" | "email";

export interface Aviso {
  id: string;
  kind: AvisoKind;
  /** "agenda" ou "rotina" nas sugestões; vazio nas outras. */
  sub: "agenda" | "rotina" | "";
  atMs: number;
  name: string;
  text: string;
  hasDraft: boolean;
  promiseId: string;
  /** Canal de origem ("email" ou "whatsapp"). */
  channel?: AvisoChannel;
}

export interface ContextMessage {
  who: "me" | "them";
  text: string;
}

export interface PromiseCard {
  id: string;
  name: string;
  /** `aaaa-mm-dd`; `null` enquanto o dono não preenche. */
  date: string | null;
  why: string | null;
  state: PromiseState;
  said: string;
  context: ContextMessage[];
  /** Canal de origem ("email" ou "whatsapp"). */
  channel?: AvisoChannel;
}

export interface ChatLimit {
  chatId: string;
  name: string;
  hours: number;
}

export interface AvisosView {
  avisos: Aviso[];
  held: Aviso[];
  promises: PromiseCard[];
  chats: ChatLimit[];
  rules?: LearnedRule[];
  quietStart: number;
  quietEnd: number;
  isQuiet: boolean;
  autoPaused: boolean;
  defaultHours: number;
  groupHours: number;
  followupDays?: number;
  defaultFollowupDays?: number;
  brain: "ok" | "noQuota" | "noBrain" | "idle";
}

export type IslandNoticeSource = "proativo" | "vigia" | "routine";

/** O que a ilha recebe a cada dose: contagens e origem; em rotinas, só o nome e se falhou. */
export interface IslandNotice {
  waiting: number;
  others: number;
  source?: IslandNoticeSource;
  deliveryId?: string;
  routineName?: string;
  routineFailure?: boolean;
}

export type AvisosResult<T> = AskResult<T>;

export const AvisosBridge = {
  view: () => ask<AvisosView>("proativo_view"),
  dismiss: (id: string) => ask<AvisosView>("proativo_dismiss", { id }),
  followUpDraft: (id: string) =>
    ask<AvisosView>("proativo_followup_draft", { id }),
  proposeRoutine: (id: string) =>
    ask<AvisosView>("proativo_propose_routine", { id }),
  releaseHeld: (id: string) => ask<AvisosView>("proativo_release_held", { id }),
  resume: () => ask<AvisosView>("proativo_resume"),
  closePromise: (id: string, done: boolean) =>
    ask<AvisosView>("proativo_promise_close", { id, done }),
  setPromiseDate: (id: string, date: string) =>
    ask<AvisosView>("proativo_promise_date", { id, date }),
  preparePromiseReply: (id: string) =>
    ask<AvisosView>("proativo_promise_prepare_reply", { id }),
  openPromise: (promiseId?: string | null) =>
    call<void>("proativo_open_promise", { promiseId: promiseId ?? null }),
  setLimit: (chatId: string, hours: number) =>
    ask<AvisosView>("proativo_set_limit", { chatId, hours }),
  setFollowupDays: (days: number) =>
    ask<AvisosView>("proativo_set_followup_days", { days }),
  setQuiet: (start: number, end: number) =>
    ask<AvisosView>("proativo_set_quiet", { start, end }),
  feedback: (id: string, action: FeedbackAction) =>
    ask<AvisosView>("proativo_feedback", { id, action }),
  deleteRule: async (id: string): Promise<AvisosResult<AvisosView>> => {
    const del = await ask<unknown>("proativo_apagar_regra", { id });
    if (!del.ok) return del;
    return ask<AvisosView>("proativo_view");
  },
};

/** O estado do silêncio que o Rust devolve: modos e contagem, nunca texto de aviso. */
export interface EstadoSilencio {
  /** Fim da concentração em ms desde a época; `null` quando não há concentração. */
  concentracaoAteMs: number | null;
  privado: boolean;
  pausaGlobal: boolean;
  /** Horário de silêncio em minutos do dia (0..1439); `null` quando não há horário. */
  horarioInicioMin: number | null;
  horarioFimMin: number | null;
  retidos: number;
}

/** Um pedido de modo, no formato que `proativo_silencio_definir` recebe em `pedido`. */
export type PedidoSilencio =
  | { modo: "concentracao"; ateMs: number | null }
  | { modo: "privado"; ligado: boolean }
  | { modo: "pausaGlobal"; ligada: boolean }
  | { modo: "horario"; inicioMin: number | null; fimMin: number | null };

/** Minutos do dia de um "HH:MM" (o valor de um input de hora). `null` quando vazio ou inválido. */
export function minutosDoDia(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})/.exec(hhmm);
  if (!m) return null;
  const hora = Number(m[1]);
  const minuto = Number(m[2]);
  if (hora > 23 || minuto > 59) return null;
  return hora * 60 + minuto;
}

/** "HH:MM" de minutos do dia, para o valor de um input de hora. */
export function hhmmDeMinutos(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** Um horário só existe com início e fim, ambos no dia e diferentes um do outro. */
function horarioLido(inicio: unknown, fim: unknown): [number, number] | null {
  const valido = (n: unknown): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 1440;
  if (!valido(inicio) || !valido(fim) || inicio === fim) return null;
  return [inicio, fim];
}

/** Lê a resposta do Rust sem confiar nela: campo ausente ou tipo errado vira o padrão (nada silenciado). */
export function lerEstadoSilencio(raw: unknown): EstadoSilencio {
  const r = (raw ?? {}) as Record<string, unknown>;
  const horario = horarioLido(r.horarioInicioMin, r.horarioFimMin);
  return {
    concentracaoAteMs:
      typeof r.concentracaoAteMs === "number" ? r.concentracaoAteMs : null,
    privado: r.privado === true,
    pausaGlobal: r.pausaGlobal === true,
    horarioInicioMin: horario ? horario[0] : null,
    horarioFimMin: horario ? horario[1] : null,
    retidos:
      typeof r.retidos === "number" && r.retidos > 0
        ? Math.floor(r.retidos)
        : 0,
  };
}

export const SilencioBridge = {
  estado: async (): Promise<AvisosResult<EstadoSilencio>> => {
    const res = await ask<unknown>("proativo_silencio_estado");
    return res.ok ? { ok: true, value: lerEstadoSilencio(res.value) } : res;
  },
  definir: async (
    pedido: PedidoSilencio,
  ): Promise<AvisosResult<EstadoSilencio>> => {
    const res = await ask<unknown>("proativo_silencio_definir", { pedido });
    return res.ok ? { ok: true, value: lerEstadoSilencio(res.value) } : res;
  },
};

// ── Permissões por canal e ação (AP05b.4) ──
// Só a ilha e o Hub podem aprovar (`podeAprovar: true`). Windows e chat próprio só podem recusar.

export type CanalPermissao = "ilha" | "hub" | "windows" | "chatProprio";
export type AcaoPermissao = "aprovar" | "recusar";

export interface PermissaoCanal {
  canal: CanalPermissao;
  aprovar: boolean;
  recusar: boolean;
  podeAprovar: boolean;
}

const CANAIS_PERMISSAO = new Set<string>([
  "ilha",
  "hub",
  "windows",
  "chatProprio",
]);

export function permissoesValidas(value: unknown): value is PermissaoCanal[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        typeof (item as PermissaoCanal).canal === "string" &&
        CANAIS_PERMISSAO.has((item as PermissaoCanal).canal) &&
        typeof (item as PermissaoCanal).aprovar === "boolean" &&
        typeof (item as PermissaoCanal).recusar === "boolean" &&
        typeof (item as PermissaoCanal).podeAprovar === "boolean",
    )
  );
}

export function rotuloCanalPermissao(canal: CanalPermissao): string {
  switch (canal) {
    case "ilha":
      return t("Island");
    case "hub":
      return "Hub";
    case "windows":
      return t("Windows notifications");
    case "chatProprio":
      return t("Self chat (WhatsApp)");
  }
}

export const PermissoesBridge = {
  listar: () => ask<PermissaoCanal[]>("proativo_permissoes"),
  permitir: (canal: CanalPermissao, acao: AcaoPermissao, ativo: boolean) =>
    ask<PermissaoCanal[]>("proativo_permitir_canal", { canal, acao, ativo }),
};

// ── Prévia das decisões (AP05.1) ──
// O Rust calcula a prévia (`proativo_previa`) com exemplos fixos e inventados. Aqui só se lê a
// resposta sem confiar nela e se escolhe o rótulo de cada exemplo e de cada ação.

/** Os cinco exemplos fixos da prévia, na ordem em que a tela os mostra. */
export const EXEMPLOS_PREVIA = [
  "mensagem",
  "tarefa",
  "compromisso",
  "vencimento",
  "resumo",
] as const;
export type ExemploPrevia = (typeof EXEMPLOS_PREVIA)[number];

/** O que aconteceria agora com um exemplo. */
export type AcaoPrevia =
  | "entregarAgora"
  | "segurarAte"
  | "segurar"
  | "descartar";

const ACOES_PREVIA: readonly AcaoPrevia[] = [
  "entregarAgora",
  "segurarAte",
  "segurar",
  "descartar",
];

export interface LinhaPrevia {
  id: ExemploPrevia;
  acao: AcaoPrevia;
  /** "HH:MM" quando a retenção tem horário; `null` nas outras. */
  ate: string | null;
  /** Canais por onde sairia (ilha, som, toast, resumo). Vazio quando não sai agora. */
  canais: string[];
  motivo: string;
  /** O que o silêncio tira agora (quando segura ou descarta); `null` quando entrega. */
  impedido: string | null;
  /** O que muda em relação ao ensaio sem modos; `null` quando a decisão é a mesma. */
  mudou: string | null;
  /** Como fica o retorno do Windows (quando segura); `null` nas outras. */
  retorno: string | null;
}

export interface PreviaDecisoes {
  linhas: LinhaPrevia[];
  /** Versão dos modos a que esta prévia vale. */
  versaoRegra: number;
}

/**
 * Lê a prévia do Rust sem confiar nela: linha com id ou ação desconhecida sai; campo ausente ou
 * de tipo errado vira o padrão. Nunca aparece um exemplo sem ação.
 */
export function lerPrevia(raw: unknown): PreviaDecisoes {
  const r = (raw ?? {}) as Record<string, unknown>;
  const lista = Array.isArray(r.exemplos) ? r.exemplos : [];
  const linhas: LinhaPrevia[] = [];
  for (const item of lista) {
    const e = (item ?? {}) as Record<string, unknown>;
    const id = EXEMPLOS_PREVIA.find((x) => x === e.id);
    const acao = ACOES_PREVIA.find((x) => x === e.acao);
    if (!id || !acao) continue;
    linhas.push({
      id,
      acao,
      ate: typeof e.ate === "string" ? e.ate : null,
      canais: Array.isArray(e.canais)
        ? e.canais.filter((c): c is string => typeof c === "string")
        : [],
      motivo: typeof e.motivo === "string" ? e.motivo : "",
      impedido: typeof e.impedido === "string" ? e.impedido : null,
      mudou: typeof e.mudou === "string" ? e.mudou : null,
      retorno: typeof e.retorno === "string" ? e.retorno : null,
    });
  }
  return {
    linhas,
    versaoRegra: typeof r.versaoRegra === "number" ? r.versaoRegra : 0,
  };
}

/** O nome de cada exemplo, como o dono o reconhece. */
export function rotuloExemplo(id: ExemploPrevia): string {
  switch (id) {
    case "mensagem":
      return t("Message waiting for a reply");
    case "tarefa":
      return t("Task about to expire");
    case "compromisso":
      return t("Calendar event starting soon");
    case "vencimento":
      return t("Notice that expires during silence");
    case "resumo":
      return t("Day summary");
  }
}

/** A ação em uma frase: "Entregar agora", "Segurar até 07:00", "Segurar" ou "Descartar". */
export function textoAcao(linha: LinhaPrevia): string {
  switch (linha.acao) {
    case "entregarAgora":
      return t("Deliver now");
    case "segurarAte":
      return t("Hold until {time}", { time: linha.ate ?? "" });
    case "segurar":
      return t("Hold");
    case "descartar":
      return t("Discard");
  }
}

/** Ponte para o comando `proativo_previa`. Só lê: nada é gravado nem enviado. */
export const PrevisaBridge = {
  previa: async (): Promise<AvisosResult<PreviaDecisoes>> => {
    const res = await ask<unknown>("proativo_previa");
    return res.ok ? { ok: true, value: lerPrevia(res.value) } : res;
  },
};

/** "Até desligar" usa o teto do Rust (24 h): o dono encerra antes à mão. */
export const CONCENTRACAO_ATE_DESLIGAR_MS = 24 * 3_600_000;

/** "HH:MM" na hora local, para "até HH:MM". */
export function horaMinuto(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Há concentração em curso agora? Um prazo já passado não conta. */
export function concentracaoAtiva(e: EstadoSilencio, agoraMs: number): boolean {
  return e.concentracaoAteMs !== null && e.concentracaoAteMs > agoraMs;
}

/** O limite de "conversa esperando" que a tela aceita (o Rust confere de novo). */
export const MIN_HOURS = 1;
export const MAX_HOURS = 72;
/** O limite de "esperando resposta do outro", em dias (o Rust confere de novo). */
export const DEFAULT_FOLLOWUP_DAYS = 3;
export const MIN_FOLLOWUP_DAYS = 1;
export const MAX_FOLLOWUP_DAYS = 30;

export function clampHours(value: number): number {
  if (!Number.isFinite(value)) return MIN_HOURS;
  return Math.min(MAX_HOURS, Math.max(MIN_HOURS, Math.round(value)));
}

export function clampFollowupDays(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FOLLOWUP_DAYS;
  return Math.min(
    MAX_FOLLOWUP_DAYS,
    Math.max(MIN_FOLLOWUP_DAYS, Math.round(value)),
  );
}

/** "4 h" / "1 h". */
export function hoursLabel(hours: number): string {
  return t("{count} h", { count: String(hours) });
}

/** "3 dias" / "1 dia". */
export function daysLabel(days: number): string {
  return days === 1 ? t("1 day") : t("{count} days", { count: String(days) });
}

/** A frase do aviso na lista; o nome da conversa só aparece aqui, nunca no toast. */
export function avisoTitle(a: Aviso): string {
  const who = a.name || t("A conversation");
  switch (a.kind) {
    case "waiting":
      return t("{name} is waiting for your reply", { name: who });
    case "followUp":
      return t("{name} has not replied yet", { name: who });
    case "promise":
      return t("You promised {name}", { name: who });
    case "suggestion":
      return a.sub === "agenda"
        ? t("This looks like an appointment. Create it?")
        : t("You send this same reply every week");
    case "quota":
      return t("Low quota: Lumen stopped analysing");
    case "autoPaused":
      return t("Proactive notices paused");
  }
}

/** A nota de baixo do aviso. */
export function avisoNote(a: Aviso): string {
  switch (a.kind) {
    case "waiting":
      return a.hasDraft
        ? t("A draft is ready on the board.")
        : t("No draft yet. Open the board to see the summary.");
    case "followUp":
      return a.hasDraft
        ? t(
            "A follow-up draft is ready on the board. Nothing is sent without your click.",
          )
        : t(
            "Prepare a follow-up draft on the board. Nothing is sent without your click.",
          );
    case "promise":
      return t("Today is the day. Mark it done or dismiss it.");
    case "suggestion":
      return a.sub === "agenda"
        ? t(
            "Open the Agenda to review the proposed event. Nothing is created without your click.",
          )
        : t("Maybe this deserves a routine. Nothing was changed.");
    case "quota":
      return t(
        "Both subscriptions are under 10%. Analyses resume when the quota returns.",
      );
    case "autoPaused":
      return t(
        "I stopped notifying because nothing was opened for 5 days. Turn back on?",
      );
  }
}

/** O que ainda falta numa promessa, ou a data legível. */
export function promiseWhen(p: PromiseCard): string {
  if (!p.date) return t("No date yet: choose one");
  const [y, m, d] = p.date.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * J10.4: o rascunho da tarefa de uma promessa. A frase da conversa não vai para o título: a tarefa
 * sincroniza com o celular, e conversa não entra no sync (D2, D24). A data só vem se já existir.
 */
export function promiseTaskDraft(p: PromiseCard): {
  title: string;
  date: string | null;
} {
  return {
    title: p.name
      ? t("Keep the promise to {name}", { name: p.name })
      : t("Keep the promise"),
    date: p.date && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? p.date : null,
  };
}

export function openPromises(list: PromiseCard[]): PromiseCard[] {
  return list.filter((p) => p.state === "open" || p.state === "reminded");
}

/** O texto de um aviso na ilha: contagem para avisos gerais; em rotinas, só nome e status (nunca a prévia). */
export function islandText(n: IslandNotice): string {
  if (n.source === "routine") {
    const name = n.routineName?.trim() ?? "";
    if (name) {
      return n.routineFailure
        ? `Rotina "${name}" falhou.`
        : `Rotina "${name}" concluída.`;
    }
    return n.others > 1
      ? `Lumen: ${n.others} avisos de rotinas`
      : "Lumen: aviso de rotina";
  }
  const total = n.waiting + n.others;
  if (n.source === "vigia") {
    return total === 1
      ? t("Lumen: 1 watcher notice")
      : t("Lumen: {count} watcher notices", {
          count: String(total),
        });
  }
  if (n.waiting > 0 && n.others === 0) {
    return n.waiting === 1
      ? t("Lumen: a conversation is waiting")
      : t("Lumen: {count} conversations are waiting", {
          count: String(n.waiting),
        });
  }
  return t("Lumen: {count} new notices", {
    count: String(total),
  });
}

/** Frase em pt-BR para a lista "O que o Lumen aprendeu" em Ajustes. */
export function ruleSentence(rule: LearnedRule): string {
  switch (rule.kind) {
    case "muteChat":
      return rule.name
        ? `Não avisar mais sobre a conversa com ${rule.name}`
        : "Não avisar mais sobre uma conversa silenciada";
    case "muteSuggestionAgenda":
      return "Não avisar mais sobre sugestões de agenda";
    case "muteSuggestionRotina":
      return "Não avisar mais sobre sugestões de rotina";
  }
}
