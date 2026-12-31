// A aba Meu dia do painel grande: a parte pura, sem DOM, para testar no Node. Diz o que cada bloco lista,
// a partir do que a ilha já lê: a agenda de hoje (`IlhaInfo`, `eventsOnDay`), as promessas e tarefas do
// quadro nas colunas abertas, as tarefas do Lumen (`TasksBridge.state`, agrupadas por `groupTasks`) e a
// proposta de tarefa (`proposeFromText` e `confirmProposal`, o mesmo caminho da ilha). Quem desenha é
// src/painel/aba-dia.ts; quem chama os comandos é src/painel/painel.ts.

import {
  countdown,
  eventsOnDay,
  nextEvent,
  type IslandEvent,
} from "./ilha-info";
import type { HistorySession } from "./agent-usage";
import { historyStateLabel, recentSessions } from "./aba-agentes-hoje";
import type { KanbanBoard, KanbanCard } from "./kanban";
import { columnTitle, lastLabel, summaryLine } from "./kanban";
import { messageId, type MailMessage } from "./mail";
import {
  LIVE_PREFIX,
  OPEN_COLUMNS,
  matchSessionCard,
  messageTime,
  senderName,
  sessionStatus,
  stateLabel,
  type AgentRow,
  type PanelChatRow,
} from "./painel";
import { alvoDaProposta, tipoDaProposta, type Proposta } from "./aba-github";
import type { ApprovalInfo } from "./state";
import { t } from "../i18n/runtime";
import {
  DEFAULT_SHORTCUT_SETTINGS,
  PRIORITY_LABELS,
  formatDueLabel,
  groupTasks,
  isAmbiguousProposal,
  isValidClockTime,
  isValidIsoDate,
  type ConfirmProposalInput,
  type TodoItem,
  type TodoProposal,
  type TodoShortcutSettings,
} from "./tasks";

/** Quanto "Adiar 1 h" empurra uma tarefa (minutos). */
export const SNOOZE_MINUTES = 60;

/** Folga abaixo disso entre dois compromissos conta como bloco seguido sem pausa (5 minutos). */
export const FOLGA_COLADA_MS = 5 * 60_000;
/** Total de minutos em reuniões que já caracteriza um dia pesado sozinho (5 h). */
export const SOBRECARGA_REUNIAO_MIN = 300;
/** Total de tarefas ativas (atrasadas + hoje) que já caracteriza um dia pesado sozinho. */
export const SOBRECARGA_TAREFAS = 8;
/** Limite combinado de carga: 3 h de reuniões com 4 ou mais tarefas no dia. */
export const SOBRECARGA_COMBINADA_REUNIAO_MIN = 180;
export const SOBRECARGA_COMBINADA_TAREFAS = 4;

/** Par de compromissos com horários sobrepostos. */
export interface ConflitoAgenda {
  primeiro: IslandEvent;
  segundo: IslandEvent;
  inicioMs: number;
  fimMs: number;
}

/** Bloco de compromissos seguidos com folga menor que 5 minutos entre eles. */
export interface BlocoColado {
  inicioMs: number;
  fimMs: number;
  quantidade: number;
  menorFolgaMin: number;
}

/** Resultado determinístico da análise de conflitos, blocos colados e sobrecarga do dia. */
export interface AnaliseCargaDia {
  conflitos: ConflitoAgenda[];
  blocosColados: BlocoColado[];
  minutosReuniao: number;
  tarefasAtivas: number | null;
  sobrecarregado: boolean;
  avisos: string[];
}

const padHora = (n: number) => String(n).padStart(2, "0");

function relogioLocal(ms: number): string {
  const d = new Date(ms);
  return `${padHora(d.getHours())}:${padHora(d.getMinutes())}`;
}

export function formatarDuracaoMin(minutos: number): string {
  const m = Math.max(0, Math.round(minutos));
  const horas = Math.floor(m / 60);
  const resto = m % 60;
  if (horas === 0) return `${resto} min`;
  if (resto === 0) return `${horas}h`;
  return `${horas}h${padHora(resto)}`;
}

function formatarSobrecargaDia(
  minutosReuniao: number,
  tarefasAtivas: number,
): string {
  const tarefas = tarefasAtivas === 1 ? "1 tarefa" : `${tarefasAtivas} tarefas`;
  if (minutosReuniao > 0 && tarefasAtivas > 0) {
    return `Dia pesado: ${formatarDuracaoMin(minutosReuniao)} em reuniões e ${tarefas} hoje.`;
  }
  if (minutosReuniao > 0) {
    return `Dia pesado: ${formatarDuracaoMin(minutosReuniao)} em reuniões hoje.`;
  }
  return `Dia pesado: ${tarefas} acumuladas para hoje.`;
}

/**
 * Detector determinístico de conflitos de horário, blocos colados (< 5 min de folga) e sobrecarga do dia.
 * Ignora eventos de dia inteiro (`allDay`) e intervalos inválidos (`endMs <= startMs`).
 * Quando `tarefasAtivas` é `null` ou `undefined`, não faz julgamento de sobrecarga.
 */
