// Conteúdo dinâmico do Centro Contextual no Notch Compacto (Modo 2A + Centro Contextual).
// Mantido livre de DOM para facilitar testes determinísticos de prioridade e largura.

import type { TodoItem } from "./tasks";
import { pad2 } from "./format";
import type { PlanProvider } from "./plan-alerts";

export type CompactCenterAction =
  | { kind: "approval" }
  | { kind: "focus"; pillId: string }
  | { kind: "plan"; provider: PlanProvider }
  | { kind: "task"; taskId: string }
  | { kind: "music" }
  | { kind: "view"; view: "overview" | "taskCapture" | "agenda" };

export interface CompactNotice {
  text: string;
  color: string;
  expiresAt: number;
  urgent?: boolean;
  action?: CompactCenterAction | null;
}

export interface CompactInputs {
  now: Date;
  pendingApproval: {
    pillName?: string;
    agent?: string;
    questions?: unknown;
  } | null;
  notice: CompactNotice | null;
  whatsapp: {
    unread: number;
    conversations: { name: string; unread: number }[];
  } | null;
  mailUnread: number;
  todos: TodoItem[];
  music: { title: string; artist: string } | null;
  /** O próximo compromisso das agendas conectadas (core/ilha-info.ts), já em texto. */
  event?: { text: string; soon: boolean } | null;
  /** O clima da cidade escolhida em Ajustes → Clima, já em texto. */
  weather?: string | null;
}

export interface CompactCenterItem {
  kind:
    | "approval"
    | "notice"
    | "whatsapp"
    | "mail"
    | "task"
    | "music"
    | "event"
    | "weather";
  text: string;
  dot: string | null;
  note: boolean;
  urgent: boolean;
  action: CompactCenterAction | null;
}

const UPCOMING_WINDOW_MS = 2 * 3_600_000;

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseTodoDueMs(item: TodoItem): number | null {
  if (!item.due_date || !item.due_time) return null;
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(item.due_date);
  const tm = /^(\d{2}):(\d{2})/.exec(item.due_time);
  if (!dm || !tm) return null;
  const dt = new Date(
    Number(dm[1]),
    Number(dm[2]) - 1,
    Number(dm[3]),
    Number(tm[1]),
    Number(tm[2]),
    0,
    0,
  );
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function nextRelevantTodo(
  todos: TodoItem[],
  now: Date,
): { item: TodoItem; overdue: boolean } | null {
  const nowMs = now.getTime();
  const todayKey = localDateKey(now);
  let best: { item: TodoItem; dueMs: number; overdue: boolean } | null = null;

  for (const item of todos) {
    if (item.done || item.deleted_at) continue;
    if (item.snoozed_until) {
      const snoozeMs = Date.parse(item.snoozed_until);
      if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) continue;
    }
    const dueMs = parseTodoDueMs(item);
    if (dueMs == null) continue;
    const diff = dueMs - nowMs;
    const isTodayOverdue = item.due_date === todayKey && diff <= 0;
    const isSoon = diff > 0 && diff <= UPCOMING_WINDOW_MS;
    if (!isTodayOverdue && !isSoon) continue;
    if (!best || dueMs < best.dueMs) {
      best = { item, dueMs, overdue: isTodayOverdue };
    }
  }

  return best ? { item: best.item, overdue: best.overdue } : null;
}

/** Conta tarefas pendentes (não concluídas, não excluídas, não adiadas) já atrasadas. */
export function countOverdueTodos(todos: TodoItem[], now: Date): number {
  const nowMs = now.getTime();
  const todayKey = localDateKey(now);
  let count = 0;
  for (const item of todos) {
    if (item.done || item.deleted_at) continue;
    if (item.snoozed_until) {
      const snoozeMs = Date.parse(item.snoozed_until);
      if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) continue;
    }
    if (!item.due_date) continue;
    if (item.due_date < todayKey) {
      count += 1;
      continue;
    }
    if (item.due_date === todayKey) {
      const dueMs = parseTodoDueMs(item);
      if (dueMs != null && dueMs <= nowMs) count += 1;
    }
  }
  return count;
}

/**
 * Contagem efetiva de e-mails não lidos exibida como aviso no notch.
 * Ao limpar notificações em `dismissedAt`, os avisos já acumulados somem
 * sem alterar as mensagens no servidor; novos e-mails acima da marca voltam a aparecer.
 */
export function effectiveMailUnread(
  rawUnread: number,
  dismissedAt: number | null,
): number {
  const safeRaw =
    Number.isFinite(rawUnread) && rawUnread > 0 ? Math.floor(rawUnread) : 0;
  if (safeRaw === 0) return 0;
  if (dismissedAt == null || !Number.isFinite(dismissedAt) || dismissedAt < 0)
    return safeRaw;
  return safeRaw <= dismissedAt ? 0 : safeRaw - dismissedAt;
}

