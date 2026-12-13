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
import type { KanbanBoard, KanbanCard } from "./kanban";
import { columnTitle, summaryLine } from "./kanban";
import { OPEN_COLUMNS } from "./painel";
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

/** A agenda de hoje: os compromissos do dia e o que está em andamento ou é o próximo (fica destacado). */
export interface AgendaHoje {
  lista: IslandEvent[];
  destaque: IslandEvent | null;
}

/** Os compromissos de hoje, com o destaque. `now` é o relógio da ilha (ms). */
export function agendaHoje(events: IslandEvent[], now: number): AgendaHoje {
  const lista = eventsOnDay(events, new Date(now));
  return { lista, destaque: nextEvent(lista, now) };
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
export function tarefasDeHoje(
  items: TodoItem[] | null,
  todayIso: string,
): { atrasadas: TodoItem[]; hoje: TodoItem[] } {
  const groups = groupTasks([...(items ?? [])], todayIso);
  return { atrasadas: groups.overdue, hoje: groups.today };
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