export function analisarAgendaDia(
  events: readonly IslandEvent[],
  tarefasAtivas: number | null = null,
): AnaliseCargaDia {
  const timed = events
    .filter((e) => !e.allDay && e.endMs > e.startMs)
    .sort(
      (a, b) =>
        a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id),
    );

  // 1. Todos os pares com sobreposição estrita (b.startMs < a.endMs).
  const conflitos: ConflitoAgenda[] = [];
  for (let i = 0; i < timed.length; i++) {
    const a = timed[i];
    for (let j = i + 1; j < timed.length; j++) {
      const b = timed[j];
      if (b.startMs >= a.endMs) break;
      conflitos.push({
        primeiro: a,
        segundo: b,
        inicioMs: Math.max(a.startMs, b.startMs),
        fimMs: Math.min(a.endMs, b.endMs),
      });
    }
  }

  // 2. Blocos colados (0 <= folga < 5 min) e minutos totais mesclados.
  const blocosColados: BlocoColado[] = [];
  let minutosMs = 0;
  if (timed.length > 0) {
    let mergeIni = timed[0].startMs;
    let mergeFim = timed[0].endMs;

    let blocoIni = timed[0].startMs;
    let blocoFim = timed[0].endMs;
    let blocoQtd = 1;
    let blocoTemColado = false;
    let blocoMenorFolga = Number.POSITIVE_INFINITY;

    for (let i = 1; i < timed.length; i++) {
      const ev = timed[i];
      if (ev.startMs <= mergeFim) {
        mergeFim = Math.max(mergeFim, ev.endMs);
      } else {
        minutosMs += mergeFim - mergeIni;
        mergeIni = ev.startMs;
        mergeFim = ev.endMs;
      }

      const folga = ev.startMs - blocoFim;
      if (folga < 0) {
        blocoFim = Math.max(blocoFim, ev.endMs);
        blocoQtd += 1;
      } else if (folga < FOLGA_COLADA_MS) {
        blocoFim = Math.max(blocoFim, ev.endMs);
        blocoQtd += 1;
        blocoTemColado = true;
        blocoMenorFolga = Math.min(blocoMenorFolga, Math.floor(folga / 60_000));
      } else {
        if (blocoTemColado && blocoQtd >= 2) {
          blocosColados.push({
            inicioMs: blocoIni,
            fimMs: blocoFim,
            quantidade: blocoQtd,
            menorFolgaMin: blocoMenorFolga,
          });
        }
        blocoIni = ev.startMs;
        blocoFim = ev.endMs;
        blocoQtd = 1;
        blocoTemColado = false;
        blocoMenorFolga = Number.POSITIVE_INFINITY;
      }
    }
    minutosMs += mergeFim - mergeIni;
    if (blocoTemColado && blocoQtd >= 2) {
      blocosColados.push({
        inicioMs: blocoIni,
        fimMs: blocoFim,
        quantidade: blocoQtd,
        menorFolgaMin: blocoMenorFolga,
      });
    }
  }

  const minutosReuniao = Math.max(0, Math.round(minutosMs / 60_000));
  const sobrecarregado =
    tarefasAtivas !== null &&
    (minutosReuniao >= SOBRECARGA_REUNIAO_MIN ||
      tarefasAtivas >= SOBRECARGA_TAREFAS ||
      (minutosReuniao >= SOBRECARGA_COMBINADA_REUNIAO_MIN &&
        tarefasAtivas >= SOBRECARGA_COMBINADA_TAREFAS));

  const avisos: string[] = [];
  if (conflitos.length === 1) {
    const c = conflitos[0];
    const t1 = c.primeiro.title.trim() || "compromisso";
    const t2 = c.segundo.title.trim() || "compromisso";
    avisos.push(
      `Conflito de horário às ${relogioLocal(c.inicioMs)}–${relogioLocal(c.fimMs)}: ${t1} e ${t2}.`,
    );
  } else if (conflitos.length > 1) {
    const c = conflitos[0];
    avisos.push(
      `${conflitos.length} conflitos de horário hoje (primeiro às ${relogioLocal(c.inicioMs)}–${relogioLocal(c.fimMs)}).`,
    );
  }
  if (blocosColados.length === 1) {
    const b = blocosColados[0];
    avisos.push(
      `1 bloco seguido sem pausa (${relogioLocal(b.inicioMs)}–${relogioLocal(b.fimMs)}).`,
    );
  } else if (blocosColados.length > 1) {
    avisos.push(`${blocosColados.length} blocos seguidos sem pausa hoje.`);
  }
  if (sobrecarregado && tarefasAtivas !== null) {
    avisos.push(formatarSobrecargaDia(minutosReuniao, tarefasAtivas));
  }

  return {
    conflitos,
    blocosColados,
    minutosReuniao,
    tarefasAtivas,
    sobrecarregado,
    avisos,
  };
}

/** A agenda de hoje: os compromissos do dia, o destaque e os sinais determinísticos de conflito e carga. */
export interface AgendaHoje {
  lista: IslandEvent[];
  destaque: IslandEvent | null;
  conflitos: ConflitoAgenda[];
  blocosColados: BlocoColado[];
  minutosReuniao: number;
  sobrecarregado: boolean;
  avisos: string[];
}

/** Os compromissos de hoje, com o destaque e análise de conflitos/carga. `now` é o relógio da ilha (ms). */
export function agendaHoje(
  events: IslandEvent[],
  now: number,
  tarefasAtivas: number | null = null,
): AgendaHoje {
  const lista = eventsOnDay(events, new Date(now));
  const analise = analisarAgendaDia(lista, tarefasAtivas);
  return {
    lista,
    destaque: nextEvent(lista, now),
    conflitos: analise.conflitos,
    blocosColados: analise.blocosColados,
    minutosReuniao: analise.minutosReuniao,
    sobrecarregado: analise.sobrecarregado,
    avisos: analise.avisos,
  };
}

/** Como a agenda está: ainda lendo, sem nenhuma agenda conectada (leva a Ajustes) ou com agenda. */
export type AgendaState = "lendo" | "desligada" | "ligada";

