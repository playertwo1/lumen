// Conteúdo dinâmico do Centro Contextual no Notch Compacto (Modo 2A + Centro Contextual).
// Mantido livre de DOM para facilitar testes determinísticos de prioridade e largura.

import type { TodoItem } from "./tasks";
import { pad2 } from "./format";
import type { PainelArea } from "./painel";
import type { PlanProvider } from "./plan-alerts";
import type { MochiRunStatePayload } from "./state";

export type CompactCenterAction =
  | { kind: "approval" }
  | { kind: "focus"; pillId: string }
  | { kind: "plan"; provider: PlanProvider }
  | { kind: "task"; taskId: string }
  | { kind: "painel"; area: PainelArea }
  | { kind: "music" }
  | { kind: "hubPage"; page: string }
  | { kind: "view"; view: "overview" | "taskCapture" | "agenda" | "prompt" };

export interface CompactNotice {
  text: string;
  color: string;
  expiresAt: number;
  urgent?: boolean;
  action?: CompactCenterAction | null;
}

export interface CompactGitHubInput {
  failingCount: number;
  reviewCount: number;
  firstFailingLabel?: string | null;
  firstReviewLabel?: string | null;
}

export interface CompactWorkingAgentInput {
  id: string;
  name: string;
}

export interface CompactInputs {
  now: Date;
  pendingApproval: {
    pillName?: string;
    agent?: string;
    questions?: unknown;
  } | null;
  /** Quantidade de aprovações aguardando na fila além de `pendingApproval`. */
  approvalQueueCount?: number;
  notice: CompactNotice | null;
  /** Estado atual do turno do próprio Lumen (mochi-run-state). */
  mochiRunState?: MochiRunStatePayload | null;
  whatsapp: {
    unread: number;
    conversations: { name: string; unread: number }[];
  } | null;
  mailUnread: number;
  github?: CompactGitHubInput | null;
  workingAgents?: CompactWorkingAgentInput[];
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
    | "lumen"
    | "whatsapp"
    | "mail"
    | "github"
    | "agent"
    | "task"
    | "music"
    | "event"
    | "weather";
  text: string;
  dot: string | null;
  note: boolean;
  urgent: boolean;
  action: CompactCenterAction | null;
  /** Quantidade de pendências adicionais ativas além do item principal exibido. */
  extraCount: number;
}

const UPCOMING_WINDOW_MS = 2 * 3_600_000;

const MOCHI_TOOL_STATUS_LABELS: Record<string, string> = {
  mail: "lendo e-mails",
  email: "lendo e-mails",
  emails: "lendo e-mails",
  ler_emails: "lendo e-mails",
  mail_list: "lendo e-mails",
  mail_read: "lendo e-mails",
  ping: "verificando conexão",
  apps: "abrindo aplicativo",
  audio: "ajustando áudio",
  brilho: "ajustando brilho",
  midia: "controlando mídia",
  janelas: "organizando janelas",
  bloquear: "bloqueando tela",
  suspender: "suspendendo PC",
  reiniciar: "reiniciando PC",
  desligar: "desligando PC",
  ler_tela: "lendo a tela",
  agir_na_tela: "agindo na tela",
  ler_pagina: "lendo página",
  agir_na_pagina: "agindo na página",
  enviar_formulario: "enviando formulário",
  baixar_arquivo: "baixando arquivo",
  ler_mais: "lendo detalhes",
  tarefas_buscar: "buscando tarefas",
  tarefas_propor: "propondo tarefa",
  tarefas_concluir: "concluindo tarefa",
  whatsapp_preparar_rascunho: "preparando rascunho",
  whatsapp_aprovar_resposta: "enviando mensagem",
  orbit_criar_pendencia: "criando pendência",
  orbit_concluir_pendencia: "concluindo pendência",
  orbit_remarcar_pendencia: "remarcando pendência",
  delegar_codigo: "delegando código",
  propor_rotina: "propondo rotina",
  perguntar_ao_dono: "aguardando resposta",
};

/**
 * Formata o estado ativo do turno do próprio Lumen em rótulo curto pt-BR
 * para o centro da Ilha compacta. Retorna `null` quando o turno não está ativo.
 */
