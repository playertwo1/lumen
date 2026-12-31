// The WhatsApp card — a DOM port of WhatsAppCardView, WhatsAppRow, WhatsAppConversationView,
// WhatsAppBubble and WhatsAppAvatar (WhatsAppViews.swift). Sizes, colours and wording are the Mac's.
//
// The list: one row per conversation (never one per message) with initials, name, age, the last
// message cut short and the unread count; when the gateway isn't linked, why, and a way to Settings.
// A click on a row opens the conversation: its last ten messages and a reply field. Enter sends,
// Shift+Enter starts a new line, Escape goes back to the list. Nothing is sent without the user's
// own Enter or click, and while a reply is being typed the island stays open.
//
// Built once and synced in place: the field keeps its draft and the keyboard while messages arrive.

import { Bridge } from "../core/bridge";
import { announce, liveBannerSlot } from "../core/live-region";
import { State } from "../core/state";
import {
  canSend,
  initials,
  keyAction,
  lastMessages,
  linkColor,
  linkLabel,
  preview,
  previewParts,
  SILENCE_OPTIONS,
  sendErrorLabel,
  sendReply,
  silenceUntil,
  timeAgo,
  type WaConversation,
  type WaMessage,
  WHATSAPP_GREEN,
  WHATSAPP_ID,
  WhatsApp,
} from "../core/whatsapp";
import { language, t, tl } from "../i18n/runtime";
import { botaoCopiarCodigo } from "./copiar-codigo";
import { clear, dot, h, scrollableRegion, svg } from "./dom";
import { ICONS } from "./icons";
import { pinToBottom } from "./stick-to-bottom";

export interface WhatsAppCardHost {
  openSettings(): void;
  /** The island takes the keyboard for the reply field, and gives it back. */
  keyboard(on: boolean): void;
  /** A reply is being typed: the island stays open until it is sent or cleared. */
  holdOpen(on: boolean): void;
}

export interface WhatsAppCard {
  el: HTMLElement;
  sync(): void;
}

/** Initials on WhatsApp green: no photo is ever fetched (they live on WhatsApp's servers). */
function avatar(name: string, isGroup: boolean, size = 16): HTMLElement {
  const letters = initials(name);
  const el = h("span", {
    class: "wa-avatar",
    style: `width:${size}px;height:${size}px;font-size:${size * 0.42}px`,
  });
  if (isGroup && letters === "#")
    el.append(svg(ICONS.stack, size * 0.6, { fill: WHATSAPP_GREEN }));
  else el.textContent = letters;
  return el;
}

function bubble(m: WaMessage, isGroup: boolean): HTMLElement {
  const { label, value } = previewParts(m);
  const box = h("div", { class: m.fromMe ? "wa-bubble mine" : "wa-bubble" });
  if (isGroup && !m.fromMe && m.senderName)
    box.append(h("div", { class: "wa-sender", text: m.senderName }));
  if (label) box.append(h("div", { class: "wa-media", text: t(label) }));
  if (value) box.append(h("div", { class: "wa-text", text: value }));
  // Um código de verificação numa mensagem recebida: um clique copia (nunca nas minhas).
  const copiar =
    !m.fromMe && m.text ? botaoCopiarCodigo(m.text, "", box) : null;
  if (copiar) box.append(copiar);
  return h("div", { class: m.fromMe ? "wa-line mine" : "wa-line" }, box);
}