/** Uma linha da lista de pendências: o título do cartão e a coluna e o resumo em uma linha. */
export interface LinhaPendencia {
  title: string;
  sub: string;
}

/** Os cartões que pedem a sua atenção no quadro: promessas e tarefas nas colunas abertas, na ordem do quadro. */
export function pendencias(board: KanbanBoard | null): KanbanCard[] {
  return (board?.cards ?? []).filter(
    (c) =>
      (c.kind === "promessa" || c.kind === "tarefa") &&
      OPEN_COLUMNS.includes(c.column),
  );
}

/** O texto de uma pendência: a coluna dela e o resumo do cartão (o que tiver). */
export function linhaDaPendencia(card: KanbanCard): LinhaPendencia {
  return {
    title: card.title,
    sub: [columnTitle(card.column), summaryLine(card)]
      .filter(Boolean)
      .join(" · "),
  };
}

/** As tarefas que importam para hoje: as atrasadas e as de hoje. O resto (sem data ou futuras) fica de fora. */
/**
 * As tarefas abertas que Meu dia mostra: atrasadas, de hoje e sem data (o "Virar tarefa" cria assim).
 * As de outro dia ficam na aba Tarefas; as concluídas ficam em Feitas.
 */
export function tarefasDeHoje(
  items: TodoItem[] | null,
  todayIso: string,
): { atrasadas: TodoItem[]; hoje: TodoItem[]; semData: TodoItem[] } {
  const groups = groupTasks([...(items ?? [])], todayIso);
  return {
    atrasadas: groups.overdue,
    hoje: groups.today,
    semData: groups.unscheduled,
  };
}

/** O número da faixa Hoje: atrasadas somadas às de hoje. */
export function contadorTarefas(
  items: TodoItem[] | null,
  todayIso: string,
): number {
  const { atrasadas, hoje } = tarefasDeHoje(items, todayIso);
  return atrasadas.length + hoje.length;
}

/** Uma tarefa na lista: o texto, e o prazo e a prioridade numa linha (omite "Normal", que é o padrão). */
export function linhaDaTarefa(
  item: TodoItem,
  now: number,
): { title: string; sub: string } {
  const due = formatDueLabel(item, new Date(now));
  const sub =
    item.priority === "normal"
      ? due
      : `${due} · ${PRIORITY_LABELS[item.priority]}`;
  return { title: item.text, sub };
}

/** Escolhas explícitas feitas pelo usuário no cartão inline antes de confirmar uma proposta. */
export interface ProposalOverrides {
  title?: string;
  due_date?: string | null;
  due_time?: string | null;
  dateResolved?: boolean;
  timeResolved?: boolean;
}

/** Uma proposta é ambígua quando a data ou a hora não ficou clara: exige escolha explícita antes de gravar. */
export function propostaAmbigua(proposal: TodoProposal): boolean {
  return isAmbiguousProposal(proposal);
}

/**
 * Só libera a confirmação quando o título não está vazio e cada campo ambíguo (data e/ou hora)
 * foi resolvido explicitamente pelo usuário ("Sem data" também resolve uma hora ambígua).
 */
export function propostaPronta(
  proposal: TodoProposal,
  overrides?: ProposalOverrides,
): boolean {
  const title = (overrides?.title ?? proposal.title).trim();
  if (title.length === 0) return false;
  if (proposal.date_state === "ambiguous" && overrides?.dateResolved !== true) {
    return false;
  }
  if (proposal.time_state === "ambiguous") {
    const clearedDate =
      overrides?.dateResolved === true && overrides?.due_date === null;
    if (overrides?.timeResolved !== true && !clearedDate) return false;
  }
  return true;
}

/** O prazo que a proposta traz ("Hoje · 14:30", "Sem data"), só com o que veio explícito. */
export function prazoDaProposta(proposal: TodoProposal, now: number): string {
  const due =
    proposal.date_state === "explicit" && isValidIsoDate(proposal.due_date)
      ? proposal.due_date
      : null;
  const time =
    due &&
    proposal.time_state === "explicit" &&
    isValidClockTime(proposal.due_time)
      ? proposal.due_time
      : null;
  return formatDueLabel(
    { due_date: due, due_time: time, alert_minutes: 0 },
    new Date(now),
  );
}

/**
 * A entrada de `confirmProposal`, montada como `views/tasks.ts` monta: a data e a hora só entram quando
 * vieram explícitas ou escolhidas explicitamente pelo usuário (a hora só com uma data), e o aviso é o
 * padrão da ilha. Nada de recorrência aqui.
 */
export function entradaDaProposta(
  proposal: TodoProposal,
  shortcuts: TodoShortcutSettings | null,
  overrides?: ProposalOverrides,
): ConfirmProposalInput {
  const hasDateOverride = overrides !== undefined && "due_date" in overrides;
  const due = hasDateOverride
    ? isValidIsoDate(overrides.due_date)
      ? overrides.due_date
      : null
    : proposal.date_state === "explicit" && isValidIsoDate(proposal.due_date)
      ? proposal.due_date
      : null;
  const hasTimeOverride = overrides !== undefined && "due_time" in overrides;
  const time = due
    ? hasTimeOverride
      ? isValidClockTime(overrides.due_time)
        ? overrides.due_time
        : null
      : proposal.time_state === "explicit" &&
          isValidClockTime(proposal.due_time)
        ? proposal.due_time
        : null
    : null;
  return {
    text: (overrides?.title ?? proposal.title).trim(),
    due_date: due,
    due_time: time,
    alert_minutes: (shortcuts ?? DEFAULT_SHORTCUT_SETTINGS)
      .default_alert_minutes,
    priority: proposal.priority,
    recurrence: null,
  };
}

