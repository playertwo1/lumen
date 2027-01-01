// Falas do Lumen (spec docs/superpowers/specs/2026-12-12-lumen-proativo.md): um cartão curto que a ilha
// abre sozinha, com o personagem, 1 a 3 linhas e até 3 botões. Não grava nem envia nada.
//
// Esta é a parte pura (sem DOM, sem rede): quando o bom dia é devido e o que ele diz. O `BomDia` no
// fim junta o que a ilha já lê (agenda do IlhaInfo, tarefas, quadro e e-mail) e pede a vista "fala".
//
// Como o resumo de segunda (recap/recap.ts), nada aqui roda num timer: o bom dia é conferido quando a
// saudação de abertura acaba e quando a ilha acorda do escondido (o dono voltou ao computador).
// Frases em português puro, escritas direto (sem passar por `t`).

import type { PageId } from "../hub/shell";
import { dayKey } from "./calendar";
import {
  eventTime,
  eventsOnDay,
  pendingEvents,
  type IslandEvent,
} from "./ilha-info";
import type {
  ActionSource,
  PreparedActionChatContext,
  PreparedActionKind,
} from "./esperando-voce";
import type { NoteSummary } from "./flow";
import type { KanbanCard } from "./kanban";
import type { OpenPromiseSummary } from "./bridge";
import {
  analisarAgendaDia,
  tarefasDeHoje,
  type AnaliseCargaDia,
  type BlocoColado,
  type ConflitoAgenda,
} from "./aba-dia";
import type { TodoItem } from "./tasks";
import {
  BOM_DIA_ATE,
  BOM_DIA_HORA_PADRAO,
  chaveCaladaInstrucao,
  FECHAR_DIA_ATE,
  FECHAR_DIA_HORA_PADRAO,
  horaDoBomDia,
  horaDoFecharDia,
  MAX_INSTRUCOES,
  MAX_TEXTO_INSTRUCAO,
} from "./falas-prefs";

export {
  analisarAgendaDia,
  type AnaliseCargaDia,
  type BlocoColado,
  type ConflitoAgenda,
  BOM_DIA_ATE,
  BOM_DIA_HORA_PADRAO,
  chaveCaladaInstrucao,
  FECHAR_DIA_ATE,
  FECHAR_DIA_HORA_PADRAO,
  horaDoBomDia,
  horaDoFecharDia,
  MAX_INSTRUCOES,
  MAX_TEXTO_INSTRUCAO,
};

export type FalaAcao =
  | "verDia"
  | "abrirChat"
  | "responder"
  | "reconectar"
  | "depois"
  | "fechar"
  | "entrar"
  | "verAgenda"
  | "menosDisso"
  | "adiarTudo"
  | "desfazer"
  | "religar"
  | "confirmarAcao"
  | "perguntarLumen";

/** Proposta opcional allowlisted de uma checagem agendada (nunca executa ferramentas nem envia sozinha). */
export type AcaoFalaProposta =
  | { tipo: "criar_tarefa"; titulo: string; data?: string | null }
  | { tipo: "rascunho_whatsapp"; destino: string; rascunho: string }
  | {
      tipo: "rascunho_email";
      destino: string;
      assunto: string;
      rascunho: string;
    };

export interface FalaInstrucaoResultado {
  fim: string;
  texto: string | null;
  acao?: AcaoFalaProposta | null;
  actionId?: string | null;
  decisionToken?: string | null;
}

/** Máximo de ações preparadas exibidas em um cartão de briefing (alinhado com `MAX_DAILY_BRIEFING_ACTIONS`). */
export const MAX_BRIEFING_ACTIONS = 4;

/** Modos suportados pela síntese cruzada de briefing no backend Rust. */
export type BriefingModo = "morning" | "evening" | "weekly";

/** Ação preparada devolvida por `falas_briefing_sintetizar` com token de uso único. */
export interface BriefingAcaoPreparada {
  id: string;
  decisionToken: string;
  actionLabel: string;
  title: string;
  context: string;
  draftPreview?: string | null;
  actionKind: PreparedActionKind;
  acao?: AcaoFalaProposta;
}

/** Resultado retornado pelo comando Rust `falas_briefing_sintetizar`. */
export interface BriefingSinteseResultado {
  fim: string;
  destaques?: string[];
  acoes?: BriefingAcaoPreparada[];
}

/** Síntese estruturada opcional aplicada a `bomDia`, `fecharDia` e `falaBalancoSemanal`. */
export interface BriefingSintese {
  destaques?: string[] | null;
  acoes?: BomDiaPreparedAction[] | null;
}

/** Uma checagem com instrução (o mesmo formato de `InstrucaoFala` em state.ts). */
export interface InstrucaoDoDono {
  id: string;
  texto: string;
  hora: number;
  minuto: number;
  diasUteis: boolean;
  ligada: boolean;
}

/** Os tipos de cutucada (fala 2) e todas as falas silenciáveis com "Menos disso". */
export type Cutucada = "compromisso" | "conversa";
export type FalaSilenciavel =
  | "bomDia"
  | "fecharDia"
  | "balancoSemanal"
  | "instrucao"
  | Cutucada;
export type FalaKind = FalaSilenciavel | "adiadas" | "autoPausa";

export function isFalaSilenciavel(kind: FalaKind): kind is FalaSilenciavel {
  return (
    kind === "bomDia" ||
    kind === "fecharDia" ||
    kind === "balancoSemanal" ||
    kind === "instrucao" ||
    kind === "compromisso" ||
    kind === "conversa"
  );
}

/** O que a vista "fala" mostra. */
export interface Fala {
  kind: FalaKind;
  title: string;
  lines: string[];
  actions: FalaAcao[];
  /** O link de "Entrar" (compromisso com videochamada). */
  link?: string;
  /** A página dos Ajustes que "Reconectar" abre. */
  pagina?: PageId;
  /** O id da checagem com instrução (para "Menos disso" calar só ela por 7 dias). */
  instrucaoId?: string;
  /** Ação preparada opcional devolvida por uma checagem agendada (allowlist estrita). */
  acaoProposta?: AcaoFalaProposta;
  actionId?: string;
  decisionToken?: string;
  confirmLabel?: string;
  /** Prévia concisa do rascunho da ação preparada, quando disponível. */
  draftPreview?: string;
  /** Contexto estruturado para "Perguntar à Lúmen" abrir o chat sem enviar sozinho. */
  preparedActionContext?: PreparedActionChatContext;
  actionKind?: PreparedActionKind;
  /** Até `MAX_BRIEFING_ACTIONS` (4) ações preparadas confirmáveis no cartão de briefing. */
  preparedActions?: BomDiaPreparedAction[];
}

