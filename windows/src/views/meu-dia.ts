// O "Meu dia" da ilha (a aba inicial): mensagens não lidas, a agenda de hoje e as tarefas. Sem agentes:
// eles ficam nas abas deles. Lê só o que a ilha já tem em memória (WhatsApp, e-mail, agenda) e as
// tarefas do Lumen, que são pedidas ao abrir a aba. A parte de dados e o texto estão em
// core/meu-dia-ilha.ts; aqui só se desenha.

import { h, clear, svg } from "./dom";
import { ICONS } from "./icons";
import type { ViewActions } from "./views";
import { t } from "../i18n/runtime";
import { State } from "../core/state";
import { IlhaInfo, eventTime, nothingConnected } from "../core/ilha-info";
import { IS_TAURI, TasksBridge } from "../core/bridge";
import { WhatsApp, preview } from "../core/whatsapp";
import { MAIL_ID, type MailCardData } from "../core/mail";
import { effectiveMailUnread } from "../core/compact";
import { todayIsoLocal, type TodoItem } from "../core/tasks";
import { userErrorText } from "../core/user-error";
import {
  meuDiaIlha,
  type MeuDiaAgenda,
  type MeuDiaInput,
  type MeuDiaModel,
  type MeuDiaMensagem,
  type MeuDiaTarefas,
} from "../core/meu-dia-ilha";

export type MeuDiaActions = Pick<
  ViewActions,
  "openPainelAt" | "setView" | "openSettingsWindow" | "blip"
>;

export interface MeuDiaCard {
  el: HTMLElement;
  /** Redesenha com o estado da ilha agora (a cada mudança de estado). */
  sync(): void;
  /** Pede as tarefas de novo (ao abrir a aba). Sem Tauri, ficam vazias. */
  refresh(): void;
}

interface TasksState {
  state: MeuDiaTarefas;
  items: readonly TodoItem[];
  erro: string | null;
}

/** Uma falha do comando, normalizada em pt-BR para o usuário. */
function failureText(err: unknown): string {
  return userErrorText(err, "Não foi possível carregar as tarefas.", {
    context: "views.meu-dia.tasks",
  });
}

/** O que a ilha tem agora sobre WhatsApp, e-mail e agenda. */
function lerDados(tasks: TasksState): MeuDiaInput {
  const now = Date.now();

  // WhatsApp: a conversa mais recente com mensagem, e o trecho dela.
  const wa = WhatsApp.view;
  const comMensagem = wa.conversations.filter((c) => c.messages.length > 0);
  const recente = [...comMensagem].sort(
    (a, b) => b.lastActivity - a.lastActivity,
  )[0];
  const ultimaWa = recente?.messages[recente.messages.length - 1];
  const whatsapp = {
    unread: wa.on ? wa.unread : 0,
    latest:
      recente && ultimaWa
        ? { quem: recente.name, texto: preview(ultimaWa, recente.isGroup) }
        : null,
  };

  // E-mail: o que a ilha já lê da caixa, com o mesmo desconto de "marcar como lidos".
  const mail = State.tasks.some((x) => x.id === MAIL_ID)
    ? (State.integrations[MAIL_ID]?.data as Partial<MailCardData> | undefined)
    : undefined;
  const rawMail = typeof mail?.unread === "number" ? mail.unread : 0;
  const naoLidos = (Array.isArray(mail?.messages) ? mail.messages : [])
    .filter((m) => m.unread)
    .sort((a, b) => b.date - a.date);
  const emailMsg = naoLidos[0];
  const email = {
    unread: effectiveMailUnread(rawMail, State.mailUnreadDismissedAt),
    latest: emailMsg
      ? {
          quem: emailMsg.senderName || emailMsg.address,
          texto: emailMsg.subject,
        }
      : null,
  };

  const agendaState: MeuDiaAgenda = !IlhaInfo.loaded
    ? "lendo"
    : nothingConnected(IlhaInfo.sources)
      ? "desligada"
      : "ligada";

  return {
    now,
    todayIso: todayIsoLocal(new Date(now)),
    whatsapp,
    email,
    agenda: { state: agendaState, events: IlhaInfo.events },
    tasks,
  };
}

function chevronEl(): HTMLElement {
  const icon = svg(ICONS.chevronRight, 11, { stroke: 2.2 });
  icon.setAttribute("aria-hidden", "true");
  return h("span", { class: "md-chevron", "aria-hidden": true }, icon);
}

function interactiveSection(
  title: string,
  badge: string | null,
  linha: string,
  vazia: boolean,
  onClick: () => void,
): HTMLElement {
  return h(
    "button",
    {
      type: "button",
      class: "md-sec md-row",
      onclick: onClick,
    },
    h(
      "div",
      { class: "md-head" },
      h(
        "div",
        { class: "md-head-left" },
        h("span", { class: "md-title", text: title }),
        badge ? h("span", { class: "md-badge", text: badge }) : null,
      ),
      chevronEl(),
    ),
    h("div", {
      class: vazia ? "md-line md-empty" : "md-line",
      text: linha,
      title: linha,
    }),
  );
}