/** A contagem regressiva do destaque da agenda ("Em 25 min", "Agora"), a partir do relógio da ilha. */
export function destaqueLabel(event: IslandEvent, now: number): string {
  return countdown(event.startMs, now);
}

/** Quantos remetentes a Caixa de entrada lista em "Quem mais escreveu". */
export const TOP_REMETENTES = 5;
/** Quantos caracteres do corpo de um e-mail entram na proposta de tarefa. */
export const TRECHO_EMAIL = 200;

/** Um remetente da lista de e-mails e quantos e-mails dele há nela. */
export interface Remetente {
  name: string;
  count: number;
}

/** Os remetentes com mais e-mails na lista (até cinco), o mais frequente primeiro; empate pelo nome. */
export function remetentesMais(
  names: readonly string[],
  limit = TOP_REMETENTES,
): Remetente[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "pt-BR"))
    .slice(0, limit);
}

/** O texto que vai ao modelo para "Criar tarefa" numa conversa: "<nome>: <última mensagem recebida>". */
export function textoDaConversa(
  nome: string,
  mensagens: readonly { fromMe: boolean; text: string }[],
): string {
  const ultima = [...mensagens]
    .reverse()
    .find((m) => !m.fromMe && m.text.trim() !== "");
  return ultima ? `${nome}: ${ultima.text.trim()}` : nome;
}

/** O texto que vai ao modelo para "Criar tarefa" num e-mail: "<assunto> (de <remetente>): <começo do texto>". */
export function textoDoEmail(
  assunto: string,
  remetente: string,
  corpo: string | null,
): string {
  const cabeca = `${assunto} (de ${remetente})`;
  const trecho = (corpo ?? "").trim().slice(0, TRECHO_EMAIL);
  return trecho ? `${cabeca}: ${trecho}` : cabeca;
}

// ── Central operacional: "Precisa de você" e "Em andamento" (somente dados em memória) ──

export type TipoCampoPergunta =
  | "escolha_unica"
  | "escolha_multipla"
  | "numero"
  | "data"
  | "texto";

export interface CampoPergunta {
  id: string;
  rotulo: string;
  tipo: TipoCampoPergunta;
  obrigatorio?: boolean;
  opcoes?: string[];
  min?: number | null;
  max?: number | null;
  minData?: string | null;
  maxData?: string | null;
}

export interface PerguntaPendente {
  id: string;
  text: string;
  options: string[];
  fields: CampoPergunta[];
  askedAtMs: number;
}

export type ResultadoValidacaoPergunta =
  | { ok: true; value: string | Record<string, unknown> }
  | { ok: false; error: string; fieldId?: string };

/**
 * Valida uma resposta (texto/opção simples ou mapa de campos estruturados) antes de enviar ao backend.
 * Mantém compatibilidade com perguntas simples (`options` / texto livre) e valida intervalos numéricos,
 * datas de calendário ISO (`AAAA-MM-DD`) e seleções múltiplas.
 */
export function validarRespostaPergunta(
  question: PerguntaPendente,
  answer: Record<string, unknown> | string,
): ResultadoValidacaoPergunta {
  if (question.fields.length === 0) {
    const text = typeof answer === "string" ? answer.trim() : "";
    if (!text) {
      return { ok: false, error: "Escreva ou escolha uma resposta." };
    }
    return { ok: true, value: text };
  }

  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    return {
      ok: false,
      error: "Preencha os campos da pergunta.",
      fieldId: question.fields[0]?.id,
    };
  }

  const normalized: Record<string, unknown> = {};
  for (const field of question.fields) {
    const obrigatorio = field.obrigatorio !== false;
    const raw = answer[field.id];
    const allowed = field.opcoes ?? [];

    if (field.tipo === "escolha_unica") {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) {
        if (obrigatorio) {
          return {
            ok: false,
            error: `Escolha uma opção em "${field.rotulo}".`,
            fieldId: field.id,
          };
        }
        continue;
      }
      if (allowed.length > 0 && !allowed.includes(value)) {
        return {
          ok: false,
          error: `Opção inválida em "${field.rotulo}".`,
          fieldId: field.id,
        };
      }
      normalized[field.id] = value;
    } else if (field.tipo === "escolha_multipla") {
      const items = Array.isArray(raw)
        ? raw
            .filter((v): v is string => typeof v === "string")
            .map((v) => v.trim())
            .filter(Boolean)
        : [];
      if (items.length === 0) {
        if (obrigatorio) {
          return {
            ok: false,
            error: `Selecione ao menos uma opção em "${field.rotulo}".`,
            fieldId: field.id,
          };
        }
        continue;
      }
      if (allowed.length > 0 && items.some((v) => !allowed.includes(v))) {
        return {
          ok: false,
          error: `Opção inválida em "${field.rotulo}".`,
          fieldId: field.id,
        };
      }
      normalized[field.id] = items;
    } else if (field.tipo === "numero") {
      if (raw === undefined || raw === null || raw === "") {
        if (obrigatorio) {
          return {
            ok: false,
            error: `Informe um número em "${field.rotulo}".`,
            fieldId: field.id,
          };
        }
        continue;
      }
      const num = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(num)) {
        return {
          ok: false,
          error: `Número inválido em "${field.rotulo}".`,
          fieldId: field.id,
        };
      }
      if (field.min != null && num < field.min) {
        return {
          ok: false,
          error: `"${field.rotulo}" deve ser no mínimo ${field.min}.`,
          fieldId: field.id,
        };
      }
      if (field.max != null && num > field.max) {
        return {
          ok: false,
          error: `"${field.rotulo}" deve ser no máximo ${field.max}.`,
          fieldId: field.id,
        };
      }
      normalized[field.id] = num;
    } else if (field.tipo === "data") {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) {
        if (obrigatorio) {
          return {
            ok: false,
            error: `Informe uma data em "${field.rotulo}".`,
            fieldId: field.id,
          };
        }
        continue;
      }
      if (!isValidIsoDate(value)) {
        return {
          ok: false,
          error: `Data inválida em "${field.rotulo}" (use AAAA-MM-DD).`,
          fieldId: field.id,
        };
      }
      if (field.minData && value < field.minData) {
        return {
          ok: false,
          error: `"${field.rotulo}" deve ser a partir de ${field.minData}.`,
          fieldId: field.id,
        };
      }
      if (field.maxData && value > field.maxData) {
        return {
          ok: false,
          error: `"${field.rotulo}" deve ser até ${field.maxData}.`,
          fieldId: field.id,
        };
      }
      normalized[field.id] = value;
    } else {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) {
        if (obrigatorio) {
          return {
            ok: false,
            error: `Preencha "${field.rotulo}".`,
            fieldId: field.id,
          };
        }
        continue;
      }
      normalized[field.id] = value;
    }
  }

  return { ok: true, value: normalized };
}