/** No máximo tantas cutucadas por dia; depois o motivo volta a ser só o aviso curto de sempre. */
export const CUTUCADAS_POR_DIA = 3;
/** "Menos disso" cala o tipo por este tempo. */
export const CALAR_MS = 7 * 86_400_000;

/** O bom dia é devido: ainda não saiu hoje, já passou do horário escolhido e ainda não é meio-dia. */
export function bomDiaDevido(
  now: Date,
  ultimoDia: string,
  hora: number,
): boolean {
  const h = now.getHours();
  return (
    ultimoDia !== dayKey(now) && h >= horaDoBomDia(hora) && h < BOM_DIA_ATE
  );
}

/** Ação preparada pendente do resumo do dia para confirmação em um clique na ilha. */
export interface BomDiaPreparedAction {
  id: string;
  decisionToken: string;
  actionLabel?: string | null;
  source?: ActionSource;
  title?: string | null;
  context?: string | null;
  draftPreview?: string | null;
  actionKind?: PreparedActionKind;
}

/** O que o bom dia lê. `null` é "essa fonte não respondeu": some da fala (nunca vira zero). */
export interface BomDiaEntrada {
  now: Date;
  /** A agenda do IlhaInfo, ou `null` sem nenhuma agenda lida. */
  events: IslandEvent[] | null;
  tasks: TodoItem[] | null;
  /** Os cartões de conversa na coluna "precisa de você", na ordem do quadro. */
  waiting: KanbanCard[] | null;
  /** Os cartões de conversa na coluna "esperando" (aguardando retorno do outro). */
  waitingOther?: KanbanCard[] | null;
  /** As promessas em aberto (resumo do `proativo` ou cartões legados). */
  promises?: readonly (KanbanCard | OpenPromiseSummary)[] | null;
  unreadMail: number | null;
  /** "Mostrar nomes nas falas": sem ele, a fala diz só quantas conversas esperam. */
  showNames: boolean;
  /**
   * As contas conectadas que não deu para ler (L-MB4, estudo do OpenMausBot): o nome e a página dos Ajustes
   * em que se reconecta. Conta que nunca foi conectada não entra.
   */
  semLeitura?: { nome: string; pagina: PageId }[];
  /** Ação preparada de maior prioridade do resumo do dia para confirmação em um clique. */
  preparedAction?: BomDiaPreparedAction | null;
  /** Até 4 ações preparadas pendentes do resumo do dia (cada uma com token de uso único). */
  preparedActions?: BomDiaPreparedAction[] | null;
  /** Síntese cruzada opcional devolvida pelo backend (fallback determinístico quando ausente). */
  sintese?: BriefingSintese | null;
  /** Notas de memória pessoal relevantes para a pauta (omitidas no modo privado). */
  memoriaNotas?: string[] | null;
}