function staticSection(
  title: string,
  linha: string,
  opts: {
    vazia?: boolean;
    error?: boolean;
    tooltip?: string;
    trailing?: HTMLElement | null;
  } = {},
): HTMLElement {
  const lineClass = opts.error
    ? "md-line md-error"
    : opts.vazia
      ? "md-line md-empty"
      : "md-line";
  return h(
    "section",
    { class: opts.error ? "md-sec md-sec-error" : "md-sec" },
    h(
      "div",
      { class: "md-head" },
      h(
        "div",
        { class: "md-head-left" },
        h("span", { class: "md-title", text: title }),
      ),
      opts.trailing ?? null,
    ),
    h("div", {
      class: lineClass,
      text: linha,
      title: opts.tooltip ?? linha,
    }),
  );
}

function mensagemLinha(m: MeuDiaMensagem | null): string {
  return m ? `${m.quem}: ${m.texto}` : t("No new messages");
}

function agendaLinha(m: MeuDiaModel): string {
  const { state, total, proximo } = m.agenda;
  if (state === "lendo") return t("Loading…");
  if (state === "desligada") return t("Agenda not connected");
  if (total === 0) return t("No events today");
  if (!proximo) return t("Nothing else today");
  return `${eventTime(proximo)} ${proximo.title}`;
}

/** O texto de tarefas: a primeira atrasada (ou de hoje) e a contagem no título. */
function tarefasBadge(m: MeuDiaModel): string | null {
  if (m.tarefas.state !== "pronto") return null;
  const { atrasadas, hoje } = m.tarefas;
  if (atrasadas > 0) return t("Overdue: {n}", { n: atrasadas });
  if (hoje > 0) return t("Today: {n}", { n: hoje });
  return null;
}

function tarefasSection(
  m: MeuDiaModel,
  actions: MeuDiaActions,
  onRetry: () => void,
): HTMLElement {
  if (m.tarefas.state === "lendo") {
    return staticSection(t("Tasks"), t("Loading…"), { vazia: true });
  }
  if (m.tarefas.state === "erro") {
    const label = t("Could not load tasks");
    const retryBtn = h("button", {
      type: "button",
      class: "md-retry",
      text: t("Retry"),
      onclick: onRetry,
    });
    return staticSection(t("Tasks"), label, {
      error: true,
      tooltip: m.tarefas.erro || label,
      trailing: retryBtn,
    });
  }
  return interactiveSection(
    t("Tasks"),
    tarefasBadge(m),
    m.tarefas.detalhe ?? t("Nothing for today"),
    m.tarefas.detalhe == null,
    () => {
      actions.blip();
      actions.openPainelAt("dia");
    },
  );
}

/** Desenha as três seções (mensagens, agenda, tarefas). Só apresentação: os textos vêm do modelo. */
function desenhar(
  body: HTMLElement,
  m: MeuDiaModel,
  actions: MeuDiaActions,
  onRetryTasks: () => void,
) {
  clear(body);
  const msgBadge =
    m.mensagens.total > 0 ? t("Unread: {n}", { n: m.mensagens.total }) : null;
  const msgTarget =
    m.mensagens.whatsapp > 0 || m.mensagens.email === 0 ? "whatsapp" : "email";
  body.append(
    interactiveSection(
      t("Messages"),
      msgBadge,
      mensagemLinha(m.mensagens.detalhe),
      m.mensagens.detalhe == null,
      () => {
        actions.blip();
        actions.openPainelAt(msgTarget);
      },
    ),
    interactiveSection(
      t("Agenda"),
      null,
      agendaLinha(m),
      m.agenda.state !== "ligada" || m.agenda.total === 0 || !m.agenda.proximo,
      () => {
        actions.blip();
        if (m.agenda.state === "desligada") {
          actions.openSettingsWindow("integrations");
        } else {
          actions.setView("agenda");
        }
      },
    ),
    tarefasSection(m, actions, onRetryTasks),
  );
}

/** A aba "Meu dia" da ilha. Monta-se na primeira vez que ela aparece e fica em memória. */
export function buildMeuDia(actions: MeuDiaActions): MeuDiaCard {
  let tasks: TasksState = {
    state: IS_TAURI ? "lendo" : "pronto",
    items: [],
    erro: null,
  };
  let tasksReqSeq = 0;
  const body = h("div", { class: "meu-dia" });
  let last = "";

  const sync = () => {
    const model = meuDiaIlha(lerDados(tasks));
    const key = JSON.stringify(model);
    if (key === last) return;
    last = key;
    desenhar(body, model, actions, retryTasks);
  };

  const refresh = () => {
    if (!IS_TAURI) {
      tasks = { state: "pronto", items: [], erro: null };
      sync();
      return;
    }
    const seq = ++tasksReqSeq;
    if (tasks.state !== "pronto") {
      tasks = { state: "lendo", items: [], erro: null };
      sync();
    }
    void TasksBridge.stateOrThrow().then(
      (snap) => {
        if (seq !== tasksReqSeq) return;
        tasks = { state: "pronto", items: snap?.items ?? [], erro: null };
        sync();
      },
      (err) => {
        if (seq !== tasksReqSeq) return;
        tasks = { state: "erro", items: [], erro: failureText(err) || null };
        sync();
      },
    );
  };

  const retryTasks = () => {
    actions.blip();
    tasks = { state: "lendo", items: [], erro: null };
    sync();
    refresh();
  };

  sync();
  refresh();
  return { el: body, sync, refresh };
}