export type TipoPrecisa =
  | "pergunta"
  | "agente"
  | "conversa"
  | "email"
  | "proposta"
  | "quadro";

export type DestinoPrecisa =
  | { area: "pergunta"; id: string }
  | { area: "agentes"; id: string; showCard?: boolean }
  | { area: "whatsapp"; id: string }
  | { area: "email"; id: string }
  | { area: "github"; key: string }
  | { area: "quadro"; id: string };

export interface ItemPrecisa {
  id: string;
  kind: TipoPrecisa;
  title: string;
  sub: string;
  actionLabel: string;
  target: DestinoPrecisa;
  priority: number;
  ts: number;
  /** Preenchido quando `kind === "pergunta"`. */
  question?: PerguntaPendente;
}

export interface PrecisaEntrada {
  rows: readonly AgentRow[];
  pendingApproval: ApprovalInfo | null;
  /** Perguntas do assistente estacionadas aguardando resposta (até 24 h). */
  pendingQuestions?: readonly PerguntaPendente[];
  waCards: readonly KanbanCard[];
  liveChats: readonly PanelChatRow[];
  mailCards: readonly KanbanCard[];
  liveMails: readonly MailMessage[];
  proposals: readonly Proposta[];
  boardPending: readonly KanbanCard[];
}

export interface PrecisaResultado {
  /** A sessão de agente ligada a `State.pendingApproval` (desenhada no cartão embutido no topo). */
  permissaoRow: AgentRow | null;
  /** Os demais itens acionáveis, ordenados por urgência e sem duplicatas. */
  itens: ItemPrecisa[];
}

/** Quantas sessões recentes ou delegadas aparecem abaixo dos agentes vivos em "Em andamento". */
export const MAX_RETOMADA_DIA = 4;

export type EmAndamentoKind = "live" | "recent" | "delegated";

export interface AgenteEmAndamento {
  kind: EmAndamentoKind;
  id: string;
  /** Preenchido quando `kind === "live"`. */
  row?: AgentRow;
  /** Preenchido quando `kind === "recent"`. */
  session?: HistorySession;
  /** Preenchido quando `kind === "delegated"`. */
  card?: KanbanCard;
  title: string;
  sub: string;
  active: boolean;
}

export interface EmAndamentoExtra {
  history?: readonly HistorySession[] | null;
  delegated?: readonly KanbanCard[];
  /** Identificadores de sessão dos agentes vivos (para remover duplicatas no histórico/quadro). */
  liveSessionIds?: readonly string[];
  limitSecondary?: number;
}

function foldKey(text: string): string {
  return text.trim().toLocaleLowerCase("pt-BR");
}

function mailDedupeKey(sender: string, subject: string): string {
  return `${foldKey(sender)}\n${foldKey(subject)}`;
}

/**
 * Compõe a lista "Precisa de você" a partir do estado já carregado em memória:
 * 1) cartão embutido de permissão (`permissaoRow`, fora da lista para não duplicar);
 * 2) outros agentes esperando resposta, conversas com rascunho ou na coluna `precisa`,
 *    e-mails urgentes ou não lidos, propostas de ajudantes aguardando revisão e pendências do quadro.
 * Promove o item mais urgente de cada categoria para o topo, mantendo o restante ordenado abaixo.
 */
