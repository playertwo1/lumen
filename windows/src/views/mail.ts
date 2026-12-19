// The Mail card (classic Outlook) — a DOM port of MailCardView / MailRow / MailDetailView
// (MailViews.swift). Sizes, colours and wording are the Mac's.
//
// The list: the newest messages of every inbox, unread ones tinted, a flag on the important
// ones; a search (free words, from:, subject:) and quick filters (All, Unread, Important,
// Today); Load more. A click opens the message: its sender, subject and the start of its text,
// with Open in Outlook, Reply (Outlook's own window: nothing is sent from Coucou), Mark as read,
// Important, Junk, and in ⋯ Always important (VIP) and Always ignore this sender.
//
// Built once and synced in place: the search field keeps its text and the keyboard.

import {
  h,
  svg,
  clear,
  dot,
  iconButton,
  labeledField,
  scrollableRegion,
} from "./dom";
import { preserveFocusAroundRedraw, wirePopupMenu } from "./a11y";
import { ICONS } from "./icons";
import { botaoCopiarCodigo } from "./copiar-codigo";
import { State } from "../core/state";
import { announce, liveBannerSlot, statusBanner } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { effectiveMailUnread } from "../core/compact";
import {
  MAIL_BLUE,
  MAIL_FILTERS,
  MAIL_ID,
  MailBridge,
  filterTitle,
  messageId,
  senderName,
  type MailCardData,
  type MailFilter,
  type MailMessage,
} from "../core/mail";
import { timeAgo } from "./integrations";
import { recordMailAlertAction } from "../island/integrations";
import { language, t, tl } from "../i18n/i18n";

export interface MailCardHost {
  /** The island takes the keyboard for the search field, and gives it back. */
  keyboard(on: boolean): void;
}

export interface MailCard {
  el: HTMLElement;
  sync(): void;
}

function data(): MailCardData {
  const d = (State.integrations[MAIL_ID]?.data ?? {}) as Partial<MailCardData>;
  return {
    running: d.running ?? false,
    windows: d.windows ?? true,
    backend: d.backend ?? "nativo",
    mode: d.mode ?? "control",
    unread: d.unread ?? 0,
    messages: Array.isArray(d.messages) ? d.messages : [],
    shown: d.shown ?? 12,
    maxShown: d.maxShown ?? 60,
    error: d.error ?? null,
  };
}