export function buildWhatsAppCard(host: WhatsAppCardHost): WhatsAppCard {
  // ── The list ──
  const unreadTag = h("span", { class: "wa-unread" });
  const head = h(
    "div",
    { class: "int-head" },
    dot(WHATSAPP_GREEN, 7),
    h("b", { text: "WhatsApp" }),
    unreadTag,
  );
  const listBody = h("div", { class: "wa-list-body" });
  const readStatus = liveBannerSlot({
    class: "wa-read-status",
    politeness: "polite",
    attrs: { tabindex: "-1" },
  });
  const listView = h(
    "div",
    { class: "wa-list" },
    head,
    listBody,
    readStatus.el,
  );

  // ── The conversation ──
  const back = h(
    "button",
    { class: "int-back wa-back", title: tl("Back") },
    svg(ICONS.chevronLeft, 10, { stroke: 2.4 }),
  );
  const convoAvatar = h("span", {});
  const convoName = h("b", { class: "wa-name" });
  const convoHead = h(
    "div",
    { class: "wa-head" },
    back,
    convoAvatar,
    convoName,
  );
  const messages = scrollableRegion(
    h("div", { class: "wa-messages" }),
    "Mensagens do WhatsApp",
  );
  const pin = pinToBottom(messages);
  const field = h("textarea", {
    class: "wa-field",
    rows: "1",
    spellcheck: "true",
    "aria-label": "Responder no WhatsApp",
  }) as HTMLTextAreaElement;
  const sendBtn = h(
    "button",
    { class: "wa-send hit-target", title: tl("Send") },
    svg(ICONS.arrowUp, 12, { fill: "#0B0C0E" }),
  );
  const reply = h("div", { class: "wa-reply" }, field, sendBtn);
  const note = h("div", { class: "wa-note" });
  // Silenciar na própria conversa: a conversa (um segundo clique confirma) ou o WhatsApp por um tempo.
  const silenceChatBtn = h("button", {
    class: "link-btn wa-silence-chat",
    text: "Silenciar conversa",
  });
  const silenceAllBtn = h("button", {
    class: "link-btn wa-silence-all",
    text: "Silenciar WhatsApp",
  });
  const silenceActions = h(
    "div",
    { class: "int-actions wa-silence" },
    silenceChatBtn,
    silenceAllBtn,
  );
  const silenceOptions = h(
    "div",
    { class: "int-actions wa-silence-options", style: "display:none" },
    ...SILENCE_OPTIONS.map(({ option, label }) =>
      h("button", {
        class: "link-btn",
        text: label,
        onclick: () => {
          silenceOptions.style.display = "none";
          void Bridge.whatsappSetSilence(silenceUntil(option, Date.now()));
        },
      }),
    ),
  );
  const convoView = h(
    "div",
    { class: "wa-convo" },
    convoHead,
    messages,
    reply,
    note,
    silenceActions,
    silenceOptions,
  );

  const el = h("div", { class: "int-card wa-card" }, listView, convoView);

  let openChat: string | null = null;
  /** The row whose "Ignore this chat" is showing (a right-click on it). */
  let ignoring: string | null = null;
  let listKey = "";
  let markingRead = false;
  let convoKey = "";
  /** Rascunho por conversa, só em memória: nunca em disco nem em log. */
  const drafts = new Map<string, string>();
  /** Guarda o que está no campo para a conversa; campo vazio apaga a entrada. */
  function keepDraft(id: string) {
    if (field.value.trim()) drafts.set(id, field.value);
    else drafts.delete(id);
  }

  /** Silenciar conversa pede um segundo clique; a escolha de tempo fica fechada ao trocar de conversa. */
  function resetSilence() {
    silenceChatBtn.textContent = "Silenciar conversa";
    silenceChatBtn.dataset.armed = "";
    silenceOptions.style.display = "none";
  }

  silenceChatBtn.addEventListener("click", () => {
    const id = openChat;
    if (id == null) return;
    if (silenceChatBtn.dataset.armed !== "yes") {
      silenceChatBtn.dataset.armed = "yes";
      silenceChatBtn.textContent = "Confirmar: silenciar";
      announce("Clique de novo para confirmar: silenciar esta conversa.", {
        politeness: "polite",
      });
      return;
    }
    resetSilence();
    void Bridge.whatsappIgnore(id);
  });
  silenceAllBtn.addEventListener("click", () => {
    silenceOptions.style.display =
      silenceOptions.style.display === "none" ? "" : "none";
  });

  const current = (): WaConversation | undefined =>
    openChat
      ? WhatsApp.view.conversations.find((c) => c.id === openChat)
      : undefined;

  function open(id: string) {
    // Trocar direto de conversa, ou reabrir a mesma, também guarda o que estava no campo.
    if (openChat != null) keepDraft(openChat);
    openChat = id;
    ignoring = null;
    field.value = drafts.get(id) ?? "";
    convoKey = "";
    resetSilence();
    void Bridge.whatsappOpen(id);
    host.keyboard(true);
    window.setTimeout(() => {
      if (openChat === id) field.focus({ preventScroll: true });
    }, 120);
    sync();
  }

  function close(restoreFocus = false) {
    const id = openChat;
    if (id == null) return;
    keepDraft(id);
    void Bridge.whatsappClose(id);
    openChat = null;
    field.value = "";
    resetSilence();
    host.holdOpen(false);
    host.keyboard(false);
    listKey = "";
    sync();
    if (restoreFocus) {
      const rows = listBody.querySelector(".wa-rows")?.children ?? [];
      const wrap = Array.from(rows).find(
        (row) => (row as HTMLElement).dataset.chatId === id,
      ) as HTMLElement | undefined;
      const previous = wrap?.querySelector<HTMLElement>(".wa-row") ?? wrap;
      (
        previous ??
        listBody.querySelector<HTMLElement>(".wa-row") ??
        listBody.querySelector<HTMLElement>(".wa-settings")
      )?.focus();
    }
  }

  async function send() {
    const chat = openChat;
    const text = field.value;
    if (!chat) return;
    const sent = await sendReply(
      chat,
      text,
      () => openChat === chat && field.value === text,
      () => {
        field.value = "";
        host.holdOpen(false);
        syncSendButton();
      },
    );
    // Enviado com sucesso: o rascunho guardado dessa conversa sai, mesmo se já houve troca de conversa.
    if (sent && drafts.get(chat) === text) drafts.delete(chat);
    if (openChat === chat) field.focus();
  }

  back.addEventListener("click", () => close(true));
  sendBtn.addEventListener("click", () => void send());
  field.addEventListener("input", () => {
    host.holdOpen(field.value.trim().length > 0);
    syncSendButton();
  });
  field.addEventListener("keydown", (e) => {
    const action = keyAction(e);
    if (action === "send") {
      e.preventDefault();
      void send();
    } else if (action === "back") {
      // Back to the list, not the island folding away.
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  });

  // Leaving the card (another pill, another view, the island folded) closes the conversation.
  State.subscribe(() => {
    if (openChat == null) return;
    if (
      State.mode !== "expanded" ||
      State.view !== "overview" ||
      State.focusTask?.id !== WHATSAPP_ID ||
      !WhatsApp.view.on
    ) {
      close();
    }
  });

  function syncSendButton() {
    const ok =
      WhatsApp.view.link.state === "connected" &&
      canSend(field.value, WhatsApp.view.sending);
    sendBtn.classList.toggle("ready", ok);
    sendBtn.disabled = !ok;
    field.disabled = WhatsApp.view.sending;
  }

  function row(c: WaConversation): HTMLElement {
    const unread = c.unread > 0;
    const r = h(
      "button",
      {
        type: "button",
        class: unread ? "int-row wa-row unread" : "int-row wa-row",
      },
      avatar(c.name, c.isGroup),
      h("span", { class: "int-name wa-row-name", text: c.name }),
      h("span", { class: "int-ago", text: timeAgo(c.lastActivity) }),
    );
    r.dataset.chatId = c.id;
    const last = c.messages[c.messages.length - 1];
    const toggleIgnore = (focusIgnore = false) => {
      ignoring = ignoring === c.id ? null : c.id;
      listKey = "";
      sync();
      if (focusIgnore && ignoring === c.id) {
        listBody.querySelector<HTMLElement>(".wa-ignore")?.focus();
      }
    };
    const wrap = h("div", { class: "wa-row-wrap" }, r);
    wrap.dataset.chatId = c.id;
    if (ignoring === c.id) {
      r.append(h("span", { class: "wa-spacer" }));
      wrap.append(
        h("button", {
          type: "button",
          class: "link-btn wa-ignore",
          text: t("Ignore this chat"),
          onclick: (e: Event) => {
            e.stopPropagation();
            ignoring = null;
            void Bridge.whatsappIgnore(c.id);
          },
        }),
      );
    } else {
      if (last)
        r.append(
          h("span", {
            class: "int-sub wa-preview",
            text: preview(last, c.isGroup),
          }),
        );
      r.append(h("span", { class: "wa-spacer" }));
      if (unread)
        r.append(
          h("span", {
            class: "wa-count",
            text: c.unread > 99 ? "99+" : String(c.unread),
          }),
        );
    }
    r.addEventListener("click", () => open(c.id));
    r.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      toggleIgnore(false);
    });
    r.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        toggleIgnore(true);
      }
    });
    return wrap;
  }

  function syncList() {
    const v = WhatsApp.view;
    const key = [
      language(),
      v.link.state,
      "detail" in v.link ? v.link.detail : "",
      v.unread,
      ignoring,
      // The ages move on a minute at a time.
      Math.floor(Date.now() / 60_000),
      ...v.conversations.map(
        (c) =>
          `${c.id}|${c.name}|${c.unread}|${c.lastActivity}|${c.messages[c.messages.length - 1]?.id ?? ""}`,
      ),
    ].join("~");
    if (key === listKey) return;
    listKey = key;
    unreadTag.textContent =
      v.unread > 0 ? t("{0} unread", { 0: v.unread }) : "";
    unreadTag.style.display = v.unread > 0 ? "" : "none";
    const previousButton = listBody.querySelector(".wa-mark-read");
    const restoreReadFocus =
      previousButton && document.activeElement === previousButton;
    clear(listBody);
    if (v.link.state !== "connected") {
      const isConnecting = v.link.state === "connecting";
      const isError =
        v.link.state === "unreachable" ||
        v.link.state === "failed" ||
        v.link.state === "unauthorized" ||
        v.link.state === "badUrl";
      const statusClass = isConnecting
        ? "int-status hub-state hub-state-loading hub-state-compact"
        : isError
          ? "int-status hub-state hub-state-error hub-state-compact"
          : "int-status";
      listBody.append(
        h(
          "div",
          { class: statusClass },
          isConnecting
            ? h("span", { class: "hub-state-spinner", "aria-hidden": "true" })
            : dot(linkColor(v.link), 5),
          h("span", { class: "wa-status-text", text: linkLabel(v.link) }),
        ),
        h(
          "div",
          { class: "int-actions" },
          h("button", {
            class: "link-btn wa-settings",
            text: t("Settings…"),
            onclick: () => host.openSettings(),
          }),
        ),
      );
    } else if (v.conversations.length === 0) {
      listBody.append(
        h("div", {
          class: "wa-empty hub-state hub-state-empty hub-state-compact",
          text: t("No new messages"),
        }),
      );
    } else {
      listBody.append(
        scrollableRegion(
          h("div", { class: "int-rows wa-rows" }, ...v.conversations.map(row)),
          "Conversas do WhatsApp",
        ),
      );
    }
    if (v.unread > 0) {
      listBody.append(
        h(
          "div",
          { class: "int-actions" },
          h("button", {
            class: "link-btn wa-mark-read",
            text: "Marcar todas como lidas no Lumen",
            "aria-disabled": String(markingRead),
            onclick: async (event: Event) => {
              if (markingRead) return;
              markingRead = true;
              readStatus.show("Marcando mensagens como lidas…", {
                force: true,
              });
              const button = event.currentTarget as HTMLButtonElement | null;
              button?.setAttribute("aria-disabled", "true");
              try {
                await Bridge.whatsappMarkAllRead();
                readStatus.show("Mensagens marcadas como lidas no Lumen.", {
                  force: true,
                });
              } catch {
                readStatus.show(
                  "Não foi possível marcar como lidas. Tente novamente.",
                  { politeness: "assertive", force: true },
                );
              } finally {
                markingRead = false;
                const currentButton =
                  listBody.querySelector<HTMLButtonElement>(".wa-mark-read");
                currentButton?.setAttribute("aria-disabled", "false");
              }
            },
          }),
        ),
      );
    }
    if (restoreReadFocus) {
      (
        listBody.querySelector<HTMLElement>(".wa-mark-read") ?? readStatus.el
      ).focus();
    }
  }

  function syncConversation(c: WaConversation) {
    const v = WhatsApp.view;
    const shown = lastMessages(c);
    const key = [language(), c.id, c.name, ...shown.map((m) => m.id)].join("~");
    const changed = key !== convoKey;
    const first = changed && convoKey === "";
    if (changed) {
      convoKey = key;
      clear(convoAvatar);
      convoAvatar.append(avatar(c.name, c.isGroup));
      convoName.textContent = c.name;
      convoName.title = c.id.split("@")[0];
      clear(messages);
      for (const m of shown) messages.append(bubble(m, c.isGroup));
    }
    // Atualiza placeholder, aviso e estado do botão antes de posicionar a rolagem,
    // pois `.wa-field` usa `field-sizing: content` e `.wa-note` altera a altura útil.
    field.placeholder = t("Reply…  (Shift+Enter: new line)");
    note.className = "wa-note";
    if (v.link.state !== "connected") {
      note.textContent = linkLabel(v.link);
      note.classList.add("warn");
    } else if (v.sendError) {
      note.textContent = sendErrorLabel(v.sendError);
      note.classList.add("err");
    } else {
      note.textContent = "Nada é enviado sem o seu clique.";
    }
    syncSendButton();
    if (changed) {
      // The newest at the bottom, in view.
      if (first) pin.stick();
      else pin.follow();
    }
  }

  function sync() {
    const c = current();
    // Kept open through a missed check (the draft too): only gone when WhatsApp is off or the
    // conversation left the list (ignored).
    if (openChat != null && (!c || !WhatsApp.view.on)) {
      close();
      return;
    }
    listView.style.display = c ? "none" : "";
    convoView.style.display = c ? "" : "none";
    if (c) syncConversation(c);
    else syncList();
  }

  return { el, sync };
}