export function precisaDeVoce(input: PrecisaEntrada): PrecisaResultado {
  const pendingApproval = input.pendingApproval;
  const permissaoRow = pendingApproval
    ? (input.rows.find((r) => r.id === pendingApproval.pillId) ?? null)
    : null;

  const itens: ItemPrecisa[] = [];
  const seenIds = new Set<string>();
  const push = (item: ItemPrecisa) => {
    if (seenIds.has(item.id)) return;
    seenIds.add(item.id);
    itens.push(item);
  };

  // 0. Perguntas estacionadas do assistente (aguardando resposta estruturada ou texto).
  for (const q of input.pendingQuestions ?? []) {
    const sub =
      q.fields.length > 0
        ? `Pergunta · ${q.fields.length} ${q.fields.length === 1 ? "campo" : "campos"}`
        : q.options.length > 0
          ? `Pergunta · ${q.options.length} ${q.options.length === 1 ? "opção" : "opções"}`
          : "Pergunta do assistente";
    push({
      id: `pergunta:${q.id}`,
      kind: "pergunta",
      title: q.text,
      sub,
      actionLabel: "Responder",
      target: { area: "pergunta", id: q.id },
      priority: 5,
      ts: q.askedAtMs,
      question: q,
    });
  }

  // 1. Outros agentes esperando resposta (perguntas ou fila fora do cartão embutido).
  for (const r of input.rows) {
    if (permissaoRow && r.id === permissaoRow.id) continue;
    if (r.waiting === null && sessionStatus(r) !== "waiting") continue;
    const subParts = [
      r.waiting === "question"
        ? stateLabel("question")
        : r.waitingTool || stateLabel("approval"),
      r.folder,
    ].filter(Boolean);
    push({
      id: `agente:${r.id}`,
      kind: "agente",
      title: r.name,
      sub: subParts.join(" · "),
      actionLabel: t("Show the card"),
      target: { area: "agentes", id: r.id, showCard: true },
      priority: 10,
      ts: r.endedAt ?? 0,
    });
  }

  // 2. Conversas: primeiro rascunho pronto, depois coluna `precisa` e conversas ao vivo não lidas.
  const seenWaNames = new Set<string>();
  const draftWa: KanbanCard[] = [];
  const otherPrecisaWa: KanbanCard[] = [];
  for (const c of input.waCards) {
    seenWaNames.add(foldKey(c.title));
    if (c.draft && c.draft.trim() !== "") draftWa.push(c);
    else if (c.column === "precisa") otherPrecisaWa.push(c);
  }
  draftWa.sort((a, b) => b.lastTs - a.lastTs);
  otherPrecisaWa.sort((a, b) => b.lastTs - a.lastTs);

  for (const c of draftWa) {
    push({
      id: `wa:${c.id}`,
      kind: "conversa",
      title: c.title,
      sub: `${t("Conversation")} · ${t("Draft ready")}`,
      actionLabel: t("Open"),
      target: { area: "whatsapp", id: c.id },
      priority: 20,
      ts: c.lastTs,
    });
  }
  for (const c of otherPrecisaWa) {
    const detail = summaryLine(c) || columnTitle(c.column);
    push({
      id: `wa:${c.id}`,
      kind: "conversa",
      title: c.title,
      sub: `${t("Conversation")} · ${detail}`,
      actionLabel: t("Open"),
      target: { area: "whatsapp", id: c.id },
      priority: 40,
      ts: c.lastTs,
    });
  }
  for (const chat of input.liveChats) {
    if (chat.unread <= 0) continue;
    const nameKey = foldKey(chat.name);
    if (seenWaNames.has(nameKey)) continue;
    seenWaNames.add(nameKey);
    const liveId = LIVE_PREFIX + chat.id;
    push({
      id: `wa:${liveId}`,
      kind: "conversa",
      title: chat.name,
      sub: `${t("Conversation")} · ${t("Unread: {n}", { n: chat.unread })}`,
      actionLabel: t("Open"),
      target: { area: "whatsapp", id: liveId },
      // Mensagem não lida é o que acabou de chegar: fica acima de e-mail, proposta e quadro.
      priority: 22,
      ts: chat.lastActivity,
    });
  }

  // 3. E-mails: primeiro os da coluna `precisa` (mais recente promovido), depois os não lidos ao vivo.
  const seenMails = new Set<string>();
  const precisaMails = input.mailCards
    .filter((c) => c.column === "precisa" && c.mail)
    .sort((a, b) => b.lastTs - a.lastTs);
  for (const c of input.mailCards) {
    if (c.mail) seenMails.add(mailDedupeKey(c.mail.sender, c.mail.subject));
  }

  let promotedMail = false;
  for (const c of precisaMails) {
    if (!c.mail) continue;
    const sender = c.mail.sender.trim() || c.title;
    const subject = c.mail.subject.trim() || c.title;
    push({
      id: `mail:${c.id}`,
      kind: "email",
      title: sender,
      sub: `${t("E-mail")} · ${subject}`,
      actionLabel: t("Open"),
      target: { area: "email", id: c.id },
      priority: promotedMail ? 45 : 25,
      ts: c.lastTs,
    });
    promotedMail = true;
  }

  const liveSorted = [...input.liveMails].sort((a, b) => b.date - a.date);
  for (const m of liveSorted) {
    const sender = senderName(m);
    const k1 = mailDedupeKey(m.senderName, m.subject);
    const k2 = mailDedupeKey(m.address, m.subject);
    if (seenMails.has(k1) || seenMails.has(k2)) continue;
    seenMails.add(k1);
    seenMails.add(k2);
    const liveId = LIVE_PREFIX + messageId(m);
    push({
      id: `mail:${liveId}`,
      kind: "email",
      title: sender,
      sub: `${t("E-mail")} · ${m.subject}`,
      actionLabel: t("Open"),
      target: { area: "email", id: liveId },
      priority: promotedMail ? 47 : 25,
      ts: m.date,
    });
    promotedMail = true;
  }

  // 4. Propostas de ajudantes aguardando revisão explícita.
  const awaitingProposals = input.proposals
    .filter((p) => p.estado === "awaiting")
    .sort((a, b) => b.criadoMs - a.criadoMs);
  for (const p of awaitingProposals) {
    push({
      id: `prop:${p.id}`,
      kind: "proposta",
      title: `${tipoDaProposta(p)} · ${alvoDaProposta(p)}`,
      sub: `${t("Helper")} · ${p.titulo || t("Waiting for you")}`,
      actionLabel: t("Open"),
      target: { area: "github", key: `prop:${p.id}` },
      priority: 30,
      ts: p.criadoMs,
    });
  }

  // 5. Pendências do quadro (promessas e tarefas em colunas abertas).
  let promotedBoard = false;
  for (const c of input.boardPending) {
    const line = linhaDaPendencia(c);
    const isUrgent = c.column === "precisa" || c.column === "afazer";
    push({
      id: `quadro:${c.id}`,
      kind: "quadro",
      title: line.title,
      sub: `${t("Board")} · ${line.sub}`,
      actionLabel: t("Board"),
      target: { area: "quadro", id: c.id },
      priority: !promotedBoard && isUrgent ? 35 : 50,
      ts: c.lastTs,
    });
    if (isUrgent) promotedBoard = true;
  }

  itens.sort(
    (a, b) =>
      a.priority - b.priority ||
      b.ts - a.ts ||
      a.title.localeCompare(b.title, "pt-BR") ||
      a.id.localeCompare(b.id),
  );

  return { permissaoRow, itens };
}

