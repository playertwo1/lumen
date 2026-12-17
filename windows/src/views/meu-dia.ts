// O "Meu dia" da ilha (a aba inicial): mensagens não lidas, a agenda de hoje e as tarefas. Sem agentes:
// eles ficam nas abas deles. Lê só o que a ilha já tem em memória (WhatsApp, e-mail, agenda) e as
// tarefas do Lumen, que são pedidas ao abrir a aba. A parte de dados e o texto estão em
// core/meu-dia-ilha.ts; aqui só se desenha.

import { h, clear } from "./dom";
import { t } from "../i18n/i18n";
import { State } from "../core/state";
import { IlhaInfo, eventTime, nothingConnected } from "../core/ilha-info";
import { IS_TAURI, TasksBridge } from "../core/bridge";
import { WhatsApp, preview } from "../core/whatsapp";
import { MAIL_ID, type MailCardData } from "../core/mail";
import { effectiveMailUnread } from "../core/compact";
import { todayIsoLocal, type TodoItem } from "../core/tasks";
import {
  meuDiaIlha,
  type MeuDiaAgenda,
  type MeuDiaInput,
  type MeuDiaModel,
  type MeuDiaMensagem,
} from "../core/meu-dia-ilha";

export interface MeuDiaCard {
  el: HTMLElement;
  /** Redesenha com o estado da ilha agora (a cada mudança de estado). */
  sync(): void;
  /** Pede as tarefas de novo (ao abrir a aba). Sem Tauri, ficam vazias. */
  refresh(): void;
}

/** O que a ilha tem agora sobre WhatsApp, e-mail e agenda. */
function lerDados(tasks: readonly TodoItem[] | null): MeuDiaInput {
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

function section(
  title: string,
  badge: string | null,
  linha: string,
  vazia: boolean,
): HTMLElement {
  return h(
    "section",
    { class: "md-sec" },
    h(
      "div",
      { class: "md-head" },
      h("span", { class: "md-title", text: title }),
      badge ? h("span", { class: "md-badge", text: badge }) : null,
    ),
    h("div", {
      class: vazia ? "md-line md-empty" : "md-line",
      text: linha,
      title: linha,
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
  const { atrasadas, hoje } = m.tarefas;
  if (atrasadas > 0) return t("Overdue: {n}", { n: atrasadas });
  if (hoje > 0) return t("Today: {n}", { n: hoje });
  return null;
}

/** Desenha as três seções (mensagens, agenda, tarefas). Só apresentação: os textos vêm do modelo. */
function desenhar(body: HTMLElement, m: MeuDiaModel) {
  clear(body);
  const msgBadge =
    m.mensagens.total > 0 ? t("Unread: {n}", { n: m.mensagens.total }) : null;
  body.append(
    section(
      t("Messages"),
      msgBadge,
      mensagemLinha(m.mensagens.detalhe),
      m.mensagens.detalhe == null,
    ),
    section(
      t("Agenda"),
      null,
      agendaLinha(m),
      m.agenda.state !== "ligada" || m.agenda.total === 0 || !m.agenda.proximo,
    ),
    section(
      t("Tasks"),
      tarefasBadge(m),
      m.tarefas.detalhe ?? t("Nothing for today"),
      m.tarefas.detalhe == null,
    ),
  );
}

/** A aba "Meu dia" da ilha. Monta-se na primeira vez que ela aparece e fica em memória. */
export function buildMeuDia(): MeuDiaCard {
  let tasks: TodoItem[] | null = null;
  const body = h("div", { class: "meu-dia" });
  let last = "";

  const sync = () => {
    const model = meuDiaIlha(lerDados(tasks));
    const key = JSON.stringify(model);
    if (key === last) return;
    last = key;
    desenhar(body, model);
  };

  const refresh = () => {
    if (!IS_TAURI) return;
    void TasksBridge.state().then((snap) => {
      if (!snap) return;
      tasks = snap.items;
      sync();
    });
  };

  sync();
  refresh();
  return { el: body, sync, refresh };
}