export function formatMochiRunStatus(
  run: MochiRunStatePayload | null | undefined,
): string | null {
  if (!run) return null;
  switch (run.state) {
    case "thinking":
      return "Lumen · pensando…";
    case "awaiting_click":
      return "Lumen · esperando seu clique";
    case "executing": {
      const tool = run.tool?.trim() ?? "";
      if (!tool) return "Lumen · executando…";
      const mapped = MOCHI_TOOL_STATUS_LABELS[tool];
      return mapped ? `Lumen · ${mapped}` : `Lumen · executando (${tool})`;
    }
    case "done":
    case "failed":
      return null;
  }
}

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

export type JumpTarget =
  | {
      kind: "focusTarget";
      pillId: string;
      sessionId: string | null;
      cwd: string | null;
    }
  | { kind: "n8n" }
  | { kind: "whatsapp" }
  | { kind: "gitlab" }
  | { kind: "gitea" }
  | { kind: "spotify" }
  | { kind: "vscode"; path: string }
  | { kind: "url"; url: string };

export interface JumpTargetTask {
  id: string;
  sessionId?: string | null;
  sessionCwd?: string | null;
}

export interface JumpTargetOptions {
  giteaConfigured?: boolean;
}

const JUMP_FOCUS_TARGETS = new Set([
  "integration_mail",
  "agent_claude-desktop",
  "integration_claude",
  "agent_codex",
  "agent_antigravity",
]);

const JUMP_URL_TARGETS: Record<string, string> = {
  integration_resend: "https://resend.com/emails",
  integration_vercel: "https://vercel.com/dashboard",
  integration_github: "https://github.com/pulls",
  integration_stripe: "https://dashboard.stripe.com/payments",
  integration_notion: "https://notion.so",
  integration_calcom: "https://app.cal.com/bookings",
};

const JUMP_SPOTIFY_IDS = new Set([
  "integration_spotify",
  "integration_youtubemusic",
]);

/**
 * Resolve o destino do botão ↗ (Abrir) para a pílula em foco.
 * Retorna `null` quando não há ação válida para a pílula no estado atual.
 */