/**
 * As sessões de agentes em execução ou recém-concluídas, seguidas de até 4 sessões recentes ou
 * delegadas no quadro (bloco "Em andamento"), sem duplicatas por identificador de sessão.
 * Sessões aguardando permissão/pergunta ficam fora da parte viva, pois já aparecem em "Precisa de você".
 */
export function emAndamento(
  rows: readonly AgentRow[],
  extra?: EmAndamentoExtra,
): AgenteEmAndamento[] {
  const rank = (r: AgentRow): number | null => {
    const st = sessionStatus(r);
    if (st === "waiting" || st === "idle") return null;
    if (st === "working") return 0;
    if (st === "ended") return 1;
    return 2;
  };

  const out: { item: AgenteEmAndamento; rank: number; endedAt: number }[] = [];
  const seenRowIds = new Set<string>();
  const seenSessionIds = new Set<string>();
  for (const sid of extra?.liveSessionIds ?? []) {
    const trimmed = sid.trim();
    if (trimmed) seenSessionIds.add(trimmed);
  }

  for (const r of rows) {
    if (seenRowIds.has(r.id)) continue;
    const rk = rank(r);
    if (rk === null) continue;
    seenRowIds.add(r.id);
    seenSessionIds.add(r.id);
    const active = rk === 0;
    let sub: string;
    if (active) {
      sub = [r.folder, r.doing ?? stateLabel(r.state)]
        .filter(Boolean)
        .join(" · ");
    } else if (r.finalLine) {
      const lead = r.doing && r.doing !== r.finalLine ? r.doing : r.folder;
      sub = [lead, r.finalLine].filter(Boolean).join(" · ");
    } else {
      sub = [r.folder, r.doing ?? stateLabel(r.state)]
        .filter(Boolean)
        .join(" · ");
    }
    out.push({
      rank: rk,
      endedAt: r.endedAt ?? 0,
      item: {
        kind: "live",
        id: r.id,
        row: r,
        title: r.name,
        sub,
        active,
      },
    });
  }

  out.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.endedAt - a.endedAt ||
      a.item.title.localeCompare(b.item.title, "pt-BR"),
  );

  const liveItems = out.map((x) => x.item);
  const liveRows = liveItems
    .map((x) => x.row)
    .filter((r): r is AgentRow => Boolean(r));
  const limit = extra?.limitSecondary ?? MAX_RETOMADA_DIA;
  const secondary: AgenteEmAndamento[] = [];

  if (limit > 0) {
    for (const c of extra?.delegated ?? []) {
      if (secondary.length >= limit) break;
      const cid = c.id.trim();
      if (!cid || seenSessionIds.has(cid)) continue;
      if (matchSessionCard(c, liveRows)) continue;
      seenSessionIds.add(cid);
      secondary.push({
        kind: "delegated",
        id: `delegated:${cid}`,
        card: c,
        title: c.title,
        sub: `${columnTitle(c.column)} · ${lastLabel(c.lastTs)}`,
        active: false,
      });
    }

    if (extra?.history) {
      for (const s of recentSessions(extra.history, extra.history.length)) {
        if (secondary.length >= limit) break;
        const sid = s.sessionId.trim();
        if (sid && seenSessionIds.has(sid)) continue;
        if (sid) seenSessionIds.add(sid);
        const ms = s.lastActiveAt ? Date.parse(s.lastActiveAt) : NaN;
        const when = Number.isFinite(ms) ? messageTime(ms) : t("Unknown time");
        secondary.push({
          kind: "recent",
          id: `recent:${sid || `${s.agent}:${s.project ?? ""}:${s.lastActiveAt ?? ""}`}`,
          session: s,
          title: `${s.agent} · ${s.project ?? t("Project not identified")}`,
          sub: `${historyStateLabel(s.state)} · ${when}`,
          active: false,
        });
      }
    }
  }

  return [...liveItems, ...secondary];
}

/** Filtro de categoria exibido em "Precisa de você" ("all" = Tudo). */
export type FiltroPrecisa = "all" | TipoPrecisa;

/** Quantidade padrão de itens visíveis em "Precisa de você" antes de "Ver mais N". */
export const LIMITE_PRECISA = 3;

const ORDEM_CATEGORIAS: readonly TipoPrecisa[] = [
  "pergunta",
  "conversa",
  "email",
  "proposta",
  "quadro",
  "agente",
];

export interface CategoriaPrecisa {
  id: FiltroPrecisa;
  count: number;
}

export interface PrecisaVisivel {
  effectiveFilter: FiltroPrecisa;
  total: number;
  visible: ItemPrecisa[];
  hiddenCount: number;
  categories: CategoriaPrecisa[];
}

/**
 * Monta os chips de categoria de "Precisa de você" (apenas categorias com 1+ itens).
 * Só retorna chips quando existem 2 ou mais categorias distintas para filtrar.
 */
