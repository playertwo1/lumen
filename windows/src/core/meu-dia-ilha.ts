// O "Meu dia" da ilha (a aba inicial): o que pede atenção hoje, sem agentes. Três blocos: mensagens não
// lidas (WhatsApp e e-mail), a agenda de hoje e as tarefas de hoje e atrasadas. Os agentes ficam nas
// abas deles (painel, Agentes). A parte pura fica aqui, sem DOM, para testar no Node; quem desenha é
// src/views/meu-dia.ts.

import { eventsOnDay, nextEvent, type IslandEvent } from "./ilha-info";
import { groupTasks, type TodoItem } from "./tasks";
import { pillDefinition } from "./pills";

/** A agenda: ainda lendo, sem nenhuma conectada, ou com agenda. */
export type MeuDiaAgenda = "lendo" | "desligada" | "ligada";

/** As tarefas: ainda lendo, prontas, ou com erro ao ler. */
export type MeuDiaTarefas = "lendo" | "pronto" | "erro";

/** A última mensagem não lida de um canal: quem mandou e o trecho. */
export interface MeuDiaMensagem {
  quem: string;
  texto: string;
}

export interface MeuDiaInput {
  /** Relógio da ilha (ms). */
  now: number;
  /** Hoje em AAAA-MM-DD, no fuso local. */
  todayIso: string;
  whatsapp: { unread: number; latest: MeuDiaMensagem | null };
  /** Já com o desconto de "marcar como lidos" da ilha (effectiveMailUnread). */
  email: { unread: number; latest: MeuDiaMensagem | null };
  agenda: { state: MeuDiaAgenda; events: readonly IslandEvent[] };
  tasks: {
    state: MeuDiaTarefas;
    items: readonly TodoItem[];
    erro?: string | null;
  };
}

export interface MeuDiaModel {
  mensagens: {
    total: number;
    whatsapp: number;
    email: number;
    /** O trecho de destaque: a última não lida do WhatsApp, senão a do e-mail. */
    detalhe: MeuDiaMensagem | null;
  };
  agenda: {
    state: MeuDiaAgenda;
    /** Quantos compromissos hoje. */
    total: number;
    /** O próximo compromisso a partir de agora, se houver. */
    proximo: IslandEvent | null;
  };
  tarefas: {
    state: MeuDiaTarefas;
    atrasadas: number;
    hoje: number;
    /** O texto da primeira tarefa: a atrasada antes da de hoje. */
    detalhe: string | null;
    erro: string | null;
  };
}

/**
 * Se a aba (pílula) é de um agente: sessão de Claude, Codex, Gemini… O "Meu dia" da ilha não mostra
 * agentes. Pílulas declaradas usam a categoria; uma pílula de sessão sem declaração usa a origem.
 */
export function ehAgente(task: {
  id: string;
  source: string;
  isIntegration: boolean;
}): boolean {
  const def = pillDefinition(task.id);
  if (def) return def.category === "agent";
  return (
    task.id.startsWith("agent_") ||
    (task.source === "agent" && !task.isIntegration)
  );
}

export function meuDiaIlha(i: MeuDiaInput): MeuDiaModel {
  const wa = Math.max(0, Math.floor(i.whatsapp.unread));
  const mail = Math.max(0, Math.floor(i.email.unread));
  // O trecho de destaque: o WhatsApp primeiro, senão o e-mail (cada um com a última não lida).
  const detalhe =
    (wa > 0 ? i.whatsapp.latest : null) ?? (mail > 0 ? i.email.latest : null);

  const lista = eventsOnDay([...i.agenda.events], new Date(i.now));

  let atrasadas = 0;
  let hoje = 0;
  let detalheTarefa: string | null = null;
  if (i.tasks.state === "pronto") {
    const grupos = groupTasks([...i.tasks.items], i.todayIso);
    atrasadas = grupos.overdue.length;
    hoje = grupos.today.length;
    detalheTarefa = grupos.overdue[0]?.text ?? grupos.today[0]?.text ?? null;
  }
  const erroTarefa =
    i.tasks.state === "erro" ? i.tasks.erro?.trim() || null : null;

  return {
    mensagens: {
      total: wa + mail,
      whatsapp: wa,
      email: mail,
      detalhe,
    },
    agenda: {
      state: i.agenda.state,
      total: lista.length,
      proximo: nextEvent(lista, i.now),
    },
    tarefas: {
      state: i.tasks.state,
      atrasadas,
      hoje,
      detalhe: detalheTarefa,
      erro: erroTarefa,
    },
  };
}