/** Rótulo contextual para o tooltip da seta ↗ do card esquerdo. */
export function focusTargetLabel(
  taskId: string | null | undefined,
  taskName?: string | null,
  mailBackend?: string | null,
): string {
  switch (taskId) {
    case "integration_mail":
      return mailBackend === "outlook"
        ? "Abrir Outlook"
        : mailBackend === "nativo"
          ? "Abrir e-mail no navegador"
          : "Abrir MailCraft";
    case "agent_codex":
      return "Abrir Codex";
    case "agent_antigravity":
      return "Abrir Antigravity";
    case "integration_claude":
      return "Abrir Claude Code";
    case "agent_claude-desktop":
      return "Abrir Claude Desktop";
    case "integration_whatsapp":
      return "Abrir WhatsApp";
    default:
      return taskName?.trim() ? `Abrir ${taskName.trim()}` : "Abrir";
  }
}

/**
 * Resolve o item exibido no centro do Notch Compacto.
 * Retorna `null` quando não há evento/mensagem/tarefa ativa para que o notch
 * assuma o formato compacto enxuto (Opção 2A).
 */
export function compactCenter(input: CompactInputs): CompactCenterItem | null {
  if (input.pendingApproval) {
    const who = (
      input.pendingApproval.pillName ||
      input.pendingApproval.agent ||
      ""
    ).trim();
    const kindLabel = input.pendingApproval.questions
      ? "Pergunta"
      : "Aprovação";
    return {
      kind: "approval",
      text: who ? `${kindLabel} · ${who}` : `${kindLabel} pendente`,
      dot: "#F5A524",
      note: false,
      urgent: true,
      action: { kind: "approval" },
    };
  }

  const nowMs = input.now.getTime();
  if (
    input.notice &&
    input.notice.expiresAt > nowMs &&
    input.notice.text.trim()
  ) {
    return {
      kind: "notice",
      text: input.notice.text.trim(),
      dot: input.notice.color,
      note: false,
      urgent: Boolean(input.notice.urgent),
      action: input.notice.action ?? null,
    };
  }

  const nextTask = nextRelevantTodo(input.todos, input.now);
  if (nextTask?.overdue) {
    const { item } = nextTask;
    return {
      kind: "task",
      text: `Atrasada · ${item.text}`,
      dot: "#F5A524",
      note: false,
      urgent: true,
      action: { kind: "task", taskId: item.id },
    };
  }

  if (input.whatsapp && input.whatsapp.unread > 0) {
    const unreadConvs = input.whatsapp.conversations.filter(
      (c) => c.unread > 0,
    );
    let text: string;
    if (unreadConvs.length === 1) {
      const c = unreadConvs[0];
      text = `WhatsApp · ${c.name}${c.unread > 1 ? ` (${c.unread})` : ""}`;
    } else {
      text = `WhatsApp · ${input.whatsapp.unread} ${input.whatsapp.unread === 1 ? "nova" : "novas"}`;
    }
    return {
      kind: "whatsapp",
      text,
      dot: "#22C55E",
      note: false,
      urgent: false,
      action: { kind: "focus", pillId: "integration_whatsapp" },
    };
  }

  if (input.mailUnread > 0) {
    return {
      kind: "mail",
      text: `E-mail · ${input.mailUnread} ${input.mailUnread === 1 ? "não lido" : "não lidos"}`,
      dot: "#38BDF8",
      note: false,
      urgent: false,
      action: { kind: "focus", pillId: "integration_mail" },
    };
  }

  if (input.event && input.event.text.trim()) {
    return {
      kind: "event",
      text: input.event.text.trim(),
      dot: input.event.soon ? "#F5A524" : "#A78BFA",
      note: false,
      urgent: false,
      action: { kind: "view", view: "agenda" },
    };
  }

  if (nextTask) {
    const { item } = nextTask;
    return {
      kind: "task",
      text: `${item.due_time} · ${item.text}`,
      dot: "#22D3EE",
      note: false,
      urgent: false,
      action: { kind: "task", taskId: item.id },
    };
  }

  if (input.music && input.music.title) {
    return {
      kind: "music",
      text: input.music.artist
        ? `${input.music.title} · ${input.music.artist}`
        : input.music.title,
      dot: null,
      note: true,
      urgent: false,
      action: { kind: "music" },
    };
  }

  if (input.weather && input.weather.trim()) {
    return {
      kind: "weather",
      text: input.weather.trim(),
      dot: null,
      note: false,
      urgent: false,
      action: { kind: "view", view: "agenda" },
    };
  }

  return null;
}