export function categoriasPrecisa(
  itens: readonly ItemPrecisa[],
): CategoriaPrecisa[] {
  const counts = new Map<TipoPrecisa, number>();
  for (const item of itens) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  const present: CategoriaPrecisa[] = [];
  for (const kind of ORDEM_CATEGORIAS) {
    const count = counts.get(kind) ?? 0;
    if (count > 0) present.push({ id: kind, count });
  }
  if (present.length < 2) return [];
  return [{ id: "all", count: itens.length }, ...present];
}

/**
 * Filtra os itens de "Precisa de você" pela categoria ativa (voltando para "all" se vazia)
 * e aplica o limite inicial quando a lista está recolhida.
 */
export function filtrarPrecisa(
  itens: readonly ItemPrecisa[],
  filter: FiltroPrecisa,
  expanded: boolean,
  limit = LIMITE_PRECISA,
): PrecisaVisivel {
  const categories = categoriasPrecisa(itens);
  const hasFilter =
    filter === "all" || itens.some((item) => item.kind === filter);
  const effectiveFilter: FiltroPrecisa = hasFilter ? filter : "all";
  const filtered =
    effectiveFilter === "all"
      ? [...itens]
      : itens.filter((item) => item.kind === effectiveFilter);
  const total = filtered.length;
  const visible = expanded ? filtered : filtered.slice(0, limit);
  const hiddenCount = Math.max(0, total - visible.length);
  return { effectiveFilter, total, visible, hiddenCount, categories };
}

// ── AP01.2: a pauta de hoje no Meu dia (lida pelo Rust em `vigia_pauta_do_dia`) ──

/** De onde veio o item da pauta (o código que o Rust manda). */
export type FontePauta =
  | "conversa"
  | "tarefa"
  | "agenda"
  | "email"
  | "nota"
  | "orbit"
  | "promessa";

/** O que o dono faz com o item (o código que o Rust manda). */
export type PapelPauta =
  | "devo_responder"
  | "aguardo_resposta"
  | "compromisso"
  | "prazo"
  | "promessa";

export interface ItemPautaDia {
  /** Id opaco ("tarefa:<id>", "agenda:<id>", "conversa:<cartão>"). */
  id: string;
  fonte: FontePauta;
  papel: PapelPauta;
  titulo: string;
  venceMs: number | null;
  fimMs?: number | null;
  /** Origem da conversa ainda não confirmada: "Abrir" leva à conversa e não cria compromisso. */
  ambigua: boolean;
  /** O id sem o prefixo da fonte (id da tarefa, do compromisso ou o cartão da conversa). */
  alvo: string;
}

export interface PautaDia {
  itens: ItemPautaDia[];
  /** Fontes que não responderam nesta leitura: aparecem como "Sem leitura", nunca como vazias. */
  indisponiveis: FontePauta[];
  omitidosComPrazo?: number;
  avisos?: string[];
  conflitos?: number;
  blocosColados?: number;
  minutosReuniao?: number;
  sobrecarregado?: boolean;
  /** Notas de memória pessoal relevantes para a pauta (omitidas no modo privado). */
  memoriaNotas?: string[];
}

/** Para onde leva "Abrir" de cada item da pauta. */
export type AcaoPauta =
  | { area: "tarefa"; taskId: string }
  | { area: "agenda" }
  | { area: "conversa"; cartaoId: string; ambigua: boolean }
  | { area: "email"; emailId: string }
  | { area: "nota" }
  | { area: "promessa"; promessaId: string };

/** Destino do botão "Cobrar" em itens de `aguardo_resposta` (rascunho, nunca envia). */
export type AcaoCobrarPauta =
  | { fonte: "conversa"; cartaoId: string }
  | { fonte: "email"; emailId: string };

/**
 * O destino de "Abrir" de um item da pauta: tarefa vai ao Hub em Tarefas, compromisso à agenda,
 * conversa à aba Conversas do painel (pelo id do cartão), nota ao Anotador do Hub, promessa aos
 * Avisos do Hub e e-mail aguardando resposta ao rascunho de cobrança. Origem ambígua abre a
 * conversa e só. Sem alvo, ou de fonte sem tela (Orbit ou e-mail fora de aguardo), não há ação.
 */
export function acaoDaPauta(item: ItemPautaDia): AcaoPauta | null {
  if (item.alvo.trim() === "") return null;
  switch (item.fonte) {
    case "tarefa":
      return { area: "tarefa", taskId: item.alvo };
    case "agenda":
      return { area: "agenda" };
    case "conversa":
      return { area: "conversa", cartaoId: item.alvo, ambigua: item.ambigua };
    case "email":
      return item.papel === "aguardo_resposta"
        ? { area: "email", emailId: item.alvo }
        : null;
    case "nota":
      return { area: "nota" };
    case "promessa":
      return { area: "promessa", promessaId: item.alvo };
    default:
      return null;
  }
}

/**
 * Ação "Cobrar" para linhas de `aguardo_resposta` (WhatsApp cria rascunho local no quadro;
 * e-mail pessoal salva rascunho de resposta na conta pessoal). Nunca envia nada.
 */
export function cobrarDaPauta(item: ItemPautaDia): AcaoCobrarPauta | null {
  if (item.papel !== "aguardo_resposta" || item.alvo.trim() === "") {
    return null;
  }
  if (item.fonte === "conversa") {
    return { fonte: "conversa", cartaoId: item.alvo };
  }
  if (item.fonte === "email") {
    return { fonte: "email", emailId: item.alvo };
  }
  return null;
}