/** "Não consegui ler: Google Agenda e e-mail." */
function linhaSemLeitura(fontes: { nome: string }[]): string | null {
  const nomes = [...new Set(fontes.map((f) => f.nome.trim()).filter(Boolean))];
  if (nomes.length === 0) return null;
  const lista =
    nomes.length === 1
      ? nomes[0]
      : `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;
  return `Não consegui ler: ${lista}.`;
}

const plural = (n: number, um: string, varios: string) =>
  `${n} ${n === 1 ? um : varios}`;

function linhaAgenda(events: IslandEvent[], now: Date): string | null {
  const hoje = eventsOnDay(events, now);
  const proximos = pendingEvents(hoje, now.getTime()).filter(
    (e) => e.startMs > now.getTime(),
  );
  const proximo = proximos[0];
  if (!proximo) return null;
  const titulo = proximo.title.trim() || "compromisso";
  const resto = proximos.length - 1;
  return resto > 0
    ? `Às ${eventTime(proximo)}, ${titulo}, e mais ${plural(resto, "compromisso", "compromissos")} hoje.`
    : `Às ${eventTime(proximo)}, ${titulo}.`;
}

function linhaTarefas(tasks: TodoItem[], now: Date): string | null {
  const { atrasadas, hoje } = tarefasDeHoje(tasks, dayKey(now));
  const a = atrasadas.length;
  const d = hoje.length;
  if (a > 0 && d > 0)
    return `${plural(a, "tarefa atrasada", "tarefas atrasadas")} e ${d} para hoje.`;
  if (a > 0) return `${plural(a, "tarefa atrasada", "tarefas atrasadas")}.`;
  if (d > 0) return `${plural(d, "tarefa", "tarefas")} para hoje.`;
  return null;
}

function linhaConversas(
  waiting: KanbanCard[] | null,
  unreadMail: number | null,
  showNames: boolean,
): string | null {
  const parts: string[] = [];
  const n = waiting?.length ?? 0;
  if (waiting && n > 0) {
    const nome = waiting[0].title.trim();
    if (showNames && nome)
      parts.push(
        n === 1
          ? `${nome} espera resposta`
          : `${nome} e mais ${n - 1} esperam resposta`,
      );
    else
      parts.push(
        n === 1
          ? "1 conversa esperando resposta"
          : `${n} conversas esperando resposta`,
      );
  }
  if (unreadMail != null && unreadMail > 0)
    parts.push(plural(unreadMail, "e-mail não lido", "e-mails não lidos"));
  return parts.length > 0 ? `${parts.join(", ")}.` : null;
}

function linhaPromessas(
  promises: readonly (KanbanCard | OpenPromiseSummary)[] | null | undefined,
): string | null {
  const n = promises?.length ?? 0;
  if (!promises || n === 0) return null;
  return `${plural(n, "promessa em aberto", "promessas em aberto")}.`;
}

function linhaAguardandoOutro(
  waitingOther: KanbanCard[] | null | undefined,
  showNames: boolean,
): string | null {
  const n = waitingOther?.length ?? 0;
  if (!waitingOther || n === 0) return null;
  const nome = waitingOther[0].title.trim();
  if (showNames && nome) {
    return n === 1
      ? `Aguardando resposta de ${nome}.`
      : `Aguardando resposta de ${nome} e mais ${n - 1}.`;
  }
  return n === 1
    ? "1 conversa aguardando retorno."
    : `${n} conversas aguardando retorno.`;
}

function linhaMemoria(notas: string[] | null | undefined): string | null {
  const limpas = (notas ?? []).map((n) => n.trim()).filter(Boolean);
  if (limpas.length === 0) return null;
  const primeira = limpas[0].replace(/\s+/g, " ");
  if (limpas.length === 1) {
    return `Memória relevante: ${curto(primeira, 110)}`;
  }
  return `Memória relevante: ${curto(primeira, 88)} (+${limpas.length - 1}).`;
}

/** Normaliza, deduplica por id e limita até `MAX_BRIEFING_ACTIONS` (4) ações com token válido. */
function coletarAcoesPreparadas(
  ...grupos: (
    | BomDiaPreparedAction
    | BomDiaPreparedAction[]
    | null
    | undefined
  )[]
): BomDiaPreparedAction[] {
  const out: BomDiaPreparedAction[] = [];
  const seen = new Set<string>();
  for (const grupo of grupos) {
    if (!grupo) continue;
    const lista = Array.isArray(grupo) ? grupo : [grupo];
    for (const item of lista) {
      if (!item?.id || !item.decisionToken) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
      if (out.length >= MAX_BRIEFING_ACTIONS) return out;
    }
  }
  return out;
}

function destaquesLimpos(destaques: string[] | null | undefined): string[] {
  return (destaques ?? [])
    .map((d) => d.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .slice(0, MAX_BRIEFING_ACTIONS);
}

function anexarAcoesPreparadas(
  fala: Fala,
  preparedList: BomDiaPreparedAction[],
  fallbackTitle: string,
): void {
  const primary = preparedList[0] ?? null;
  if (!primary) return;
  fala.preparedActions = preparedList;
  fala.actionId = primary.id;
  fala.decisionToken = primary.decisionToken;
  fala.confirmLabel = primary.actionLabel?.trim() || ROTULO_ACAO.confirmarAcao;
  const preparedDraft = primary.draftPreview?.trim()
    ? curto(primary.draftPreview.trim().replace(/\s+/g, " "), 120)
    : null;
  if (preparedDraft) fala.draftPreview = preparedDraft;
  fala.preparedActionContext = {
    id: primary.id,
    source: primary.source ?? "daily_briefing",
    title:
      primary.title?.trim() || primary.actionLabel?.trim() || fallbackTitle,
    context: primary.context?.trim() || "",
    draftPreview: primary.draftPreview?.trim() || null,
  };
  if (primary.actionKind) fala.actionKind = primary.actionKind;
}

/**
 * O bom dia: a agenda, as tarefas, quem espera, promessas em aberto, aguardando retorno e por último
 * o que não deu para ler (conta conectada sem resposta). Quando há síntese cruzada válida, exibe os
 * destaques sintetizados e até 4 ações preparadas confirmáveis; caso contrário, usa o resumo determinístico.
 * `null` quando nenhuma fonte foi lida e nenhuma conta ficou sem leitura: não há o que dizer, e o dia fica por marcar.
 */
export function bomDia(e: BomDiaEntrada): Fala | null {
  const falta = linhaSemLeitura(e.semLeitura ?? []);
  const memoria = linhaMemoria(e.memoriaNotas);
  const sinteseDestaques = destaquesLimpos(e.sintese?.destaques);
  if (
    e.events == null &&
    e.tasks == null &&
    e.waiting == null &&
    e.waitingOther == null &&
    e.promises == null &&
    e.unreadMail == null &&
    !memoria &&
    !falta &&
    sinteseDestaques.length === 0
  )
    return null;
  const lines: string[] = [];
  if (sinteseDestaques.length > 0) {
    lines.push(...sinteseDestaques);
  } else {
    // Todas as linhas ficam; a do que faltou entra no fim, sem tirar nenhuma.
    lines.push(
      ...[
        e.events ? linhaAgenda(e.events, e.now) : null,
        e.tasks ? linhaTarefas(e.tasks, e.now) : null,
        linhaConversas(e.waiting, e.unreadMail, e.showNames),
        linhaPromessas(e.promises),
        linhaAguardandoOutro(e.waitingOther, e.showNames),
        memoria,
      ].filter((l): l is string => l != null),
    );
    const semLeitura = e.semLeitura ?? [];
    const agendaIndisponivel =
      e.events == null || semLeitura.some((f) => f.pagina === "agenda");
    const tarefasIndisponiveis =
      e.tasks == null || semLeitura.some((f) => f.pagina === "tasks");
    if (!agendaIndisponivel && !tarefasIndisponiveis && e.events && e.tasks) {
      const hoje = eventsOnDay(e.events, e.now);
      const { atrasadas, hoje: tarefasHoje } = tarefasDeHoje(
        e.tasks,
        dayKey(e.now),
      );
      const tarefasAtivas =
        atrasadas.filter((t) => !t.done).length +
        tarefasHoje.filter((t) => !t.done).length;
      const analise = analisarAgendaDia(hoje, tarefasAtivas);
      lines.push(...analise.avisos);
    }
  }
  if (falta) lines.push(falta);
  const preparedList = coletarAcoesPreparadas(
    e.sintese?.acoes,
    e.preparedActions,
    e.preparedAction,
  );
  const prepared = preparedList[0] ?? null;
  const preparedDraft =
    preparedList.length === 1 && prepared?.draftPreview?.trim()
      ? curto(prepared.draftPreview.trim().replace(/\s+/g, " "), 120)
      : null;
  if (preparedDraft) {
    lines.push(`Rascunho: ${preparedDraft}`);
  }
  const actions: FalaAcao[] = prepared
    ? [
        "confirmarAcao",
        "perguntarLumen",
        falta ? "reconectar" : "verDia",
        "depois",
        "menosDisso",
      ]
    : ["verDia"];
  if (!prepared) {
    // Até 3 botões: "Responder" vem antes de "Reconectar"; a linha diz o que faltou de qualquer jeito.
    if ((e.waiting?.length ?? 0) > 0) actions.push("responder");
    else if (falta) actions.push("reconectar");
    actions.push("depois", "menosDisso");
  }
  const fala: Fala = {
    kind: "bomDia",
    title: "Bom dia!",
    lines: lines.length > 0 ? lines : ["Nada marcado para hoje."],
    actions,
  };
  if (falta) fala.pagina = e.semLeitura?.[0]?.pagina;
  anexarAcoesPreparadas(fala, preparedList, "Resumo do dia");
  return fala;
}

/** O rótulo de cada botão. */
export const ROTULO_ACAO: Record<FalaAcao, string> = {
  verDia: "Ver meu dia",
  abrirChat: "Abrir no chat",
  responder: "Responder",
  reconectar: "Reconectar",
  depois: "Depois",
  fechar: "Fechar",
  entrar: "Entrar",
  verAgenda: "Ver agenda",
  menosDisso: "Menos disso",
  adiarTudo: "Adiar tudo para amanhã",
  desfazer: "Desfazer",
  religar: "Religar",
  confirmarAcao: "Confirmar ação",
  perguntarLumen: "Perguntar à Lúmen",
};

/** Rótulo do botão de confirmação de um clique para uma ação proposta em checagem agendada. */
export function rotuloAcaoProposta(acao: AcaoFalaProposta): string {
  switch (acao.tipo) {
    case "criar_tarefa":
      return "Criar tarefa";
    case "rascunho_whatsapp":
      return "Preparar resposta";
    case "rascunho_email":
      return "Abrir rascunho";
  }
}

// ── Fechar o dia (fala 3) ──

/** Só em dia útil, uma vez por dia, do horário escolhido até as 22h. */
export function fecharDiaDevido(
  now: Date,
  ultimoDia: string,
  hora: number,
): boolean {
  const dow = now.getDay();
  const h = now.getHours();
  return (
    dow >= 1 &&
    dow <= 5 &&
    ultimoDia !== dayKey(now) &&
    h >= horaDoFecharDia(hora) &&
    h < FECHAR_DIA_ATE
  );
}

/** Uma tarefa adiada: o prazo de antes (para o Desfazer) e o de depois. */
export interface Adiamento {
  id: string;
  antes: { due_date: string | null; due_time: string | null };
  depois: { due_date: string; due_time: string | null };
}

function amanha(now: Date): string {
  return dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

/**
 * O que "Adiar tudo para amanhã" mexe: as tarefas abertas de hoje e as atrasadas, que vão para amanhã com a
 * mesma hora. As recorrentes ficam de fora (adiar uma mexeria na série).
 */
export function planoDeAdiar(tasks: TodoItem[], now: Date): Adiamento[] {
  const { atrasadas, hoje } = tarefasDeHoje(tasks, dayKey(now));
  return [...atrasadas, ...hoje]
    .filter((t) => !t.done && !t.recurrence)
    .map((t) => ({
      id: t.id,
      antes: { due_date: t.due_date, due_time: t.due_time },
      depois: { due_date: amanha(now), due_time: t.due_time },
    }));
}

/** Contexto extra opcional do fechar o dia: promessas, conversas, agenda cedo de amanhã, síntese e ações preparadas. */
export interface FecharDiaContexto {
  promises?: readonly (KanbanCard | OpenPromiseSummary)[] | null;
  waiting?: KanbanCard[] | null;
  waitingOther?: KanbanCard[] | null;
  /** Eventos da agenda (filtrados para compromissos com hora de amanhã antes das 10h). */
  tomorrowEvents?: IslandEvent[] | null;
  showNames?: boolean;
  /** Até 4 ações preparadas confirmáveis para fechar pendências do dia. */
  preparedActions?: BomDiaPreparedAction[] | null;
  /** Síntese cruzada opcional devolvida pelo backend (fallback determinístico quando ausente). */
  sintese?: BriefingSintese | null;
}

function linhaAmanhaCedo(
  events: IslandEvent[] | null | undefined,
  now: Date,
): string | null {
  if (!events || events.length === 0) return null;
  const amanhaDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
  );
  const cedo = eventsOnDay(events, amanhaDate)
    .filter((e) => !e.allDay && new Date(e.startMs).getHours() < 10)
    .sort((x, y) => x.startMs - y.startMs);
  if (cedo.length === 0) return null;
  const primeiro = cedo[0];
  const titulo = primeiro.title.trim() || "compromisso";
  const resto = cedo.length - 1;
  return resto > 0
    ? `Amanhã cedo: ${eventTime(primeiro)}, ${titulo} (+${resto}).`
    : `Amanhã cedo: ${eventTime(primeiro)}, ${titulo}.`;
}

/** O fechar o dia, ou `null` quando não ficou nada de hoje nem compromissos extras em aberto. */
export function fecharDia(
  tasks: TodoItem[],
  now: Date,
  ctx?: FecharDiaContexto,
): Fala | null {
  const sinteseDestaques = destaquesLimpos(ctx?.sintese?.destaques);
  const preparedList = coletarAcoesPreparadas(
    ctx?.sintese?.acoes,
    ctx?.preparedActions,
  );
  const lines: string[] = [];
  if (sinteseDestaques.length > 0) {
    lines.push(...sinteseDestaques);
  } else {
    const { atrasadas, hoje } = tarefasDeHoje(tasks, dayKey(now));
    const a = atrasadas.filter((t) => !t.done).length;
    const d = hoje.filter((t) => !t.done).length;
    if (a + d > 0) {
      const partes: string[] = [];
      if (d > 0)
        partes.push(
          d === 1 ? "Ficou 1 tarefa de hoje" : `Ficaram ${d} tarefas de hoje`,
        );
      if (a > 0)
        partes.push(
          d > 0
            ? `${plural(a, "atrasada", "atrasadas")}`
            : a === 1
              ? "Ficou 1 tarefa atrasada"
              : `Ficaram ${a} tarefas atrasadas`,
        );
      lines.push(`${partes.join(" e ")}.`);
    }
    if (ctx) {
      const showNames = ctx.showNames ?? false;
      const conv = linhaConversas(ctx.waiting ?? null, null, showNames);
      if (conv) lines.push(conv);
      const prom = linhaPromessas(ctx.promises);
      if (prom) lines.push(prom);
      const aguardo = linhaAguardandoOutro(ctx.waitingOther, showNames);
      if (aguardo) lines.push(aguardo);
      const amanhaCedo = linhaAmanhaCedo(ctx.tomorrowEvents, now);
      if (amanhaCedo) lines.push(amanhaCedo);
    }
  }
  if (lines.length === 0) return null;
  const temAdiar = planoDeAdiar(tasks, now).length > 0;
  const actions: FalaAcao[] = [];
  if (preparedList.length > 0) actions.push("confirmarAcao");
  if (temAdiar) actions.push("adiarTudo");
  if (preparedList.length > 0) actions.push("perguntarLumen");
  actions.push("verDia", "depois", "menosDisso");
  const fala: Fala = {
    kind: "fecharDia",
    title: "Fechando o dia",
    lines,
    actions,
  };
  anexarAcoesPreparadas(fala, preparedList, "Fechando o dia");
  return fala;
}

/** Cartão conciso da ilha para o Balanço da semana (sexta à tarde ou segunda de manhã se pulado). */
export function falaBalancoSemanal(resumo: {
  completedCount: number;
  slippingTasks: { id: string }[];
  agingPromises: { id: string }[];
  overloadedDays: number;
  hasSignals: boolean;
  preparedActions?: BomDiaPreparedAction[] | null;
  sintese?: BriefingSintese | null;
}): Fala | null {
  const sinteseDestaques = destaquesLimpos(resumo.sintese?.destaques);
  const preparedList = coletarAcoesPreparadas(
    resumo.sintese?.acoes,
    resumo.preparedActions,
  );
  if (!resumo.hasSignals && sinteseDestaques.length === 0) return null;
  const lines: string[] = [];
  if (sinteseDestaques.length > 0) {
    lines.push(...sinteseDestaques);
  } else {
    if (resumo.completedCount > 0) {
      lines.push(
        `${plural(resumo.completedCount, "tarefa concluída", "tarefas concluídas")} nos últimos 7 dias.`,
      );
    }
    if (resumo.slippingTasks.length > 0) {
      lines.push(
        `${plural(resumo.slippingTasks.length, "tarefa adiada", "tarefas adiadas")} 3 ou mais vezes.`,
      );
    }
    if (resumo.agingPromises.length > 0) {
      lines.push(
        `${plural(resumo.agingPromises.length, "promessa aberta", "promessas abertas")} há mais de 7 dias.`,
      );
    }
    if (resumo.overloadedDays > 0) {
      lines.push(
        `${plural(resumo.overloadedDays, "dia pesado", "dias pesados")} na agenda esta semana.`,
      );
    }
  }
  if (lines.length === 0) return null;
  const actions: FalaAcao[] =
    preparedList.length > 0
      ? ["confirmarAcao", "perguntarLumen", "verDia", "depois", "menosDisso"]
      : ["verDia", "depois", "menosDisso"];
  const fala: Fala = {
    kind: "balancoSemanal",
    title: "Balanço da semana",
    lines,
    actions,
  };
  anexarAcoesPreparadas(fala, preparedList, "Balanço da semana");
  return fala;
}

/**
 * As recorrentes abertas de hoje e as atrasadas. "Adiar tudo" não mexe nelas (adiar uma mexeria na série),
 * então ficam em hoje: a fala de resultado conta quantas.
 */
export function recorrentesDeHoje(tasks: TodoItem[], now: Date): number {
  const { atrasadas, hoje } = tarefasDeHoje(tasks, dayKey(now));
  return [...atrasadas, ...hoje].filter((t) => !t.done && t.recurrence).length;
}

/** Depois de adiar: quantas foram, quantas recorrentes ficaram em hoje, com Desfazer enquanto a fala estiver aberta. */
export function adiadas(n: number, falhas: number, recorrentes = 0): Fala {
  const lines = [
    n === 1 ? "1 tarefa foi para amanhã." : `${n} tarefas foram para amanhã.`,
  ];
  if (falhas > 0)
    lines.push(
      falhas === 1
        ? "1 não deu para adiar; veja em Meu dia."
        : `${falhas} não deram para adiar; veja em Meu dia.`,
    );
  if (recorrentes > 0)
    lines.push(
      recorrentes === 1
        ? "1 recorrente ficou em hoje."
        : `${recorrentes} recorrentes ficaram em hoje.`,
    );
  return {
    kind: "adiadas",
    title: "Até amanhã!",
    lines,
    actions: n > 0 ? ["desfazer", "fechar"] : ["verDia", "fechar"],
  };
}

/** "Adiar tudo" sem conseguir ler as tarefas: diz isso, em vez de "0 tarefas foram para amanhã". */
export function semLeituraDeTarefas(): Fala {
  return {
    kind: "adiadas",
    title: "Não deu para adiar",
    lines: ["Não deu para ler as tarefas agora; nada foi adiado."],
    actions: ["verDia", "fechar"],
  };
}

// ── Cutucadas (fala 2) ──

/** A contagem de cutucadas do dia, como fica guardada. Outro dia recomeça do zero. */
export interface ContagemDoDia {
  day: string;
  n: number;
}

export function cutucadasHoje(c: ContagemDoDia | null, now: Date): number {
  return c && c.day === dayKey(now) ? c.n : 0;
}

export function contarCutucada(
  c: ContagemDoDia | null,
  now: Date,
): ContagemDoDia {
  return { day: dayKey(now), n: cutucadasHoje(c, now) + 1 };
}

/** Até quando cada tipo está calado (ms). Um prazo vencido é como não estar calado. */
export type Caladas = Record<string, number>;

export function calada(
  caladas: Caladas | null | undefined,
  key: string,
  nowMs: number,
): boolean {
  const ate = caladas?.[key];
  return typeof ate === "number" && ate > nowMs;
}

/** "Menos disso": cala o tipo ou a checagem por 7 dias e tira os prazos que já venceram. */
export function calar(
  caladas: Caladas | null | undefined,
  key: string,
  nowMs: number,
): Caladas {
  const out: Caladas = {};
  for (const [k, ate] of Object.entries(caladas ?? {}))
    if (typeof ate === "number" && ate > nowMs) out[k] = ate;
  out[key] = nowMs + CALAR_MS;
  return out;
}

/** A cutucada pode abrir a fala: ligadas, o tipo não está calado e o teto do dia não foi atingido. */
export function podeCutucar(
  ligadas: boolean,
  caladas: Caladas | null | undefined,
  kind: Cutucada,
  contagem: ContagemDoDia | null,
  now: Date,
): boolean {
  return (
    ligadas &&
    !calada(caladas, kind, now.getTime()) &&
    cutucadasHoje(contagem, now) < CUTUCADAS_POR_DIA
  );
}

/** Compromisso daqui a pouco (o mesmo aviso de 10 min da ilha, agora como fala). */
export function cutucadaCompromisso(
  event: IslandEvent,
  nowMs: number,
): Fala & { kind: "compromisso" } {
  const minutes = Math.max(1, Math.ceil((event.startMs - nowMs) / 60_000));
  const titulo = event.title.trim() || "Compromisso";
  const actions: FalaAcao[] = event.link
    ? ["entrar", "verAgenda", "menosDisso"]
    : ["verAgenda", "depois", "menosDisso"];
  return {
    kind: "compromisso",
    title: `Em ${minutes} min`,
    lines: [`${titulo}, às ${eventTime(event)}.`],
    actions,
    link: event.link,
  };
}

/** Conversa esperando resposta além do limite (J6.1). O aviso só traz a contagem, nunca o nome. */
export function cutucadaConversa(waiting: number): Fala & { kind: "conversa" } {
  const line =
    waiting === 1
      ? "Uma conversa espera a sua resposta faz um tempo."
      : `${waiting} conversas esperam a sua resposta faz um tempo.`;
  return {
    kind: "conversa",
    title: "Alguém espera você",
    lines: [line],
    actions: ["responder", "depois", "menosDisso"],
  };
}

// ── Ler em voz alta (fala 4) ──

/** Com a opção ligada e fora do silêncio configurado pelo dono, a fala pode ser lida em voz alta (exceto "Até amanhã!"). */
export function podeFalar(
  ligada: boolean,
  fala: Fala,
  emSilencio: boolean,
): boolean {
  return ligada && !emSilencio && fala.kind !== "adiadas";
}

/** O que é dito: o título e as linhas, sem os botões. */
export function textoParaFalar(fala: Fala): string {
  return [fala.title, ...fala.lines].join(" ");
}

// ── Checagem com instrução (fala 5, L-LB3) ──

/** Uma checagem roda do horário até esta janela depois; perdida, fica para o dia seguinte. */
export const JANELA_INSTRUCAO_MIN = 60;

/**
 * Uma checagem que não terminou (o cérebro falhou, não respondeu ou estava ocupado) tenta de novo, sempre
 * dentro da janela (L-MB3, estudo do OpenMausBot): 15 min depois, depois 30 min, no máximo 3 tentativas no dia.
 */
export interface TentativaInstrucao {
  dia: string;
  n: number;
  /** Antes disto não tenta de novo (ms). */
  depoisMs: number;
}
export const ESPERAS_INSTRUCAO_MIN = [15, 30];
/**
 * Os fins do Rust que encerram o dia da checagem. Estados transitórios ("cota_indisponivel", "sem_cota",
 * "pausada", "silencio", "sem_cerebro", "falhou", "ocupado" e sem resposta) tentam de novo dentro da
 * janela de 60 min (`JANELA_INSTRUCAO_MIN`); se a janela cair inteira no silêncio, expira naturalmente.
 */
const FINS_QUE_ENCERRAM: ReadonlySet<string> = new Set([
  "avisou",
  "pulou",
  "sem_novidade",
  "teto",
  "desligada",
  "sem_registro",
]);

/** Depois de uma tentativa: `null` encerra o dia (marcar como rodada); senão, a próxima tentativa. */
export function depoisDaTentativa(
  fim: string | null | undefined,
  anterior: TentativaInstrucao | undefined,
  now: Date,
): TentativaInstrucao | null {
  if (fim && FINS_QUE_ENCERRAM.has(fim)) return null;
  const hoje = dayKey(now);
  const feitas = anterior?.dia === hoje ? anterior.n : 0;
  const espera = ESPERAS_INSTRUCAO_MIN[feitas];
  if (espera === undefined) return null;
  return {
    dia: hoje,
    n: feitas + 1,
    depoisMs: now.getTime() + espera * 60_000,
  };
}

/** As checagens que devem rodar agora: ligadas, não caladas, no dia certo, dentro da janela, ainda não rodadas hoje e fora da espera de uma tentativa. */
export function instrucoesDevidas(
  lista: InstrucaoDoDono[] | null | undefined,
  now: Date,
  ultimas: Record<string, string>,
  tentativas: Record<string, TentativaInstrucao> = {},
  caladas?: Caladas | null,
): InstrucaoDoDono[] {
  const hoje = dayKey(now);
  const dow = now.getDay();
  const agoraMin = now.getHours() * 60 + now.getMinutes();
  const nowMs = now.getTime();
  return (lista ?? []).filter((i) => {
    if (!i.ligada || !i.texto.trim() || ultimas[i.id] === hoje) return false;
    if (calada(caladas, chaveCaladaInstrucao(i.id), nowMs)) return false;
    const t = tentativas[i.id];
    if (t && t.dia === hoje && nowMs < t.depoisMs) return false;
    if (i.diasUteis && (dow === 0 || dow === 6)) return false;
    const inicio = i.hora * 60 + i.minuto;
    return agoraMin >= inicio && agoraMin < inicio + JANELA_INSTRUCAO_MIN;
  });
}

const DIAS = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
];
const dois = (n: number) => String(n).padStart(2, "0");

/** "quinta, 10/12/2026, 08:30": a hora que vai ao modelo. */
export function agoraEmPalavras(now: Date): string {
  return `${DIAS[now.getDay()]}, ${dois(now.getDate())}/${dois(now.getMonth() + 1)}/${now.getFullYear()}, ${dois(now.getHours())}:${dois(now.getMinutes())}`;
}

/** O que vai ao modelo além da instrução: retrato cruzado estruturado de todas as fontes locais. */
export interface RetratoEntrada {
  now: Date;
  events: IslandEvent[] | null;
  tasks: TodoItem[] | null;
  waiting: KanbanCard[] | null;
  waitingOther?: KanbanCard[] | null;
  promises?: readonly (KanbanCard | OpenPromiseSummary)[] | null;
  mailCards?: KanbanCard[] | null;
  mails: { senderName: string; subject: string }[] | null;
  notes?: NoteSummary[] | null;
  semLeitura?: { nome: string; pagina: PageId }[];
  /** Conflitos de agenda explícitos (quando já calculados pelo chamador). */
  calendarConflicts?: ConflitoAgenda[] | null;
  /** Tarefas abertas adiadas repetidamente (>= 3x); se omitido, derivadas de `tasks` quando houver. */
  slippingTasks?: TodoItem[] | null;
  /** Itens ranqueados de memória pessoal relevantes para o contexto (omitidos no modo privado). */
  memoriaNotas?: string[] | null;
  /** Sinais agregados do balanço semanal para o modo `weekly`. */
  balancoSemanal?: {
    completedCount: number;
    slippingCount: number;
    agingPromisesCount: number;
    overloadedDays: number;
  } | null;
}

const MAX_AGUARDANDO_OUTRO = 10;
const MAX_PROMESSAS = 10;
const MAX_EMAIL_CARDS = 10;
const MAX_NOTAS_PENDENTES = 5;
const MAX_TAREFAS_NOTAS = 8;
const MAX_TAREFAS_ADIADAS = 6;
const MAX_MEMORIA_RETRATO = 5;

const curto = (s: string, max: number) =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

function horarioRetrato(ev: IslandEvent): string {
  if (ev.allDay) return "Dia inteiro";
  if (ev.endMs > ev.startMs) {
    const fim = new Date(ev.endMs);
    return `${eventTime(ev)}-${dois(fim.getHours())}:${dois(fim.getMinutes())}`;
  }
  return eventTime(ev);
}

/** O retrato do dia em texto. Fonte sem leitura diz isso, para o modelo não concluir que não há nada. */
export function retratoDoDia(e: RetratoEntrada): string {
  const out: string[] = [];
  const hojeEventos = e.events ? eventsOnDay(e.events, e.now) : null;
  if (hojeEventos) {
    out.push(
      `Agenda de hoje: ${hojeEventos.length === 0 ? "nada" : hojeEventos.map((ev) => `${horarioRetrato(ev)} ${curto(ev.title.trim(), 80)}`).join("; ")}`,
    );
  } else out.push("Agenda: sem leitura");
  let tarefasAtivas: number | null = null;
  if (e.tasks) {
    const { atrasadas, hoje } = tarefasDeHoje(e.tasks, dayKey(e.now));
    const atrasadasAbertas = atrasadas.filter((t) => !t.done);
    const hojeAbertas = hoje.filter((t) => !t.done);
    tarefasAtivas = atrasadasAbertas.length + hojeAbertas.length;
    const lista = (ts: TodoItem[]) =>
      ts.length === 0
        ? "nenhuma"
        : ts
            .slice(0, 10)
            .map((t) => curto(t.text.trim(), 80))
            .join("; ");
    out.push(
      `Tarefas atrasadas: ${lista(atrasadasAbertas)}`,
      `Tarefas de hoje: ${lista(hojeAbertas)}`,
    );
    const derrapando = (
      e.slippingTasks ??
      e.tasks.filter(
        (t) =>
          !t.done &&
          !t.deleted_at &&
          !t.recurrence &&
          (t.rollover_count ?? 0) >= 3,
      )
    )
      .slice(0, MAX_TAREFAS_ADIADAS)
      .map(
        (t) => `${curto(t.text.trim(), 70)} (adiada ${t.rollover_count ?? 3}x)`,
      );
    if (derrapando.length > 0) {
      out.push(`Tarefas adiadas: ${derrapando.join("; ")}`);
    }
  } else out.push("Tarefas: sem leitura");
  if (e.calendarConflicts && e.calendarConflicts.length > 0) {
    const conflitosFmt = e.calendarConflicts
      .slice(0, 5)
      .map((c) => {
        const ini = new Date(c.inicioMs);
        const fim = new Date(c.fimMs);
        const primeiro = c.primeiro.title.trim() || "compromisso";
        const segundo = c.segundo.title.trim() || "compromisso";
        return `${dois(ini.getHours())}:${dois(ini.getMinutes())}-${dois(fim.getHours())}:${dois(fim.getMinutes())} ${curto(primeiro, 40)} x ${curto(segundo, 40)}`;
      })
      .join("; ");
    out.push(`Conflitos de agenda: ${conflitosFmt}`);
  }
  const semLeitura = e.semLeitura ?? [];
  const agendaIndisponivel =
    hojeEventos == null || semLeitura.some((f) => f.pagina === "agenda");
  const tarefasIndisponiveis =
    tarefasAtivas == null || semLeitura.some((f) => f.pagina === "tasks");
  if (
    !agendaIndisponivel &&
    !tarefasIndisponiveis &&
    hojeEventos &&
    tarefasAtivas != null
  ) {
    const analise = analisarAgendaDia(hojeEventos, tarefasAtivas);
    if (analise.avisos.length > 0) {
      out.push(`Alertas de agenda: ${analise.avisos.join(" ")}`);
    }
  }
  if (e.waiting) {
    out.push(
      `Conversas esperando resposta: ${
        e.waiting.length === 0
          ? "nenhuma"
          : e.waiting
              .slice(0, 10)
              .map(
                (c) =>
                  `${curto(c.title.trim(), 40)}${c.summary ? ` (${curto(c.summary.trim(), 120)})` : ""}`,
              )
              .join("; ")
      }`,
    );
  } else out.push("Conversas: sem leitura");
  if (e.waitingOther !== undefined) {
    if (e.waitingOther === null) {
      out.push("Conversas aguardando retorno: sem leitura");
    } else {
      out.push(
        `Conversas aguardando retorno: ${
          e.waitingOther.length === 0
            ? "nenhuma"
            : e.waitingOther
                .slice(0, MAX_AGUARDANDO_OUTRO)
                .map((c) => {
                  const titulo = curto(c.title.trim(), 40);
                  const resumo = c.summary?.trim();
                  return resumo ? `${titulo} (${curto(resumo, 120)})` : titulo;
                })
                .join("; ")
        }`,
      );
    }
  }
  if (e.promises !== undefined) {
    if (e.promises === null) {
      out.push("Promessas: sem leitura");
    } else {
      out.push(
        `Promessas em aberto: ${
          e.promises.length === 0
            ? "nenhuma"
            : e.promises
                .slice(0, MAX_PROMESSAS)
                .map((c) => {
                  const titulo = curto(
                    ("label" in c ? c.label : c.title).trim(),
                    40,
                  );
                  const resumo =
                    "summary" in c
                      ? c.summary?.trim()
                      : c.date
                        ? `até ${c.date}`
                        : undefined;
                  return resumo ? `${titulo} (${curto(resumo, 120)})` : titulo;
                })
                .join("; ")
        }`,
      );
    }
  }
  if (e.mailCards !== undefined) {
    if (e.mailCards === null) {
      out.push("E-mails no quadro: sem leitura");
    } else {
      out.push(
        `E-mails no quadro: ${
          e.mailCards.length === 0
            ? "nenhum"
            : e.mailCards
                .slice(0, MAX_EMAIL_CARDS)
                .map((c) => {
                  const sender = curto((c.mail?.sender ?? c.title).trim(), 40);
                  const subject = curto((c.mail?.subject ?? "").trim(), 100);
                  const resumo = c.summary?.trim();
                  const base = subject ? `${sender}: ${subject}` : sender;
                  return resumo ? `${base} (${curto(resumo, 80)})` : base;
                })
                .join("; ")
        }`,
      );
    }
  }
  if (e.mails) {
    out.push(
      `E-mails não lidos: ${
        e.mails.length === 0
          ? "nenhum"
          : e.mails
              .slice(0, 15)
              .map(
                (m) =>
                  `${curto(m.senderName.trim(), 40)}: ${curto(m.subject.trim(), 100)}`,
              )
              .join("; ")
      }`,
    );
  } else out.push("E-mails: sem leitura");
  if (e.notes !== undefined) {
    if (e.notes === null) {
      out.push("Notas: sem leitura");
    } else {
      const elegiveis = e.notes.filter(
        (n) => n.status === "ready" && n.review !== "archived",
      );
      const pendentes = elegiveis.filter((n) => n.review === "pending");
      out.push(
        `Notas para revisar: ${
          pendentes.length === 0
            ? "nenhuma"
            : pendentes
                .slice(0, MAX_NOTAS_PENDENTES)
                .map((n) => {
                  const titulo = curto(n.title.trim() || "Nota sem título", 60);
                  const resumo = n.summary?.trim();
                  return resumo ? `${titulo} (${curto(resumo, 80)})` : titulo;
                })
                .join("; ")
        }`,
      );
      const pendencias: string[] = [];
      for (const n of elegiveis) {
        if (pendencias.length >= MAX_TAREFAS_NOTAS) break;
        const titulo = n.title.trim();
        for (const todo of n.todos ?? []) {
          if (pendencias.length >= MAX_TAREFAS_NOTAS) break;
          if (todo.done || todo.taskId) continue;
          const texto = todo.text.trim();
          if (!texto) continue;
          pendencias.push(
            titulo
              ? `${curto(texto, 60)} (${curto(titulo, 30)})`
              : curto(texto, 80),
          );
        }
      }
      out.push(
        `Pendências em notas: ${pendencias.length === 0 ? "nenhuma" : pendencias.join("; ")}`,
      );
    }
  }
  if (e.memoriaNotas && e.memoriaNotas.length > 0) {
    const memLimpas = e.memoriaNotas
      .map((m) => m.trim().replace(/\s+/g, " "))
      .filter(Boolean)
      .slice(0, MAX_MEMORIA_RETRATO)
      .map((m) => curto(m, 120));
    if (memLimpas.length > 0) {
      out.push(`Memória pessoal: ${memLimpas.join("; ")}`);
    }
  }
  if (e.balancoSemanal) {
    const b = e.balancoSemanal;
    out.push(
      `Balanço da semana: ${b.completedCount} concluídas, ${b.slippingCount} tarefas adiadas 3+ vezes, ${b.agingPromisesCount} promessas antigas, ${b.overloadedDays} dias pesados`,
    );
  }
  return out.join("\n");
}

/** A fala de uma checagem que achou algo: o texto do modelo, já limpo pelo Rust, e a ação preparada opcional. */
export function falaDaInstrucao(
  texto: string,
  instrucaoId?: string,
  proposta?: {
    acao?: AcaoFalaProposta | null;
    actionId?: string | null;
    decisionToken?: string | null;
  },
): Fala {
  const hasPrepared = Boolean(
    proposta?.acao && proposta.actionId && proposta.decisionToken,
  );
  const fala: Fala = {
    kind: "instrucao",
    title: "O Lumen deu uma olhada",
    lines: [texto],
    actions: hasPrepared
      ? ["confirmarAcao", "depois", "menosDisso"]
      : ["abrirChat", "depois", "menosDisso"],
  };
  if (instrucaoId) fala.instrucaoId = instrucaoId;
  if (
    hasPrepared &&
    proposta?.acao &&
    proposta.actionId &&
    proposta.decisionToken
  ) {
    fala.acaoProposta = proposta.acao;
    fala.actionId = proposta.actionId;
    fala.decisionToken = proposta.decisionToken;
    fala.confirmLabel = rotuloAcaoProposta(proposta.acao);
  }
  return fala;
}

/** Aviso único quando a pausa automática dispara após 5 dias sem nenhum clique (A3). */
export function falaAutoPausa(): Fala {
  return {
    kind: "autoPausa",
    title: "Parei de avisar",
    lines: [
      "Parei de avisar porque nada foi aberto nos últimos dias. Religar?",
    ],
    actions: ["religar", "fechar"],
  };
}