export function resolveJumpTarget(
  task: JumpTargetTask | null | undefined,
  lastWorkspaceSessionCwd?: string | null,
  options?: JumpTargetOptions,
): JumpTarget | null {
  if (!task) return null;
  if (JUMP_FOCUS_TARGETS.has(task.id) || task.sessionId) {
    return {
      kind: "focusTarget",
      pillId: task.id,
      sessionId: task.sessionId ?? null,
      cwd: task.sessionCwd ?? lastWorkspaceSessionCwd ?? null,
    };
  }
  if (task.id === "integration_n8n") return { kind: "n8n" };
  if (task.id === "integration_whatsapp") return { kind: "whatsapp" };
  if (task.id === "integration_gitlab") return { kind: "gitlab" };
  if (task.id === "integration_gitea") {
    return options?.giteaConfigured ? { kind: "gitea" } : null;
  }
  if (JUMP_SPOTIFY_IDS.has(task.id)) return { kind: "spotify" };
  if (task.id === "integration_git") {
    const path =
      typeof lastWorkspaceSessionCwd === "string" &&
      lastWorkspaceSessionCwd.trim().length > 0
        ? lastWorkspaceSessionCwd
        : null;
    return path ? { kind: "vscode", path } : null;
  }
  const url = JUMP_URL_TARGETS[task.id];
  if (url) return { kind: "url", url };
  return null;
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
  const approvalsCount =
    (input.pendingApproval ? 1 : 0) +
    Math.max(0, Math.floor(input.approvalQueueCount ?? 0));
  const overdueCount = countOverdueTodos(input.todos, input.now);
  const waUnread =
    input.whatsapp && input.whatsapp.unread > 0
      ? Math.floor(input.whatsapp.unread)
      : 0;
  const mailUnread =
    Number.isFinite(input.mailUnread) && input.mailUnread > 0
      ? Math.floor(input.mailUnread)
      : 0;
  const ghFailing =
    input.github && input.github.failingCount > 0
      ? Math.floor(input.github.failingCount)
      : 0;
  const ghReviews =
    input.github && input.github.reviewCount > 0
      ? Math.floor(input.github.reviewCount)
      : 0;
  const ghTotal = ghFailing + ghReviews;
  const workingAgents = (input.workingAgents ?? []).filter((a) =>
    Boolean(a?.name?.trim()),
  );
  const agentsCount = workingAgents.length;
  const totalPending =
    approvalsCount +
    overdueCount +
    waUnread +
    mailUnread +
    ghTotal +
    agentsCount;

  const extraAfter = (covered: number): number =>
    Math.max(0, totalPending - covered);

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
      extraCount: extraAfter(1),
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
      extraCount: totalPending,
    };
  }

  const lumenStatus = formatMochiRunStatus(input.mochiRunState);
  if (lumenStatus) {
    const awaitingClick = input.mochiRunState?.state === "awaiting_click";
    return {
      kind: "lumen",
      text: lumenStatus,
      dot: "#E99A3D",
      note: false,
      urgent: awaitingClick,
      action: awaitingClick
        ? { kind: "approval" }
        : { kind: "view", view: "prompt" },
      extraCount: totalPending,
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
      extraCount: extraAfter(1),
    };
  }

  if (waUnread > 0 && input.whatsapp) {
    const unreadConvs = input.whatsapp.conversations.filter(
      (c) => c.unread > 0,
    );
    let text: string;
    if (unreadConvs.length === 1) {
      const c = unreadConvs[0];
      text = `WhatsApp · ${c.name}${c.unread > 1 ? ` (${c.unread})` : ""}`;
    } else {
      text = `WhatsApp · ${waUnread} ${waUnread === 1 ? "nova" : "novas"}`;
    }
    return {
      kind: "whatsapp",
      text,
      dot: "#22C55E",
      note: false,
      urgent: false,
      action: { kind: "painel", area: "whatsapp" },
      extraCount: extraAfter(waUnread),
    };
  }

  if (mailUnread > 0) {
    return {
      kind: "mail",
      text: `E-mail · ${mailUnread} ${mailUnread === 1 ? "não lido" : "não lidos"}`,
      dot: "#E99A3D",
      note: false,
      urgent: false,
      action: { kind: "painel", area: "email" },
      extraCount: extraAfter(mailUnread),
    };
  }

  if (ghTotal > 0) {
    if (ghFailing > 0) {
      const label = input.github?.firstFailingLabel?.trim();
      const text =
        ghFailing === 1
          ? label
            ? `GitHub · CI falhando (${label})`
            : "GitHub · CI falhando"
          : `GitHub · ${ghFailing} CIs falhando`;
      return {
        kind: "github",
        text,
        dot: "#F4505E",
        note: false,
        urgent: true,
        action: { kind: "painel", area: "github" },
        extraCount: extraAfter(ghFailing),
      };
    }
    return {
      kind: "github",
      text: `GitHub · ${ghReviews} ${ghReviews === 1 ? "revisão" : "revisões"}`,
      dot: "#E99A3D",
      note: false,
      urgent: false,
      action: { kind: "painel", area: "github" },
      extraCount: extraAfter(ghReviews),
    };
  }

  if (agentsCount > 0) {
    const first = workingAgents[0];
    const text =
      agentsCount === 1
        ? `${first.name.trim()} · trabalhando`
        : `Agentes · ${agentsCount} trabalhando`;
    return {
      kind: "agent",
      text,
      dot: "#E99A3D",
      note: false,
      urgent: false,
      action: { kind: "painel", area: "agentes" },
      extraCount: extraAfter(agentsCount),
    };
  }

  if (input.event?.text.trim()) {
    return {
      kind: "event",
      text: input.event.text.trim(),
      dot: input.event.soon ? "#F5A524" : "#E99A3D",
      note: false,
      urgent: false,
      action: { kind: "view", view: "agenda" },
      extraCount: 0,
    };
  }

  if (nextTask) {
    const { item } = nextTask;
    return {
      kind: "task",
      text: `${item.due_time} · ${item.text}`,
      dot: "#E99A3D",
      note: false,
      urgent: false,
      action: { kind: "task", taskId: item.id },
      extraCount: 0,
    };
  }

  if (input.music?.title) {
    return {
      kind: "music",
      text: input.music.artist
        ? `${input.music.title} · ${input.music.artist}`
        : input.music.title,
      dot: null,
      note: true,
      urgent: false,
      action: { kind: "music" },
      extraCount: 0,
    };
  }

  if (input.weather?.trim()) {
    return {
      kind: "weather",
      text: input.weather.trim(),
      dot: null,
      note: false,
      urgent: false,
      action: { kind: "view", view: "agenda" },
      extraCount: 0,
    };
  }

  return null;
}