export function buildMailCard(host: MailCardHost): MailCard {
  const unreadTag = h("span", { class: "mail-unread" });
  const field = h("input", {
    class: "mail-search",
    type: "text",
    spellcheck: "false",
    "aria-label": "Buscar e-mails",
    "data-focus-key": "mail:search-input",
    placeholder: t("from:anne invoice"),
  }) as HTMLInputElement;
  const closeSearch = h(
    "button",
    {
      class: "mail-icon hit-target",
      title: tl("Close"),
      "data-focus-key": "mail:search-close",
    },
    svg(ICONS.xmark, 9),
  );
  const searchBtn = h(
    "button",
    {
      class: "mail-icon hit-target",
      title: tl("Search"),
      "data-focus-key": "mail:search-open",
    },
    svg(ICONS.magnifier, 10),
  );
  const head = h(
    "div",
    { class: "int-head mail-head" },
    dot(MAIL_BLUE, 7),
    h("b", { text: "Outlook" }),
  );
  const toolbar = h("div", { class: "mail-toolbar" });
  const tools = h(
    "details",
    { class: "mail-tools" },
    h("summary", { text: "Ações da caixa" }),
    toolbar,
  );
  const filters = h("div", { class: "mail-filters" });
  const listBody = h("div", { class: "mail-rows" });
  const listView = h(
    "div",
    { class: "mail-list" },
    head,
    filters,
    listBody,
    tools,
  );
  const detailView = h("div", { class: "mail-detail" });
  const el = h("div", { class: "int-card mail-card" }, listView, detailView);

  let searchOpen = false;
  let filter: MailFilter = "all";
  let results: MailMessage[] | null = null;
  let searching = false;
  let searchFailed = false;
  let token = 0;
  let open: MailMessage | null = null;
  const previews = new Map<
    string,
    { text: string; attachments: string[] } | null
  >();
  let listKey = "";
  let pendingFocusKey: string | null = null;
  let refreshed = 0;

  const displayed = (): MailMessage[] => results ?? data().messages;

  async function runSearch() {
    const q = field.value.trim();
    const mine = ++token;
    searchFailed = false;
    if (!q && filter === "all") {
      results = null;
      searching = false;
      listKey = "";
      sync();
      return;
    }
    searching = true;
    listKey = "";
    sync();
    const found = await MailBridge.search(q, filter);
    if (mine !== token) return;
    searching = false;
    searchFailed = found === null;
    results = found;
    listKey = "";
    sync();
  }

  function setSearch(on: boolean) {
    searchOpen = on;
    if (on) {
      host.keyboard(true);
      window.setTimeout(() => {
        if (searchOpen) field.focus();
      }, 80);
    } else {
      field.value = "";
      filter = "all";
      results = null;
      token++;
      searching = false;
      searchFailed = false;
      host.keyboard(false);
      pendingFocusKey = "mail:search-open";
    }
    listKey = "";
    sync();
  }

  searchBtn.addEventListener("click", () => setSearch(true));
  closeSearch.addEventListener("click", () => setSearch(false));
  field.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Enter") {
      e.preventDefault();
      void runSearch();
    } else if (key === "Escape") {
      e.preventDefault();
      setSearch(false);
    }
    e.stopPropagation();
  });

  function openMessage(m: MailMessage) {
    open = m;
    loadPreview(m);
    sync();
    detailView.querySelector<HTMLElement>(".mail-detail-subject")?.focus();
  }

  function loadPreview(m: MailMessage) {
    const id = messageId(m);
    if (!previews.has(id)) {
      previews.set(id, null);
      void MailBridge.detail(m).then((d) => {
        if (d) previews.set(id, d);
        else previews.delete(id);
        if (open && messageId(open) === id) drawDetail();
      });
    }
    drawDetail();
  }

  function closeMessage() {
    disposeMoreMenu();
    const id = open && messageId(open);
    open = null;
    listKey = "";
    sync();
    const row = Array.from(listBody.children).find(
      (el) => (el as HTMLElement).dataset.messageId === id,
    ) as HTMLElement | undefined;
    (
      row ??
      listBody.querySelector<HTMLElement>(".mail-row") ??
      (searchOpen ? field : searchBtn)
    ).focus();
  }

  async function act(
    m: MailMessage,
    kind: "read" | "flag" | "unflag" | "junk" | "ignore" | "vip",
  ) {
    // Shown at once; Outlook catches up.
    const id = messageId(m);
    const change = (list: MailMessage[] | null) =>
      list?.flatMap((x) => {
        if (messageId(x) !== id) return [x];
        if (kind === "junk" || kind === "ignore") return [];
        return [
          {
            ...x,
            unread: kind === "read" ? false : x.unread,
            flagged:
              kind === "flag" || kind === "vip"
                ? true
                : kind === "unflag"
                  ? false
                  : x.flagged,
          },
        ];
      }) ?? null;
    results = change(results);
    if (open && messageId(open) === id) {
      open =
        kind === "junk" || kind === "ignore"
          ? null
          : (change([open])?.[0] ?? null);
    }
    listKey = "";
    sync();
    await MailBridge.act(m, kind);
  }

  function row(m: MailMessage): HTMLElement {
    const r = h(
      "button",
      {
        class: m.unread ? "int-row mail-row unread" : "int-row mail-row",
        title: m.subject,
      },
      h("i", { class: m.unread ? "mail-dot on" : "mail-dot" }),
      h(
        "span",
        { class: "mail-row-copy" },
        h("span", { class: "int-name mail-name", text: senderName(m) }),
        h("span", { class: "int-sub mail-subject", text: m.subject }),
      ),
    );
    r.dataset.messageId = messageId(m);
    if (m.flagged) r.append(h("span", { class: "mail-flag", text: "⚑" }));
    r.append(h("span", { class: "int-ago", text: timeAgo(m.date) }));
    r.addEventListener("click", () => openMessage(m));
    return r;
  }

  function syncList(explicitFocusKey?: string) {
    const targetFocusKey = explicitFocusKey ?? pendingFocusKey;
    pendingFocusKey = null;
    const d = data();
    // As contas conectadas (`nativo`) têm as mesmas ações do MailCraft.
    const isMailCraft = (d.backend ?? "mailcraft") !== "outlook";
    const isNativo = d.backend === "nativo";
    const badgeUnread = effectiveMailUnread(
      d.unread,
      State.mailUnreadDismissedAt,
    );
    const list = displayed();
    const key = [
      language(),
      d.running,
      d.windows,
      d.backend,
      d.unread,
      badgeUnread,
      State.mailUnreadDismissedAt ?? "",
      d.error ?? "",
      searchOpen,
      filter,
      searching,
      searchFailed,
      results === null,
      d.shown,
      Math.floor(Date.now() / 60_000),
      ...list.map((m) => `${messageId(m)}|${m.unread}|${m.flagged}`),
    ].join("~");
    if (key === listKey) return;
    listKey = key;

    const activeBefore = document.activeElement as HTMLElement | null;
    const hadFocusInList = Boolean(
      activeBefore &&
        activeBefore !== document.body &&
        activeBefore !== listView &&
        listView.contains(activeBefore),
    );

    preserveFocusAroundRedraw(
      listView,
      () => {
        // The head: the unread count and the magnifier, or the search field.
        clear(head);
        clear(toolbar);
        tools.hidden = searchOpen;
        head.append(
          dot(MAIL_BLUE, 7),
          h("b", {
            text: isNativo
              ? "Caixa de entrada"
              : isMailCraft
                ? "MailCraft"
                : "Outlook (secundário)",
          }),
        );
        if (searchOpen) {
          head.append(field);
          if (searching) head.append(h("span", { class: "mail-spinner" }));
          head.append(closeSearch);
        } else {
          head.append(
            h("span", { class: "mail-inbox-label", text: t("Inbox") }),
          );
          // Mostra a contagem de avisos pendentes na Ilha + botão Limpar para silenciar o acumulado sem alterar a caixa.
          unreadTag.textContent =
            badgeUnread > 9999 ? "9999+" : String(badgeUnread);
          unreadTag.title = t("{badge} unread in the Island (inbox: {inbox})", {
            badge: badgeUnread,
            inbox: d.unread,
          });
          unreadTag.style.display = badgeUnread > 0 ? "" : "none";
          const clearUnreadLabel = t(
            "Clear unread notification from the Island",
          );
          const clearBtn =
            badgeUnread > 0
              ? h(
                  "button",
                  {
                    class: "mail-clear-btn",
                    title: clearUnreadLabel,
                    "aria-label": clearUnreadLabel,
                    "data-focus-key": "mail:clear-unread",
                    onclick: () => {
                      const hadFocus = document.activeElement === clearBtn;
                      if (hadFocus) pendingFocusKey = "mail:search-open";
                      State.dismissMailUnread(d.unread);
                      recordMailAlertAction("dispensou");
                      announce("Avisos de e-mail limpos na ilha.");
                      syncList(hadFocus ? "mail:search-open" : undefined);
                    },
                  },
                  svg(ICONS.bellSlash, 10, { stroke: 2 }),
                  h("span", { text: "Limpar" }),
                )
              : null;
          const summarizeBtn = h("button", {
            class: "link-btn accent",
            title: "Resumir caixa de entrada sem enviar nada",
            "data-focus-key": "mail:summarize",
            text: "Resumir",
            onclick: () => {
              summarizeBtn.disabled = true;
              summarizeBtn.textContent = "Resumindo…";
              void MailBridge.summarizeInbox(10)
                .then((res) => {
                  summarizeBtn.textContent = "Resumir";
                  summarizeBtn.disabled = false;
                  clear(listBody);
                  listBody.append(
                    h(
                      "div",
                      { class: "mail-summary-box" },
                      h("b", {
                        text: `Resumo da caixa (${res.count} lidas / ${res.unread} não lidas)`,
                      }),
                      scrollableRegion(
                        h("div", {
                          class: "mail-detail-text",
                          text: res.summary,
                        }),
                        "Resumo da caixa de entrada",
                      ),
                      h("button", {
                        class: "link-btn",
                        text: "Voltar à lista",
                        onclick: () => {
                          listKey = "";
                          syncList("mail:summarize");
                        },
                      }),
                    ),
                  );
                })
                .catch((err) => {
                  summarizeBtn.textContent = "Resumir";
                  summarizeBtn.disabled = false;
                  clear(listBody);
                  listBody.append(
                    h("div", {
                      class: "mail-empty",
                      text: userErrorText(
                        err,
                        "Não foi possível resumir os e-mails.",
                        {
                          context: "views.mail.summary",
                        },
                      ),
                    }),
                  );
                });
            },
          }) as HTMLButtonElement;
          const draftBtn = h("button", {
            class: "link-btn",
            title: "Preparar rascunho sem enviar",
            "data-focus-key": "mail:draft",
            text: "Rascunho",
            onclick: () => {
              const toField = labeledField({
                label: "Para",
                fieldClass: "mail-draft-field",
                labelClass: "mail-draft-label",
                idPrefix: "mail-draft-to",
                attrs: {
                  type: "text",
                  class: "mail-search-input",
                  placeholder: "Para (ex.: pessoa@exemplo.com)",
                },
              });
              const toInput = toField.control;
              const subjField = labeledField({
                label: "Assunto",
                fieldClass: "mail-draft-field",
                labelClass: "mail-draft-label",
                idPrefix: "mail-draft-subject",
                attrs: {
                  type: "text",
                  class: "mail-search-input",
                  placeholder: "Assunto",
                },
              });
              const subjInput = subjField.control;
              const bodyField = labeledField({
                tag: "textarea",
                label: "Texto do rascunho",
                fieldClass: "mail-draft-field",
                labelClass: "mail-draft-label",
                idPrefix: "mail-draft-body",
                attrs: {
                  class: "mail-search-input",
                  placeholder: "Texto do rascunho (nunca envia sozinho)",
                  rows: "3",
                },
              });
              const bodyInput = bodyField.control;
              const noteEl = h("div", { class: "mail-empty", text: "" });
              const saveBtn = h("button", {
                class: "link-btn accent",
                text: "Salvar rascunho (sem enviar)",
                onclick: () => {
                  saveBtn.disabled = true;
                  void MailBridge.prepareDraft({
                    to: toInput.value,
                    subject: subjInput.value,
                    body: bodyInput.value,
                  })
                    .then((res) => {
                      noteEl.textContent = res.note;
                      saveBtn.disabled = false;
                    })
                    .catch((err) => {
                      noteEl.textContent = userErrorText(
                        err,
                        "Não foi possível salvar o rascunho de e-mail.",
                        { context: "views.mail.draft" },
                      );
                      saveBtn.disabled = false;
                    });
                },
              }) as HTMLButtonElement;
              host.keyboard(true);
              clear(listBody);
              listBody.append(
                h(
                  "div",
                  { class: "mail-draft-box" },
                  toField.el,
                  subjField.el,
                  bodyField.el,
                  h(
                    "div",
                    { class: "mail-actions" },
                    saveBtn,
                    h("button", {
                      class: "link-btn dim",
                      text: "Cancelar",
                      onclick: () => {
                        host.keyboard(false);
                        listKey = "";
                        syncList("mail:draft");
                      },
                    }),
                  ),
                  noteEl,
                ),
              );
            },
          }) as HTMLButtonElement;
          const muteAlertsBtn = h("button", {
            type: "button",
            class: "link-btn dim",
            title: "Calar avisos de e-mail pessoal na ilha por 7 dias",
            "data-focus-key": "mail:mute-alerts",
            text: "Menos disso",
            onclick: () => {
              State.dismissMailUnread(d.unread);
              recordMailAlertAction("calou");
              announce("Avisos de e-mail silenciados por 7 dias.");
              syncList();
            },
          });
          head.append(unreadTag);
          if (clearBtn) head.append(clearBtn);
          toolbar.append(summarizeBtn, draftBtn, muteAlertsBtn);
          head.append(h("span", { class: "mail-spacer" }));
          if (searching) head.append(h("span", { class: "mail-spinner" }));
          head.append(searchBtn);
        }

        clear(filters);
        for (const f of MAIL_FILTERS) {
          filters.append(
            h("button", {
              type: "button",
              class:
                f === filter
                  ? "mail-chip hit-target on"
                  : "mail-chip hit-target",
              "data-focus-key": `mail:filter:${f}`,
              text: filterTitle(f),
              onclick: () => {
                filter = f;
                void runSearch();
              },
            }),
          );
        }
        filters.style.display = d.running ? "" : "none";

        clear(listBody);
        if (!isMailCraft && !d.windows) {
          listBody.append(
            h("div", {
              class: "mail-empty",
              text: t("Outlook is only reached on Windows."),
            }),
          );
        } else if (!d.running) {
          const msg = isNativo
            ? d.error?.trim() ||
              t("Connect your account in Hub → Mail → Connected accounts.")
            : isMailCraft
              ? d.error?.trim() || t("Connect MailCraft in Hub → Mail.")
              : t("Open Outlook (the classic one) to see your mail here.");
          listBody.append(h("div", { class: "mail-empty", text: msg }));
        } else if (searchFailed) {
          listBody.append(
            statusBanner({
              class: "mail-empty",
              text: "Não foi possível buscar os e-mails.",
              dedupeKey: "views:mail:search-failed",
            }),
            h("button", {
              class: "link-btn mail-retry",
              "data-focus-key": "mail:retry",
              text: "Tentar novamente",
              onclick: () => void runSearch(),
            }),
          );
        } else if (list.length === 0) {
          listBody.append(
            h("div", {
              class: "mail-empty",
              text: results !== null ? t("Nothing found") : t("No messages"),
            }),
          );
        } else {
          for (const m of list) listBody.append(row(m));
          if (
            results === null &&
            d.messages.length >= d.shown &&
            d.shown < d.maxShown
          ) {
            listBody.append(
              h("button", {
                class: "link-btn mail-more",
                "data-focus-key": "mail:load-more",
                text: t("Load more"),
                onclick: () => void MailBridge.more(),
              }),
            );
          }
        }

        if (hadFocusInList && targetFocusKey) {
          const target = listView.querySelector<HTMLElement>(
            `[data-focus-key="${targetFocusKey}"]`,
          );
          if (
            target &&
            !(target as HTMLButtonElement).disabled &&
            (!tools.contains(target) || !tools.hidden)
          ) {
            target.focus();
          }
        }
      },
      { fallback: () => (searchOpen ? field : searchBtn) },
    );
  }

  let detailDismissedKey: number | null = State.mailUnreadDismissedAt;
  let cleanupMoreMenu: (() => void) | null = null;

  function disposeMoreMenu() {
    cleanupMoreMenu?.();
    cleanupMoreMenu = null;
  }

  function drawDetail() {
    const focused = document.activeElement;
    const restoreFocus = focused && detailView.contains(focused);
    const focusedId = restoreFocus ? focused.id : "";
    const menuOpen = detailView.querySelector(".mail-more-menu.on") !== null;
    disposeMoreMenu();
    clear(detailView);
    const m = open;
    if (!m) return;
    const d = data();
    const badgeUnread = effectiveMailUnread(
      d.unread,
      State.mailUnreadDismissedAt,
    );
    detailDismissedKey = State.mailUnreadDismissedAt;
    const back = h(
      "button",
      {
        id: "mail-detail-back",
        class: "int-back mail-back",
        title: tl("Back"),
      },
      svg(ICONS.chevronLeft, 10, { stroke: 2.4 }),
    );
    back.addEventListener("click", closeMessage);
    const preview = previews.get(messageId(m));
    const text =
      preview === null
        ? t("Loading…")
        : preview === undefined
          ? "Não foi possível carregar o e-mail."
          : preview.text.trim() || " ";
    const isMc = m.storeId === "mailcraft" || m.storeId === "nativo";
    const actions = h("div", { class: "mail-actions" });
    const openError = liveBannerSlot({
      tag: "span",
      class: "mail-empty",
      politeness: "assertive",
    });
    actions.append(
      h("button", {
        id: "mail-detail-open",
        class: "link-btn accent",
        text:
          m.storeId === "nativo"
            ? "Abrir no navegador"
            : isMc
              ? "Abrir no MailCraft"
              : t("Open in Outlook"),
        onclick: () => {
          openError.clear();
          openError.el.remove();
          void MailBridge.openChecked(m).catch(() => {
            openError.show("Não foi possível abrir a mensagem no aplicativo.", {
              force: true,
            });
            actions.append(openError.el);
          });
        },
      }),
    );
    actions.append(
      h("button", {
        id: "mail-detail-reply",
        class: "link-btn",
        text: isMc ? "Rascunho (sem enviar)" : t("Reply"),
        title: isMc ? "Preparar rascunho de resposta (sem enviar)" : t("Reply"),
        onclick: () => void MailBridge.open(m, true),
      }),
    );
    if (m.unread)
      actions.append(
        h("button", {
          id: "mail-detail-read",
          class: "link-btn dim",
          text: t("Mark as read"),
          onclick: () => void act(m, "read"),
        }),
      );
    actions.append(
      h("button", {
        id: "mail-detail-important",
        class: "link-btn amber",
        text: m.flagged ? t("Not important") : t("Important"),
        onclick: () => void act(m, m.flagged ? "unflag" : "flag"),
      }),
    );
    if (!isMc) {
      actions.append(
        h("button", {
          id: "mail-detail-junk",
          class: "link-btn dim",
          text: t("Junk"),
          onclick: () => void act(m, "junk"),
        }),
      );
      // ⋯: Always important (VIP), Always ignore this sender.
      const more = h("div", {
        id: "mail-detail-more-menu",
        class: "mail-more-menu",
        role: "menu",
        "aria-label": tl("More actions"),
      });
      const dots = iconButton(tl("More actions"), {
        id: "mail-detail-more",
        class: "link-btn dim mail-dots",
        title: tl("More actions"),
        text: "⋯",
      });
      const moreMenu = wirePopupMenu({
        trigger: dots,
        menu: more,
        id: "mail-detail-more-menu",
        onOpen: () => more.classList.add("on"),
        onClose: () => more.classList.remove("on"),
      });
      cleanupMoreMenu = () => moreMenu.destroy();
      more.append(
        h("button", {
          type: "button",
          id: "mail-detail-vip",
          text: t("Always important (VIP)"),
          onclick: () => {
            moreMenu.close(false);
            void act(m, "vip");
          },
        }),
        h("button", {
          type: "button",
          id: "mail-detail-ignore",
          text: t("Always ignore this sender"),
          onclick: () => {
            moreMenu.close(false);
            void act(m, "ignore");
          },
        }),
      );
      moreMenu.syncItems(0);
      if (menuOpen) moreMenu.open({ focus: !restoreFocus });
      actions.append(h("span", { class: "mail-dots-wrap" }, dots, more));
    }
    const clearDetailLabel = t("Clear unread notification from the Island");
    const clearDetailBtn =
      badgeUnread > 0
        ? h(
            "button",
            {
              id: "mail-detail-clear",
              class: "mail-clear-btn detail",
              title: clearDetailLabel,
              "aria-label": clearDetailLabel,
              onclick: () => {
                State.dismissMailUnread(d.unread);
                recordMailAlertAction("dispensou");
                announce("Avisos de e-mail limpos na ilha.");
                drawDetail();
              },
            },
            svg(ICONS.bellSlash, 9.5, { stroke: 2 }),
            h("span", {
              text: `Limpar ${badgeUnread > 999 ? "999+" : badgeUnread}`,
            }),
          )
        : null;
    const headChildren: Node[] = [
      back,
      h("i", { class: m.unread ? "mail-dot on" : "mail-dot" }),
      h("b", { class: "mail-from", text: senderName(m), title: m.address }),
      h("span", { class: "mail-spacer" }),
    ];
    if (clearDetailBtn) headChildren.push(clearDetailBtn);
    headChildren.push(h("span", { class: "int-ago", text: timeAgo(m.date) }));
    const subject = h("div", {
      class: "mail-detail-subject",
      tabindex: "-1",
      role: "heading",
      "aria-level": "2",
      text: m.subject || "Sem assunto",
    });
    const body = scrollableRegion(
      h(
        "div",
        { class: "mail-detail-text" },
        preview
          ? h("div", { text })
          : statusBanner({
              text,
              dedupeKey: `views:mail:preview:${m.entryId}`,
            }),
      ),
      m.subject || "Corpo do e-mail",
    );
    // Um código de verificação na prévia do e-mail: um clique copia.
    const copiar = preview
      ? botaoCopiarCodigo(preview.text, m.subject || "")
      : null;
    if (copiar) body.append(copiar);
    if (preview === undefined) {
      body.append(
        h("button", {
          id: "mail-detail-retry",
          class: "link-btn mail-retry",
          text: "Tentar novamente",
          onclick: () => loadPreview(m),
        }),
      );
    }
    detailView.append(
      h("div", { class: "mail-detail-head" }, ...headChildren),
      subject,
      body,
      actions,
    );
    if (restoreFocus) {
      const replacement = focusedId
        ? detailView.querySelector<HTMLElement>(`#${focusedId}`)
        : null;
      (replacement ?? subject).focus();
    }
  }

  function sync() {
    el.classList.toggle("detail-open", open !== null);
    const currentOpen = open;
    if (!currentOpen) disposeMoreMenu();
    if (currentOpen) {
      // The open message, kept up to date when a refresh changes it.
      const fresh = displayed().find(
        (x) => messageId(x) === messageId(currentOpen),
      );
      if (
        (fresh &&
          (fresh.unread !== currentOpen.unread ||
            fresh.flagged !== currentOpen.flagged)) ||
        detailDismissedKey !== State.mailUnreadDismissedAt
      ) {
        if (fresh) open = fresh;
        drawDetail();
      }
    }
    syncList();
    // Opening the card reads Outlook again (at most every 15 s).
    if (
      State.focusTask?.id === MAIL_ID &&
      State.mode === "expanded" &&
      Date.now() - refreshed > 15_000
    ) {
      refreshed = Date.now();
      void MailBridge.refresh();
    }
  }

  // Leaving the card gives the keyboard back.
  State.subscribe(() => {
    if (!searchOpen) return;
    if (
      State.mode !== "expanded" ||
      State.view !== "overview" ||
      State.focusTask?.id !== MAIL_ID
    )
      setSearch(false);
  });

  return { el, sync };
}
