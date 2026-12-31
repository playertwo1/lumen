// E-mail pessoal (MailCraft principal + Outlook clássico secundário):
// leitura, resumo da caixa e preparo de rascunhos sem envio automático, além
// de regras, palavras proibidas, VIPs e diário de triagem.

import { IS_TAURI } from "../../core/bridge";
import {
  alertBanner,
  announce,
  fieldErrorSlot,
  type LiveBannerSlot,
  liveBannerSlot,
  statusBanner,
} from "../../core/live-region";
import {
  CATEGORY_ORDER,
  type ClassifiedMail,
  fieldTitle,
  journalLine,
  MAIL_FIELDS,
  type MailAction,
  type MailBackend,
  MailBridge,
  type MailCategory,
  type MailContasEstado,
  type MailCraftConfig,
  type MailCraftMode,
  type MailCraftStatus,
  type MailField,
  type MailRule,
  type MailRuleProposal,
  type MailSettings,
  type NewsletterCapability,
  type NewsletterSender,
  type NewsletterUndo,
  nameOf,
  reasonLine,
  ruleLine,
  ruleName,
  type TriageView,
  type UnsubscribeOutcome,
} from "../../core/mail";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { formatUserError, userErrorText } from "../../core/user-error";
import { LUMEN_WINDOWS, t } from "../../i18n/runtime";
import { redrawPreservingFocus, wirePopupMenu } from "../../views/a11y";
import {
  type ArmedActionButtonHandle,
  armedActionButton,
  clear,
  describeControl,
  disclosureButton,
  h,
  scrollableRegion,
  setExpanded,
} from "../../views/dom";
import { type Inline, parseInline, parseMarkdown } from "../../views/markdown";
import type { HubContext, PageId } from "../shell";
import {
  button,
  card,
  contextualLabel,
  divider,
  emptyState,
  errorState,
  icon,
  iconButton,
  label,
  loadingState,
  row,
  select,
  statusBadge,
  textInput,
  toggle,
} from "../ui";

const EMPTY: TriageView = {
  settings: {
    autoSort: false,
    autoSortSince: null,
    banned: [],
    vip: [],
    rules: [],
  },
  journal: [],
  sent: [],
  today: { sorted: 0, junk: 0, important: 0 },
  windows: true,
  outlookOpen: false,
};

const lang = () =>
  document.documentElement.lang || (LUMEN_WINDOWS ? "pt-BR" : undefined);

async function loadTriageOrRenderError(
  page: HTMLElement,
  ctx: HubContext,
  pageId: PageId,
  title: string,
  subtitle: string,
): Promise<TriageView | null> {
  if (!IS_TAURI) return EMPTY;
  try {
    return (await MailBridge.triageOrThrow()) ?? EMPTY;
  } catch (err) {
    page.append(
      ctx.hero(pageId, title, subtitle, [], true),
      errorState(
        "Não foi possível carregar o e-mail",
        userErrorText(err, "Não foi possível carregar os dados de e-mail.", {
          context: `hub.mail.${pageId}`,
        }),
        () => ctx.navigate(pageId),
      ),
    );
    return null;
  }
}

function save(settings: MailSettings) {
  void MailBridge.setTriage(settings);
}

function input(
  placeholder: string,
  onEnter?: () => void,
  ariaLabel?: string,
): HTMLInputElement {
  const el = h("input", {
    class: "hub-input",
    placeholder,
    "aria-label": ariaLabel ?? placeholder,
  }) as HTMLInputElement;
  if (onEnter)
    el.addEventListener("keydown", (e) => e.key === "Enter" && onEnter());
  return el;
}

function time(ms: number, withDay = false): string {
  try {
    return new Intl.DateTimeFormat(
      lang(),
      withDay
        ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
        : { hour: "2-digit", minute: "2-digit" },
    ).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleTimeString();
  }
}

/** Aviso discreto quando a triagem automática do Outlook clássico está desligada. */
function autoSortHint(
  view: TriageView,
  redraw: () => void,
): HTMLElement | null {
  // No MailCraft estas listas valem sempre, na triagem da Visão geral.
  if (view.settings.autoSort || view.backend !== "outlook") return null;
  return statusBanner(
    { class: "mail-autosort-banner", silent: true },
    h("span", {
      text: t(
        "Automatic sorting is off: these settings do nothing until it is on.",
      ),
    }),
    button(
      t("Turn on"),
      () => {
        save({ ...view.settings, autoSort: true });
        window.setTimeout(redraw, 300);
      },
      "primary",
      true,
    ),
  );
}

function appendSummaryInline(into: HTMLElement, nodes: Inline[]) {
  for (const node of nodes) {
    switch (node.kind) {
      case "text":
        into.append(document.createTextNode(node.text));
        break;
      case "code":
        into.append(
          h("code", { class: "mail-summary-inline-code", text: node.text }),
        );
        break;
      case "strong": {
        const el = h("strong");
        appendSummaryInline(el, node.children);
        into.append(el);
        break;
      }
      case "em": {
        const el = h("em");
        appendSummaryInline(el, node.children);
        into.append(el);
        break;
      }
      case "link":
        // E-mails externos nunca viram links clicáveis dentro do resumo do Lumen.
        appendSummaryInline(into, node.children);
        break;
    }
  }
}

/** Renderiza o Markdown do resumo em blocos ordenados (títulos, parágrafos e listas) usando nós DOM seguros. */
export function renderSummaryBody(
  target: HTMLElement,
  summary: string,
  warnings: string[] = [],
) {
  // focus-guard: allow (resumo somente leitura sem controles interativos)
  clear(target);
  const normalized = summary
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^(\s*)[•–—]\s+/, "$1- "))
    .join("\n");

  const blocks = parseMarkdown(normalized);
  let activeList: HTMLUListElement | HTMLOListElement | null = null;
  let activeOrdered = false;

  const flushList = () => {
    if (activeList) {
      target.append(activeList);
      activeList = null;
    }
  };

  for (const block of blocks) {
    if (block.kind === "item") {
      const isOrdered = block.prefix !== "•";
      if (!activeList || activeOrdered !== isOrdered) {
        flushList();
        activeOrdered = isOrdered;
        activeList = (
          isOrdered
            ? h("ol", { class: "mail-summary-list is-ordered" })
            : h("ul", { class: "mail-summary-list" })
        ) as HTMLUListElement | HTMLOListElement;
      }
      const li = h("li");
      if (block.indent > 0)
        li.style.marginInlineStart = `${Math.min(block.indent, 3) * 14}px`;
      appendSummaryInline(li, parseInline(block.text));
      activeList.append(li);
      continue;
    }

    flushList();
    switch (block.kind) {
      case "heading": {
        const tag = block.level <= 2 ? "h3" : "h4";
        const heading = h(tag, {
          class:
            block.level <= 2
              ? "mail-summary-heading"
              : "mail-summary-heading is-sub",
        });
        appendSummaryInline(heading, parseInline(block.text));
        target.append(heading);
        break;
      }
      case "paragraph": {
        const p = h("p", { class: "mail-summary-prose" });
        appendSummaryInline(p, parseInline(block.text));
        target.append(p);
        break;
      }
      case "code":
        target.append(
          scrollableRegion(
            h(
              "pre",
              { class: "mail-summary-code" },
              h("code", { text: block.code }),
            ),
            "Trecho de código",
          ),
        );
        break;
      case "quote": {
        const q = h("blockquote", { class: "mail-summary-quote" });
        appendSummaryInline(q, parseInline(block.text));
        target.append(q);
        break;
      }
      case "rule":
        target.append(h("hr", { class: "mail-summary-rule" }));
        break;
    }
  }
  flushList();

  for (const w of warnings) {
    target.append(h("p", { class: "mail-summary-warning", text: w }));
  }
}

/** Atualiza a barra estruturada de leitura da conexão MailCraft. */
function setConnectionReadout(
  badge: HTMLElement,
  readout: LiveBannerSlot,
  tone: "idle" | "busy" | "ok" | "err",
  badgeText: string,
  message: string,
  endpoint?: string,
) {
  badge.className =
    tone === "ok" || tone === "err"
      ? `mail-conn-pill ${tone}`
      : "mail-conn-pill";
  badge.textContent = badgeText;
  readout.el.className =
    tone === "ok" || tone === "err"
      ? `mail-status-readout ${tone}`
      : "mail-status-readout";
  readout.el.setAttribute("role", tone === "err" ? "alert" : "status");
  // focus-guard: allow (leitura de status somente texto sem controles interativos)
  clear(readout.el);
  readout.el.append(
    h("span", { class: "mail-status-dot", "aria-hidden": "true" }),
  );
  const body = h("span", { class: "mail-status-copy" });
  if (endpoint) {
    body.append(
      h("code", { class: "mail-mono-code", text: endpoint }),
      h("span", { text: ` — ${message}` }),
    );
  } else {
    body.append(h("span", { text: message }));
  }
  readout.el.append(body);
  if (tone !== "idle") {
    announce(endpoint ? `${endpoint} — ${message}` : message, {
      politeness: tone === "err" ? "assertive" : "polite",
    });
  }
}

/** Atalho de navegação lateral discreto para as páginas secundárias de triagem. */
function triageAside(
  ctx: HubContext,
  current: "mailRules" | "mailBanned" | "mailVIP",
  view: TriageView,
): HTMLElement {
  const stepLink = (id: PageId, order: string, title: string, desc: string) => {
    const isCurrent = id === current;
    const cls = isCurrent
      ? "mail-precedence-item current"
      : "mail-precedence-item";
    const btn = h(
      "button",
      {
        type: "button",
        class: cls,
        onclick: () => ctx.navigate(id),
        ...(isCurrent ? { "aria-current": "page" } : {}),
      },
      h("span", { class: "mail-precedence-step", text: order }),
      h(
        "span",
        { class: "mail-precedence-text" },
        h("span", { class: "mail-precedence-title", text: title }),
        h("span", { class: "mail-precedence-desc", text: desc }),
      ),
    );
    return btn;
  };

  const activeRules = view.settings.rules.filter((r) => r.enabled).length;
  const onMailCraft = view.backend !== "outlook";
  const statusLabel =
    view.backend === "mailcraft"
      ? "Usadas na triagem do MailCraft"
      : onMailCraft
        ? "Usadas na triagem das contas conectadas"
        : view.settings.autoSort
          ? "Triagem automática ligada"
          : "Triagem automática desligada";
  const statusTone =
    onMailCraft || view.settings.autoSort
      ? "mail-aside-state ok"
      : "mail-aside-state";

  const guide = card(
    h(
      "div",
      { class: "mail-section-head" },
      h("h2", { class: "mail-section-title", text: "Ordem de prioridade" }),
    ),
    h("div", {
      class: "mail-section-sub",
      text: "Na triagem, o Lumen avalia cada e-mail nesta sequência, sem apagar mensagens:",
    }),
    h(
      "div",
      { class: "mail-precedence-list" },
      stepLink(
        "mailVIP",
        "1º",
        "Remetentes VIP",
        `${view.settings.vip.length} ${view.settings.vip.length === 1 ? "item" : "itens"} · sempre importantes`,
      ),
      stepLink(
        "mailBanned",
        "2º",
        "Palavras proibidas",
        `${view.settings.banned.length} ${view.settings.banned.length === 1 ? "item" : "itens"} · vão para o lixo`,
      ),
      stepLink(
        "mailRules",
        "3º",
        "Regras personalizadas",
        `${activeRules}/${view.settings.rules.length} ativas · primeira que casar vence`,
      ),
    ),
    divider(),
    h(
      "div",
      { class: "mail-aside-foot" },
      h("span", { class: statusTone, text: statusLabel }),
      button("Abrir visão geral", () => ctx.navigate("mailOverview"), "", true),
    ),
  );
  guide.classList.add("mail-card");
  guide.classList.add("mail-aside-card");
  return guide;
}

// ── Triagem do MailCraft ─────────────────────────────────────────────────────

const LOW_SIGNAL_CATEGORIES = new Set<MailCategory>(["promocao", "spam"]);

/** Os números do topo filtram a lista: "Todas" mostra tudo, os outros focam um recorte. */
type TriageFilter = "importantes" | "apagar" | "promo";
const TRIAGE_FILTERS: {
  id: TriageFilter;
  caption: string;
  tone: "accent" | "warn" | "neutral";
  has: (i: ClassifiedMail) => boolean;
}[] = [
  {
    id: "importantes",
    caption: "prioritários",
    tone: "accent",
    has: (i) => ["conta", "assinatura", "importante"].includes(i.category),
  },
  {
    id: "apagar",
    caption: "recomendo apagar",
    tone: "warn",
    has: (i) => i.recommend === "apagar",
  },
  {
    id: "promo",
    caption: "promoções e spam",
    tone: "neutral",
    has: (i) => i.category === "promocao" || i.category === "spam",
  },
];

/** Some com a linha: desliza e fecha a altura, para a lista não pular. */
function leaveRow(row: HTMLElement, done: () => void) {
  if (typeof row.animate !== "function") return done();
  const reduced = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const h0 = row.getBoundingClientRect().height;
  const anim = reduced
    ? row.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 120,
        easing: "ease-out",
      })
    : row.animate(
        [
          {
            opacity: 1,
            transform: "translateX(0)",
            height: `${h0}px`,
            offset: 0,
          },
          {
            opacity: 0,
            transform: "translateX(14px)",
            height: `${h0}px`,
            offset: 0.55,
          },
          {
            opacity: 0,
            transform: "translateX(14px)",
            height: "0px",
            paddingTop: "0px",
            paddingBottom: "0px",
          },
        ],
        { duration: 280, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
  anim.onfinish = done;
  anim.oncancel = done;
}

type TriageCardOptions = {
  backend?: MailBackend;
  onReply?: (item: ClassifiedMail) => void;
};

/** Lê a caixa do MailCraft, separa contas, renovações, importantes, compras, notificações, promoções e spam e recomenda o que apagar. */
function mailCraftTriageCard(
  initial: ClassifiedMail[],
  opts: TriageCardOptions = {},
): HTMLElement {
  const stats = h("div", {
    class: "mail-stats mail-triage-filters",
    role: "group",
    "aria-label": "Filtrar a triagem",
  });
  const filterNote = liveBannerSlot({
    class: "mail-filter-note",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  const list = h("div", { class: "mail-triage-results" });
  const shortcutHints = h(
    "div",
    {
      class: "mail-shortcut-hints is-empty",
      role: "group",
      "aria-label": "Atalhos de teclado da triagem",
    },
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "j" }),
      "/",
      h("kbd", { text: "k" }),
      " navegar",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "e" }),
      " arquivar",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "d (2x)" }),
      " excluir",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "s" }),
      " importante",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "r" }),
      " responder",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "o" }),
      " abrir",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "u" }),
      " lida",
    ),
    h(
      "span",
      { class: "mail-shortcut-item" },
      h("kbd", { text: "z" }),
      " desfazer",
    ),
  );
  const status = liveBannerSlot({
    class: "mail-status-line",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  let items = initial.slice();
  let running = false;
  let triageError: string | null = null;
  let filter: TriageFilter | null = null;
  const collapsedGroups = new Set<MailCategory>(["promocao", "spam"]);
  let rows = new Map<ClassifiedMail, HTMLElement>();
  type VisibleRowEntry = {
    key: string;
    item: ClassifiedMail;
    row: HTMLElement;
    deleteHandle: ArmedActionButtonHandle;
    runArchive: (viaKeyboard?: boolean) => void;
    runDelete: (viaKeyboard?: boolean) => void;
    runToggleFlag: () => void;
    runReply: () => void;
    runOpen: () => void;
    runMarkRead: () => void;
  };
  let visibleRows: VisibleRowEntry[] = [];
  let cursorKey: string | null = null;
  let armedDeleteKey: string | null = null;
  let armedDeleteTimer: ReturnType<typeof setTimeout> | null = null;
  let activeUndo: { btn: HTMLButtonElement; run: () => void } | null = null;
  const messageKey = (item: ClassifiedMail) =>
    `${item.message.storeId}/${item.message.entryId}`;
  const clearArmedDelete = (optsClear: { announceCancel?: boolean } = {}) => {
    if (armedDeleteTimer !== null) {
      clearTimeout(armedDeleteTimer);
      armedDeleteTimer = null;
    }
    if (armedDeleteKey !== null) {
      const armedEntry = visibleRows.find((v) => v.key === armedDeleteKey);
      if (armedEntry) {
        armedEntry.row.classList.remove("is-delete-armed");
        armedEntry.deleteHandle.disarm();
      }
      armedDeleteKey = null;
      if (optsClear.announceCancel) {
        status.show("Exclusão cancelada.", {
          class: "mail-status-line",
          politeness: "polite",
          force: true,
        });
      }
    }
  };
  const armKeyboardDelete = (entry: VisibleRowEntry, keyPressed: string) => {
    clearArmedDelete();
    armedDeleteKey = entry.key;
    entry.row.classList.add("is-delete-armed");
    entry.deleteHandle.arm();
    const timer = setTimeout(() => {
      clearArmedDelete({ announceCancel: true });
    }, 4000);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref: () => void }).unref();
    }
    armedDeleteTimer = timer;
    const keyHint = keyPressed === "#" ? "#" : "d";
    status.show(
      `Pressione ${keyHint} novamente para excluir '${entry.item.message.subject}' (Esc cancela).`,
      {
        class: "mail-status-line err",
        politeness: "assertive",
        force: true,
      },
    );
  };
  const syncCursor = (focusRow = false) => {
    if (visibleRows.length === 0) {
      cursorKey = null;
      return;
    }
    const idx = cursorKey
      ? visibleRows.findIndex((v) => v.key === cursorKey)
      : -1;
    if (idx < 0) {
      cursorKey = null;
    }
    for (let i = 0; i < visibleRows.length; i++) {
      const entry = visibleRows[i];
      const active = idx >= 0 && i === idx;
      const tabbable = idx >= 0 ? i === idx : i === 0;
      entry.row.classList.toggle("is-cursor", active);
      entry.row.setAttribute("tabindex", tabbable ? "0" : "-1");
      if (active) entry.row.setAttribute("data-cursor", "true");
      else entry.row.removeAttribute("data-cursor");
    }
    if (focusRow && idx >= 0) {
      const targetRow = visibleRows[idx].row;
      targetRow.focus();
      scrollIntoViewRespectingMotion(targetRow, { block: "nearest" });
    }
  };
  let closeOpenMenu: (() => void) | null = null;
  let rowMenuSeq = 0;

  // A explicação inteira antes da primeira triagem; depois, uma linha e "Saiba mais".
  const INTRO_FULL =
    "O Lumen analisa toda a caixa de entrada (até 200 mensagens), separa contas, renovações, importantes, compras, notificações, promoções e spam, e recomenda o que apagar. Nada sai sem o seu clique (vai para Excluídos ou Spam) e nada é enviado.";
  const INTRO_SHORT =
    "Só recomenda: nada sai da caixa sem o seu clique, e tudo vai para Excluídos ou Spam.";
  const introText = h("span", { text: INTRO_FULL });
  const introMore = h("button", {
    class: "mail-filter-clear mail-intro-more",
    type: "button",
    text: "Saiba mais",
  });
  const intro = h(
    "div",
    { class: "mail-section-sub mail-triage-intro" },
    introText,
    introMore,
  );
  let introOpen = false;
  const syncIntro = () => {
    const short = items.length > 0 && !introOpen;
    introText.textContent = short ? INTRO_SHORT : INTRO_FULL;
    introMore.textContent = introOpen ? "Menos" : "Saiba mais";
    introMore.classList.toggle("is-empty", items.length === 0);
    introMore.setAttribute("aria-expanded", String(introOpen));
  };
  introMore.addEventListener("click", () => {
    introOpen = !introOpen;
    syncIntro();
  });
  let bulkBusy = false;

  /** O MailCraft está aberto sem `--control`: oferece reiniciá-lo com o canal (um clique do usuário). */
  const showError = (err: unknown) => {
    const formatted = formatUserError(
      err,
      "Não foi possível concluir a ação de e-mail.",
      { context: "hub.mail.triage" },
    );
    if (!formatted.detail.includes("--control")) {
      status.show(formatted.text, {
        class: "mail-status-line err",
        politeness: "assertive",
        force: true,
      });
      return;
    }
    const text = formatted.text;
    const fix = button(
      "Reiniciar MailCraft com controle",
      () => {
        fix.disabled = true;
        fix.textContent = "Reiniciando…";
        void MailBridge.restartMailCraft()
          .then((msg) => {
            status.show(`${msg} Clique em Fazer triagem de novo.`, {
              class: "mail-status-line ok",
              politeness: "polite",
              force: true,
            });
          })
          .catch(showError);
      },
      "primary",
      true,
    );
    status.show(text, {
      class: "mail-status-line err",
      politeness: "assertive",
      force: true,
      children: [" ", fix],
    });
  };

  /** `confirm`: o primeiro clique arma a confirmação, o segundo executa. `removeRow`: some com a linha. */
  const actionButtonHandle = (
    text: string,
    run: () => Promise<void>,
    optsBtn: {
      confirm?: string;
      removeRow?: () => void;
      kind?: "" | "danger";
      label?: string;
      descriptionContainer?: Element | null;
    } = {},
  ): ArmedActionButtonHandle => {
    const cls = ["hub-btn", optsBtn.kind ?? "", "small"]
      .filter(Boolean)
      .join(" ");
    return armedActionButton({
      idleText: text,
      armedText: optsBtn.confirm,
      description: optsBtn.label,
      descriptionContainer: optsBtn.descriptionContainer,
      idPrefix: "mail-action-desc",
      attrs: { class: cls },
      onConfirm: run,
      onSuccess: (btn) => {
        if (optsBtn.removeRow) optsBtn.removeRow();
        else btn.remove();
      },
      onError: (err) => showError(err),
    });
  };
  const actionButton = (
    text: string,
    run: () => Promise<void>,
    optsBtn: {
      confirm?: string;
      removeRow?: () => void;
      kind?: "" | "danger";
      label?: string;
      descriptionContainer?: Element | null;
    } = {},
  ) => actionButtonHandle(text, run, optsBtn).el;

  /** Depois de Apagar/Spam/Arquivar, no lugar da linha: "Desfazer" devolve a mensagem para a Entrada e para a lista. */
  const undoStrip = (
    item: ClassifiedMail,
    at: number,
    where: "Excluídos" | "Spam" | "Arquivo",
  ) => {
    const undo = h("button", {
      class: "mail-filter-clear mail-undo",
      type: "button",
      text: "Desfazer",
      title: "Desfazer (z)",
    }) as HTMLButtonElement;
    undo.setAttribute(
      "aria-label",
      `Desfazer: voltar para a Entrada: ${item.message.subject}`,
    );
    const runUndo = () => {
      if (undo.disabled) return;
      if (activeUndo?.btn === undo) activeUndo = null;
      undo.disabled = true;
      undo.textContent = "Desfazendo…";
      void MailBridge.actChecked(
        item.message,
        where === "Spam"
          ? "unjunk"
          : where === "Arquivo"
            ? "unarchive"
            : "undelete",
      )
        .then(() => {
          items.splice(Math.min(at, items.length), 0, item);
          drawStats();
          drawList();
          status.show("De volta à Entrada.", {
            class: "mail-status-line ok",
            politeness: "polite",
            force: true,
          });
        })
        .catch((err) => {
          undo.disabled = false;
          undo.textContent = "Desfazer";
          if (list.contains(undo)) activeUndo = undoEntry;
          showError(err);
        });
    };
    const undoEntry = { btn: undo, run: runUndo };
    activeUndo = undoEntry;
    undo.addEventListener("click", runUndo);
    const movedText = `${item.message.senderName || item.message.address} · movida para ${where}`;
    const undoRow = statusBanner(
      { class: "mail-undo-row", silent: true },
      h("span", {
        class: "mail-undo-text",
        text: movedText,
      }),
      undo,
    );
    announce(movedText, { politeness: "polite" });
    return undoRow;
  };

  const setFilter = (next: TriageFilter | null) => {
    filter = next;
    drawStats();
    drawList();
  };

  /** Uma mensagem por vez, na ordem da lista; permite cancelar antes da próxima e mantém o desfazer do que já foi movido. */
  const bulkDelete = async (
    targets: ClassifiedMail[],
    btn: HTMLButtonElement,
  ) => {
    closeOpenMenu?.();
    bulkBusy = true;
    let cancelled = false;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.classList.remove("is-armed");
    const cancelBtn = button(
      "Cancelar",
      () => {
        cancelled = true;
        cancelBtn.disabled = true;
        cancelBtn.textContent = "Cancelando…";
      },
      "",
      true,
    );
    if (typeof btn.after === "function") btn.after(cancelBtn);
    else btn.parentElement?.append(cancelBtn);

    const done: { item: ClassifiedMail; at: number }[] = [];
    let failure: unknown = null;
    for (const item of targets) {
      if (cancelled) break;
      btn.textContent = `Apagando ${done.length + 1} de ${targets.length}…`;
      try {
        await MailBridge.actChecked(item.message, "delete");
        done.push({ item, at: items.indexOf(item) });
        const row = rows.get(item);
        if (row) leaveRow(row, () => row.remove());
      } catch (err) {
        failure = err;
        break;
      }
    }
    cancelBtn.remove();
    if (done.length > 0 && rows.size > 0) {
      await new Promise((r) => window.setTimeout(r, 300));
    }
    items = items.filter((i) => !done.some((d) => d.item === i));
    bulkBusy = false;
    drawStats();
    drawList();
    if (done.length > 0) {
      const strip = bulkUndoStrip(done);
      list.prepend(strip);
      (strip.querySelector(".mail-undo") as HTMLButtonElement | null)?.focus();
    }
    if (cancelled) {
      status.show(
        `Limpeza interrompida após ${done.length} de ${targets.length}.`,
        { class: "mail-status-line", politeness: "polite", force: true },
      );
    } else if (failure) {
      showError(failure);
    }
  };

  /** "Apagar os N" / "Limpar grupo (N)": um clique arma, o segundo move o conjunto para Excluídos. */
  const makeBulkButton = (
    targets: ClassifiedMail[],
    idleText: string,
    armedText: string,
    description: string,
    extraClass: string,
    descriptionContainer?: Element | null,
  ): ArmedActionButtonHandle =>
    armedActionButton({
      idleText,
      armedText,
      description,
      descriptionContainer,
      idPrefix: "mail-bulk-desc",
      attrs: { class: `hub-btn danger small ${extraClass}` },
      isBusy: () => bulkBusy,
      manageBusy: false,
      onConfirm: (btn) => {
        void bulkDelete(targets, btn);
      },
    });

  /** Desfaz o lote: devolve para a Entrada, uma por vez, e as linhas voltam ao lugar. */
  const bulkUndoStrip = (done: { item: ClassifiedMail; at: number }[]) => {
    const undo = h("button", {
      class: "mail-filter-clear mail-undo",
      type: "button",
      text: "Desfazer",
    });
    undo.setAttribute(
      "aria-label",
      `Desfazer: voltar as ${done.length} mensagens para a Entrada`,
    );
    undo.addEventListener("click", async () => {
      undo.disabled = true;
      const back: typeof done = [];
      for (const d of done) {
        undo.textContent = `Voltando ${back.length + 1} de ${done.length}…`;
        try {
          await MailBridge.actChecked(d.item.message, "undelete");
          back.push(d);
        } catch (err) {
          showError(err);
          break;
        }
      }
      for (const d of [...back].sort((a, b) => a.at - b.at))
        items.splice(Math.min(d.at, items.length), 0, d.item);
      drawStats();
      drawList();
      if (back.length === done.length) {
        status.show(
          `${back.length} ${back.length === 1 ? "mensagem" : "mensagens"} de volta à Entrada.`,
          { class: "mail-status-line ok", politeness: "polite", force: true },
        );
      }
    });
    const n = done.length;
    const bulkText = `${n} ${n === 1 ? "mensagem movida" : "mensagens movidas"} para Excluídos`;
    const bulkRow = statusBanner(
      { class: "mail-undo-row", silent: true },
      h("span", {
        class: "mail-undo-text",
        text: bulkText,
      }),
      undo,
    );
    announce(bulkText, { politeness: "polite" });
    return bulkRow;
  };

  const renderStats = () => {
    if (items.length === 0) {
      return;
    }

    const allOn = filter === null;
    const allTile = h(
      "button",
      {
        class: `mail-stat-tile mail-filter-tile${allOn ? " is-on" : ""}`,
        type: "button",
        "aria-pressed": String(allOn),
        "data-focus-key": "mail-triage-filter-all",
      },
      h("span", { class: "mail-stat", text: String(items.length) }),
      " ",
      h(
        "span",
        { class: "mail-stat-label" },
        h("span", { class: "mail-stat-dot", "aria-hidden": "true" }),
        h("span", { text: "todas" }),
      ),
    );
    const allTileDesc = describeControl(
      allTile,
      "todas as mensagens",
      null,
      "mail-stat-desc",
    );
    allTile.addEventListener("click", () => setFilter(null));
    stats.append(allTile);

    for (const f of TRIAGE_FILTERS) {
      const on = filter === f.id;
      const count = items.filter(f.has).length;
      const tile = h(
        "button",
        {
          class: `mail-stat-tile mail-filter-tile${on ? " is-on" : ""}`,
          type: "button",
          "aria-pressed": String(on),
          "data-focus-key": `mail-triage-filter-${f.id}`,
        },
        h("span", { class: "mail-stat", text: String(count) }),
        " ",
        h(
          "span",
          { class: "mail-stat-label" },
          h("span", {
            class: `mail-stat-dot ${f.tone}`,
            "aria-hidden": "true",
          }),
          h("span", { text: f.caption }),
        ),
      );
      tile.addEventListener("click", () => setFilter(on ? null : f.id));
      stats.append(tile);
    }
    stats.append(allTileDesc);

    const active = TRIAGE_FILTERS.find((f) => f.id === filter);
    if (active) {
      const clearBtn = h("button", {
        class: "mail-filter-clear",
        type: "button",
        text: "Mostrar tudo",
      });
      clearBtn.addEventListener("click", () => setFilter(null));
      const targets = items.filter(active.has);
      const extra: HTMLElement[] = [clearBtn];
      if (active.id === "apagar" && targets.length > 0) {
        const bulk = makeBulkButton(
          targets,
          `Apagar os ${targets.length}`,
          `Apagar ${targets.length}? Clique de novo`,
          `Apagar as ${targets.length} mensagens recomendadas (vão para Excluídos)`,
          "mail-bulk-delete",
        );
        extra.push(bulk.el);
        if (bulk.description) extra.push(bulk.description);
      }
      filterNote.show(
        `Só ${active.caption}: ${targets.length} de ${items.length}`,
        { children: extra },
      );
    } else {
      filterNote.clear();
    }
  };
  const drawStats = () => {
    syncIntro();
    filterNote.clear();
    redrawPreservingFocus(stats, renderStats);
  };

  const renderList = () => {
    clearArmedDelete();
    activeUndo = null;
    rows = new Map();
    visibleRows = [];
    shortcutHints.classList.toggle("is-empty", items.length === 0);
    if (running) {
      cursorKey = null;
      const loadingCard = loadingState(
        "Lendo e classificando mensagens da caixa de entrada…",
      );
      loadingCard.classList.add("hub-state-compact");
      list.append(loadingCard);
      return;
    }
    if (items.length === 0 && triageError) {
      cursorKey = null;
      const errCard = errorState(
        "Não foi possível fazer a triagem",
        triageError,
        () => runBtn.click(),
      );
      errCard.classList.add("hub-state-compact");
      list.append(errCard);
      return;
    }
    if (items.length === 0) {
      cursorKey = null;
      const emptyCard = emptyState(
        "Nenhuma mensagem triada",
        "Clique em Fazer triagem para o Lumen analisar as mensagens da caixa de entrada. Nada sai sem o seu clique.",
      );
      emptyCard.classList.add("hub-state-compact");
      list.append(emptyCard);
      return;
    }
    const active = TRIAGE_FILTERS.find((f) => f.id === filter);
    const shown = active ? items.filter(active.has) : items;
    if (shown.length === 0) {
      cursorKey = null;
      const emptyCard = emptyState(
        "Nada nesta seleção agora",
        "Escolha outro filtro para ver as mensagens classificadas.",
      );
      emptyCard.classList.add("hub-state-compact", "mail-triage-empty");
      list.append(emptyCard);
      return;
    }

    let rowIdx = 0;
    for (const [cat, title] of CATEGORY_ORDER) {
      const group = shown.filter((i) => i.category === cat);
      if (group.length === 0) continue;

      const isLowSignal = LOW_SIGNAL_CATEGORIES.has(cat);
      const canCollapse = filter === null && isLowSignal;
      const isCollapsed = canCollapse && collapsedGroups.has(cat);
      const unitText = (n: number) => (n === 1 ? " mensagem" : " mensagens");
      const titleEl = h("span", { class: "mail-section-title", text: title });
      const countEl = h("span", {
        class: "mail-chips-count",
        text: String(group.length),
      });
      const unitEl = h("span", {
        class: "sr-only",
        text: unitText(group.length),
      });
      let groupHeading: HTMLElement;
      if (canCollapse) {
        const groupToggle = h(
          "button",
          {
            type: "button",
            class: "mail-triage-group-toggle",
            "aria-expanded": String(!isCollapsed),
          },
          icon("chevronRight"),
          titleEl,
          " ",
          countEl,
          unitEl,
        );
        groupToggle.addEventListener("click", () => {
          if (filter !== null) return;
          if (collapsedGroups.has(cat)) collapsedGroups.delete(cat);
          else collapsedGroups.add(cat);
          drawList();
        });
        groupHeading = h(
          "h3",
          { class: "mail-triage-group-heading" },
          groupToggle,
        );
      } else {
        groupHeading = h(
          "h3",
          { class: "mail-triage-group-heading is-static" },
          titleEl,
          " ",
          countEl,
          unitEl,
        );
      }

      const groupHead = h(
        "div",
        { class: "mail-section-head mail-triage-group" },
        groupHeading,
      );
      let clearGroupBtn: ArmedActionButtonHandle | null = null;
      if (isLowSignal) {
        clearGroupBtn = makeBulkButton(
          group,
          `Limpar grupo (${group.length})`,
          `Apagar ${group.length}? Clique de novo`,
          `Mover todas as ${group.length} mensagens de ${title} para Excluídos`,
          "mail-group-clear",
          groupHead,
        );
        groupHead.append(clearGroupBtn.el);
      }

      let left = group.length;
      list.append(groupHead);

      if (isCollapsed) continue;

      for (const item of group) {
        const m = item.message;
        const key = messageKey(item);
        const row = h("div", {
          class: "hub-list-row mail-journal mail-triage-row",
          tabindex: "-1",
          "data-message-key": key,
        });
        rows.set(item, row);

        // A mensagem saiu da caixa (Apagar/Spam/Arquivar): some da lista, atualiza contador e exibe Desfazer com foco seguro.
        const gone =
          (
            where: "Excluídos" | "Spam" | "Arquivo",
            optsGone: { focusNextRow?: boolean } = {},
          ) =>
          () => {
            if (armedDeleteKey === key) clearArmedDelete();
            const removedVisIdx = visibleRows.findIndex((v) => v.item === item);
            leaveRow(row, () => {
              const at = items.indexOf(item);
              items = items.filter((i) => i !== item);
              visibleRows = visibleRows.filter((v) => v.item !== item);
              drawStats();
              const strip = undoStrip(item, at, where);
              row.replaceWith(strip);
              left -= 1;
              countEl.textContent = String(left);
              unitEl.textContent = unitText(left);
              if (clearGroupBtn) {
                if (left === 0) {
                  clearGroupBtn.el.remove();
                  clearGroupBtn.description?.remove();
                } else {
                  clearGroupBtn.setIdleText(`Limpar grupo (${left})`);
                }
              }
              if (left === 0 && !filter) groupHead.classList.add("is-emptied");
              if (optsGone.focusNextRow && visibleRows.length > 0) {
                const nextIdx = Math.min(
                  Math.max(removedVisIdx, 0),
                  visibleRows.length - 1,
                );
                cursorKey = visibleRows[nextIdx].key;
                syncCursor(true);
              } else {
                syncCursor(false);
                (
                  strip.querySelector(".mail-undo") as HTMLButtonElement | null
                )?.focus();
              }
            });
          };

        const deletes = item.recommend === "apagar";
        let rowBusy = false;
        const runArchive = (viaKeyboard = false) => {
          if (rowBusy) return;
          rowBusy = true;
          void MailBridge.actChecked(m, "archive")
            .then(() => gone("Arquivo", { focusNextRow: viaKeyboard })())
            .catch((err) => {
              rowBusy = false;
              showError(err);
            });
        };
        const runDelete = (viaKeyboard = false) => {
          if (rowBusy) return;
          rowBusy = true;
          void MailBridge.actChecked(m, "delete")
            .then(() => gone("Excluídos", { focusNextRow: viaKeyboard })())
            .catch((err) => {
              rowBusy = false;
              showError(err);
            });
        };
        let syncRowState = () => {};
        const runToggleFlag = () => {
          const next = !m.flagged;
          void MailBridge.actChecked(m, next ? "flag" : "unflag")
            .then(() => {
              m.flagged = next;
              syncRowState();
              status.show(
                next ? "Marcada como importante." : "Removida dos importantes.",
                {
                  class: "mail-status-line ok",
                  politeness: "polite",
                  force: true,
                },
              );
            })
            .catch(showError);
        };
        const runMarkRead = () => {
          if (!m.unread) {
            status.show("Já estava marcada como lida.", {
              class: "mail-status-line",
              politeness: "polite",
              force: true,
            });
            return;
          }
          void MailBridge.actChecked(m, "read")
            .then(() => {
              m.unread = false;
              syncRowState();
              status.show("Marcada como lida.", {
                class: "mail-status-line ok",
                politeness: "polite",
                force: true,
              });
            })
            .catch(showError);
        };
        const runOpen = () => {
          void MailBridge.openChecked(m).catch(showError);
        };
        const runReply = () => {
          if (opts.onReply) opts.onReply(item);
          else void MailBridge.openChecked(m, true).catch(showError);
        };

        const mkOpen = () => {
          const open = button(
            "Abrir",
            () => {
              open.disabled = true;
              void MailBridge.openChecked(m)
                .catch(showError)
                .finally(() => (open.disabled = false));
            },
            "",
            true,
          );
          const openLabel =
            m.storeId === "nativo"
              ? "Abrir no navegador"
              : "Abrir no MailCraft";
          open.setAttribute("aria-label", `${openLabel}: ${m.subject}`);
          open.title = openLabel;
          return open;
        };
        const mkArchive = () =>
          actionButton("Arquivar", () => MailBridge.actChecked(m, "archive"), {
            removeRow: gone("Arquivo"),
            label: `Arquivar (vai para Arquivo): ${m.subject}`,
            descriptionContainer: row,
          });
        const mkDelete = (labelText: "Apagar" | "Excluir" = "Apagar") =>
          actionButtonHandle(
            labelText,
            () => MailBridge.actChecked(m, "delete"),
            {
              // Dupla confirmação (J3, spec 2026-12-05-j3-email-limpeza): o primeiro clique arma "Apagar?".
              confirm: `${labelText}?`,
              removeRow: gone("Excluídos"),
              kind: "danger",
              label: `${labelText} (vai para Excluídos): ${m.subject}`,
              descriptionContainer: row,
            },
          );

        const deleteHandle = mkDelete(deletes ? "Apagar" : "Excluir");
        const rowButtons = deletes
          ? [deleteHandle.el]
          : [mkOpen(), mkArchive(), deleteHandle.el];

        // Menu secundário acessível ("⋯"): ações complementares sem poluir a linha em repouso.
        const menuId = `mail-row-menu-${++rowMenuSeq}`;
        const menuBtn = h(
          "button",
          {
            type: "button",
            class: "hub-btn small mail-row-menu-btn",
            "aria-label": `Mais ações para ${m.subject}`,
            title: "Mais ações",
          },
          icon("dots"),
        ) as HTMLButtonElement;
        const menu = h("div", {
          id: menuId,
          class: "mail-row-menu",
          role: "menu",
        });
        const menuWrap = h("div", { class: "mail-row-menu-wrap" }, menuBtn);
        let menuHandle: ReturnType<typeof wirePopupMenu> | null = null;
        const closeSelf = () => menuHandle?.close(false);

        const addMenuItem = (
          labelText: string,
          run: () => void | Promise<void>,
          tone: "normal" | "danger" = "normal",
        ) => {
          const itemBtn = h("button", {
            type: "button",
            role: "menuitem",
            class:
              tone === "danger"
                ? "mail-row-menu-item danger"
                : "mail-row-menu-item",
            text: labelText,
          }) as HTMLButtonElement;
          itemBtn.addEventListener("click", () => {
            menuHandle?.close(false);
            void run();
          });
          menu.append(itemBtn);
        };

        const renderMenu = () => {
          if (opts.onReply) {
            addMenuItem("Responder em rascunho", () => opts.onReply?.(item));
          }
          if (deletes) {
            addMenuItem("Arquivar", () =>
              MailBridge.actChecked(m, "archive")
                .then(() => gone("Arquivo")())
                .catch(showError),
            );
            addMenuItem(
              m.storeId === "nativo"
                ? "Abrir no navegador"
                : "Abrir no MailCraft",
              () => MailBridge.openChecked(m).catch(showError),
            );
          }
          if (m.unread) {
            addMenuItem("Marcar como lida", () =>
              MailBridge.actChecked(m, "read")
                .then(() => {
                  m.unread = false;
                  syncRowState();
                  status.show("Marcada como lida.", {
                    class: "mail-status-line ok",
                    politeness: "polite",
                    force: true,
                  });
                })
                .catch(showError),
            );
          }
          if (!m.flagged) {
            addMenuItem("Marcar como importante", () =>
              MailBridge.actChecked(m, "flag")
                .then(() => {
                  m.flagged = true;
                  syncRowState();
                  status.show("Marcada como importante.", {
                    class: "mail-status-line ok",
                    politeness: "polite",
                    force: true,
                  });
                })
                .catch(showError),
            );
          }
          if (["promocao", "spam", "outros", "notificacao"].includes(cat)) {
            addMenuItem("Mover para Spam", () =>
              MailBridge.actChecked(m, "junk")
                .then(() => gone("Spam")())
                .catch(showError),
            );
          }
        };
        const populateMenu = () => redrawPreservingFocus(menu, renderMenu);

        menuHandle = wirePopupMenu({
          trigger: menuBtn,
          menu,
          id: menuId,
          stopTriggerPropagation: true,
          onOpen: () => {
            closeOpenMenu?.();
            populateMenu();
            menuWrap.append(menu);
            row.classList.add("is-menu-open");
            closeOpenMenu = closeSelf;
          },
          onClose: () => {
            menu.remove();
            row.classList.remove("is-menu-open");
            if (closeOpenMenu === closeSelf) closeOpenMenu = null;
          },
        });

        const actions = h(
          "div",
          { class: "mail-triage-actions" },
          ...rowButtons,
          menuWrap,
        );
        const badge =
          item.recommend === "ler"
            ? h("span", { class: "mail-rule-outcome accent", text: "Ler" })
            : null;
        const unreadDot = statusBadge({
          class: "mail-triage-unread-dot",
          label: "Não lida",
        });
        const flagBadge = statusBadge({
          class: "mail-triage-flag-badge",
          visual: "★",
          label: "Importante",
        });
        const senderEl = h("b", {
          class: "mail-triage-sender",
          text: m.senderName || m.address,
          title: m.address,
        });
        const headEl = h("div", { class: "mail-triage-head" }, senderEl, badge);
        syncRowState = () => {
          const unread = Boolean(m.unread);
          const flagged = Boolean(m.flagged);
          row.classList.toggle("is-unread", unread);
          row.classList.toggle("is-flagged", flagged);
          row.setAttribute("data-unread", String(unread));
          row.setAttribute("data-flagged", String(flagged));
          if (unread) {
            if (!unreadDot.parentNode) {
              headEl.insertBefore(unreadDot, senderEl);
            }
          } else if (unreadDot.parentNode) {
            unreadDot.remove();
          }
          if (flagged) {
            if (!flagBadge.parentNode) {
              headEl.insertBefore(flagBadge, badge ?? null);
            }
          } else if (flagBadge.parentNode) {
            flagBadge.remove();
          }
        };
        syncRowState();
        row.style.setProperty("--i", String(Math.min(rowIdx++, 8)));
        row.append(
          h(
            "div",
            { class: "grow mail-triage-text" },
            headEl,
            h("div", {
              class: "mail-triage-subject",
              text: m.subject,
              title: m.subject,
            }),
            h("div", {
              class: "mail-dim small mail-triage-reason",
              text: item.reason,
              title: item.reason,
            }),
          ),
          actions,
        );
        row.addEventListener("focusin", () => {
          if (armedDeleteKey && armedDeleteKey !== key) clearArmedDelete();
          cursorKey = key;
          syncCursor(false);
        });
        row.addEventListener("click", () => {
          if (armedDeleteKey && armedDeleteKey !== key) clearArmedDelete();
          cursorKey = key;
          syncCursor(false);
        });
        visibleRows.push({
          key,
          item,
          row,
          deleteHandle,
          runArchive,
          runDelete,
          runToggleFlag,
          runReply,
          runOpen,
          runMarkRead,
        });
        list.append(row);
      }
    }
    syncCursor(false);
  };
  const drawList = () => {
    closeOpenMenu?.();
    closeOpenMenu = null;
    redrawPreservingFocus(list, renderList);
  };

  const runBtn = button(
    "Fazer triagem",
    () => {
      if (running) return;
      running = true;
      triageError = null;
      runBtn.disabled = true;
      runBtn.setAttribute("aria-busy", "true");
      runBtn.textContent = "Analisando caixa…";
      drawList();
      status.show(
        "Lendo e classificando todas as mensagens da caixa de entrada…",
        { class: "mail-status-line", politeness: "polite", force: true },
      );
      void MailBridge.classify(200)
        .then((res) => {
          items = res.items.slice();
          triageError = null;
          setFilter(null);
          const capNote =
            res.totalReported && res.totalReported > res.items.length
              ? ` (${res.items.length} de ${res.totalReported} na caixa — limite de 200)`
              : "";
          status.show(
            res.note
              ? `${res.note}${capNote}`
              : `${res.items.length} mensagens classificadas.${capNote}`,
            {
              class: res.note ? "mail-status-line err" : "mail-status-line ok",
              politeness: res.note ? "assertive" : "polite",
              force: true,
            },
          );
        })
        .catch((err) => {
          triageError = userErrorText(
            err,
            "Não foi possível concluir a triagem da caixa.",
            { context: "hub.mail.triage" },
          );
          showError(err);
        })
        .finally(() => {
          running = false;
          runBtn.disabled = false;
          runBtn.removeAttribute("aria-busy");
          runBtn.textContent = "Fazer triagem";
          drawList();
        });
    },
    "primary",
  );

  setFilter(null);
  const triageCard = card(
    h(
      "div",
      { class: "mail-section-head" },
      h(
        "div",
        { class: "mail-section-title-col" },
        h("h2", {
          class: "mail-section-title",
          text:
            opts.backend === "mailcraft"
              ? "Triagem do MailCraft"
              : "Triagem de e-mail",
        }),
        intro,
      ),
      h("div", { class: "mail-section-actions" }, runBtn),
    ),
    status.el,
    stats,
    filterNote.el,
    shortcutHints,
    list,
  );
  triageCard.classList.add("mail-card");

  const isEditableTarget = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null;
    if (!el || typeof el.tagName !== "string") return false;
    const tag = el.tagName.toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (
      el.isContentEditable ||
      el.getAttribute?.("contenteditable") === "true"
    ) {
      return true;
    }
    return false;
  };

  const isTargetInRow = (target: EventTarget | null): boolean => {
    if (!target || !list.contains(target as Node)) return false;
    return visibleRows.some((v) => v.row.contains(target as Node));
  };

  const onTriageKeydown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    if (closeOpenMenu || bulkBusy) return;
    if (document.querySelector?.('[role="dialog"], dialog[open]')) return;

    const k = e.key;
    const lower = k.toLowerCase();

    if (k === "Escape" && armedDeleteKey !== null) {
      e.preventDefault();
      clearArmedDelete({ announceCancel: true });
      return;
    }

    if (lower === "z") {
      if (
        activeUndo &&
        !activeUndo.btn.disabled &&
        list.contains(activeUndo.btn)
      ) {
        e.preventDefault();
        activeUndo.run();
      }
      return;
    }

    if (visibleRows.length === 0) return;
    if (!isTargetInRow(e.target)) return;

    const idx = cursorKey
      ? visibleRows.findIndex((v) => v.key === cursorKey)
      : -1;

    if (lower === "j" || k === "ArrowDown") {
      e.preventDefault();
      clearArmedDelete();
      const nextIdx = idx < 0 ? 0 : Math.min(idx + 1, visibleRows.length - 1);
      cursorKey = visibleRows[nextIdx].key;
      syncCursor(true);
      return;
    }
    if (lower === "k" || k === "ArrowUp") {
      e.preventDefault();
      clearArmedDelete();
      const prevIdx = idx < 0 ? 0 : Math.max(idx - 1, 0);
      cursorKey = visibleRows[prevIdx].key;
      syncCursor(true);
      return;
    }

    if (cursorKey === null || idx < 0) return;
    const activeEntry = visibleRows[idx];
    if (!activeEntry) return;

    if (lower === "e") {
      e.preventDefault();
      clearArmedDelete();
      activeEntry.runArchive(true);
    } else if (lower === "d" || k === "#") {
      e.preventDefault();
      if (armedDeleteKey === activeEntry.key) {
        clearArmedDelete();
        activeEntry.runDelete(true);
      } else {
        armKeyboardDelete(activeEntry, k);
      }
    } else if (lower === "s") {
      e.preventDefault();
      activeEntry.runToggleFlag();
    } else if (lower === "r") {
      e.preventDefault();
      activeEntry.runReply();
    } else if (
      lower === "o" ||
      (k === "Enter" && e.target === activeEntry.row)
    ) {
      e.preventDefault();
      activeEntry.runOpen();
    } else if (lower === "u") {
      e.preventDefault();
      activeEntry.runMarkRead();
    }
  };
  triageCard.addEventListener("keydown", onTriageKeydown);
  triageCard.dataset.anchor = "mail.autosort";
  return triageCard;
}

// ── Newsletters e descadastro em lote (RFC 8058 + fallbacks seguros) ─────────

function newsletterCapabilityBadge(cap: NewsletterCapability): {
  label: string;
  tone: string;
  title: string;
} {
  switch (cap) {
    case "oneClick":
      return {
        label: "Um clique",
        tone: "is-one-click",
        title: "Suporta descadastro em um clique (RFC 8058 POST HTTPS).",
      };
    case "openLink":
      return {
        label: "Abrir link",
        tone: "is-open-link",
        title: "Abre a página HTTPS de descadastro no navegador ao clicar.",
      };
    case "autoArchiveOnly":
      return {
        label: "Só arquivar",
        tone: "is-archive-only",
        title:
          "Sem link HTTPS de descadastro: cria regra de auto-arquivamento e arquiva com Desfazer.",
      };
  }
}

export function newslettersCard(): HTMLElement {
  let senders: NewsletterSender[] = [];
  let selected = new Set<string>();
  const outcomes = new Map<string, UnsubscribeOutcome>();
  let pendingUndo: NewsletterUndo | null = null;
  let archiveMessages = true;
  let loading = false;
  let busy = false;
  let scanned = false;
  let loadError: string | null = null;

  const status = liveBannerSlot({
    class: "mail-status-line",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  const undoHost = h("div", { class: "mail-newsletters-undo-host" });
  const toolbarHost = h("div", { class: "mail-newsletters-toolbar-host" });
  const listHost = h("div", { class: "mail-newsletters-list" });
  let armedBulk: ArmedActionButtonHandle | null = null;

  const renderUndo = () => {
    if (!pendingUndo) return;
    const undoInfo = pendingUndo;
    const undoBtn = button(
      "Desfazer arquivamento",
      () => {
        if (busy) return;
        busy = true;
        undoBtn.disabled = true;
        undoBtn.textContent = "Desfazendo…";
        void MailBridge.unsubscribeUndo(undoInfo.batch)
          .then((res) => {
            pendingUndo = null;
            const text =
              res.failed > 0
                ? `${res.restored} devolvidas à Entrada; ${res.failed} falharam.`
                : `${res.restored} ${res.restored === 1 ? "mensagem devolvida" : "mensagens devolvidas"} à Entrada.`;
            status.show(text, {
              class:
                res.failed > 0 ? "mail-status-line err" : "mail-status-line ok",
              politeness: res.failed > 0 ? "assertive" : "polite",
              force: true,
            });
            announce(text, { politeness: "polite" });
            drawUndo();
            void refreshList(false);
          })
          .catch((err) => {
            status.show(
              userErrorText(err, "Não foi possível desfazer o arquivamento.", {
                context: "hub.mail.newsletters.undo",
              }),
              {
                class: "mail-status-line err",
                politeness: "assertive",
                force: true,
              },
            );
          })
          .finally(() => {
            busy = false;
            drawUndo();
          });
      },
      "",
      true,
    );
    undoHost.append(
      statusBanner(
        { class: "mail-undo-row", silent: true },
        h("span", {
          class: "mail-undo-text",
          text: `${undoInfo.count} ${undoInfo.count === 1 ? "mensagem arquivada" : "mensagens arquivadas"} em lote — reversível.`,
        }),
        undoBtn,
      ),
    );
  };
  const drawUndo = () => redrawPreservingFocus(undoHost, renderUndo);

  const runAction = (
    addresses: string[],
    opts: { archive: boolean; mode?: "unsubscribe" | "autoArchive" },
  ) => {
    if (busy || addresses.length === 0) return;
    busy = true;
    drawToolbar();
    drawList();
    status.show(
      opts.mode === "autoArchive"
        ? `Criando regra de auto-arquivamento para ${addresses.length} ${addresses.length === 1 ? "remetente" : "remetentes"}…`
        : `Processando descadastro para ${addresses.length} ${addresses.length === 1 ? "remetente" : "remetentes"}…`,
      { class: "mail-status-line", politeness: "polite", force: true },
    );
    void MailBridge.unsubscribeBulk({
      addresses,
      archiveMessages: opts.archive,
      mode: opts.mode,
    })
      .then((res) => {
        let okCount = 0;
        let openCount = 0;
        let archiveRuleCount = 0;
        let failCount = 0;
        for (const o of res.outcomes) {
          outcomes.set(o.address, o);
          if (o.status === "unsubscribed") okCount += 1;
          else if (o.status === "open_url") openCount += 1;
          else if (o.status === "fallback_archive") archiveRuleCount += 1;
          else failCount += 1;
          if (o.status !== "failed") {
            selected.delete(o.address);
          }
          if (o.ruleSaved || o.archivedCount > 0) {
            senders = senders.map((s) =>
              s.address === o.address
                ? {
                    ...s,
                    hasAutoArchiveRule: s.hasAutoArchiveRule || o.ruleSaved,
                    messageCount: Math.max(0, s.messageCount - o.archivedCount),
                  }
                : s,
            );
          }
        }
        if (res.undoBatch && res.archivedCount > 0) {
          pendingUndo = {
            batch: res.undoBatch,
            count: res.archivedCount,
            ts: Date.now(),
          };
        }
        const parts: string[] = [];
        if (okCount > 0) parts.push(`${okCount} em um clique`);
        if (openCount > 0)
          parts.push(
            `${openCount} ${openCount === 1 ? "link aberto" : "links abertos"}`,
          );
        if (archiveRuleCount > 0)
          parts.push(`${archiveRuleCount} em auto-arquivo`);
        if (res.archivedCount > 0)
          parts.push(`${res.archivedCount} arquivadas`);
        if (failCount > 0)
          parts.push(`${failCount} ${failCount === 1 ? "falha" : "falhas"}`);
        if (res.archiveError) parts.push(res.archiveError);
        const summary =
          parts.length > 0 ? parts.join(" · ") : "Nenhuma ação executada.";
        status.show(summary, {
          class:
            failCount > 0 || res.archiveError
              ? "mail-status-line err"
              : "mail-status-line ok",
          politeness:
            failCount > 0 || res.archiveError ? "assertive" : "polite",
          force: true,
        });
        announce(summary, { politeness: "polite" });
      })
      .catch((err) => {
        status.show(
          userErrorText(err, "Não foi possível concluir o descadastro.", {
            context: "hub.mail.newsletters.bulk",
          }),
          {
            class: "mail-status-line err",
            politeness: "assertive",
            force: true,
          },
        );
      })
      .finally(() => {
        busy = false;
        drawUndo();
        drawToolbar();
        drawList();
      });
  };

  const renderToolbar = () => {
    armedBulk?.disarm();
    armedBulk = null;
    if (senders.length === 0) return;

    const selectable = senders.filter((s) => !s.isVip);
    const chosen = selectable.filter((s) => selected.has(s.address));
    const archiveCheck = h("input", {
      type: "checkbox",
      class: "mail-newsletters-check",
      "aria-label": "Arquivar mensagens existentes após descadastrar",
    }) as HTMLInputElement;
    archiveCheck.checked = archiveMessages;
    archiveCheck.disabled = busy;
    archiveCheck.addEventListener("change", () => {
      archiveMessages = archiveCheck.checked;
    });

    const selectAllBtn = button(
      chosen.length === selectable.length && selectable.length > 0
        ? "Desmarcar todos"
        : `Selecionar todos (${selectable.length})`,
      () => {
        if (chosen.length === selectable.length) {
          selected.clear();
        } else {
          selected = new Set(selectable.map((s) => s.address));
        }
        drawToolbar();
        drawList();
      },
      "",
      true,
    );
    selectAllBtn.disabled = busy || selectable.length === 0;

    const bulkBtn = armedActionButton({
      idleText:
        chosen.length > 0
          ? `Descadastrar ${chosen.length} ${chosen.length === 1 ? "remetente" : "remetentes"}`
          : "Selecione remetentes",
      armedText: `Confirmar descadastro de ${chosen.length}? Clique de novo`,
      description:
        chosen.length > 0
          ? `Descadastrar ${chosen.length} remetentes selecionados em dois cliques`
          : "Selecione ao menos um remetente para descadastrar",
      idPrefix: "mail-newsletters-bulk-desc",
      attrs: {
        class: "hub-btn primary small mail-newsletters-bulk-btn",
      },
      onConfirm: () => {
        runAction(
          chosen.map((s) => s.address),
          { archive: archiveMessages, mode: "unsubscribe" },
        );
      },
    });
    bulkBtn.el.disabled = busy || chosen.length === 0;
    armedBulk = bulkBtn;

    const bar = h(
      "div",
      { class: "mail-newsletters-toolbar" },
      h(
        "label",
        { class: "mail-newsletters-archive-opt" },
        archiveCheck,
        h("span", { text: "Arquivar mensagens existentes (com Desfazer)" }),
      ),
      h(
        "div",
        { class: "mail-newsletters-toolbar-actions" },
        selectAllBtn,
        bulkBtn.el,
        ...(bulkBtn.description ? [bulkBtn.description] : []),
      ),
    );
    toolbarHost.append(bar);
  };
  const drawToolbar = () => redrawPreservingFocus(toolbarHost, renderToolbar);

  const renderList = () => {
    if (loading) {
      const loadingCard = loadingState(
        "Agrupando remetentes recorrentes e cabeçalhos de descadastro…",
      );
      loadingCard.classList.add("hub-state-compact");
      listHost.append(loadingCard);
      return;
    }
    if (loadError && senders.length === 0) {
      const errCard = errorState(
        "Não foi possível listar as newsletters",
        loadError,
        () => void refreshList(true),
      );
      errCard.classList.add("hub-state-compact");
      listHost.append(errCard);
      return;
    }
    if (senders.length === 0) {
      const emptyCard = emptyState(
        scanned ? "Nenhuma newsletter encontrada" : "Remetentes sob demanda",
        scanned
          ? "Nenhum remetente recorrente ou newsletter encontrado nas mensagens recentes."
          : "Clique em Analisar remetentes para agrupar newsletters por endereço sem enviar nem abrir links.",
      );
      emptyCard.classList.add("hub-state-compact");
      listHost.append(emptyCard);
      return;
    }

    for (const s of senders) {
      const cap = newsletterCapabilityBadge(s.capability);
      const outcome = outcomes.get(s.address);
      const check = h("input", {
        type: "checkbox",
        class: "mail-newsletters-check control-checkbox",
        "aria-label": `Selecionar ${s.senderName || s.address}`,
      }) as HTMLInputElement;
      check.checked = selected.has(s.address);
      check.disabled = busy || s.isVip;
      check.addEventListener("change", () => {
        if (check.checked) selected.add(s.address);
        else selected.delete(s.address);
        drawToolbar();
      });

      const badges = h(
        "div",
        { class: "mail-newsletters-badges" },
        h("span", {
          class: `mail-newsletters-badge ${cap.tone}`,
          text: cap.label,
          title: cap.title,
        }),
        h("span", {
          class: "mail-chips-count mail-newsletters-count",
          text: `${s.messageCount} ${s.messageCount === 1 ? "e-mail" : "e-mails"}`,
        }),
      );
      if (s.isVip) {
        badges.append(
          h("span", {
            class: "mail-newsletters-badge is-vip",
            text: "VIP protegido",
            title: "Remetentes VIP não podem ser descadastrados em lote.",
          }),
        );
      }
      if (s.hasAutoArchiveRule) {
        badges.append(
          h("span", {
            class: "mail-newsletters-badge is-rule",
            text: "Auto-arquivo ativo",
          }),
        );
      }

      const actions = h("div", { class: "mail-newsletters-row-actions" });
      if (!s.isVip) {
        const primaryLabel =
          s.capability === "oneClick"
            ? "Descadastrar"
            : s.capability === "openLink"
              ? "Abrir link"
              : "Auto-arquivar";
        const primaryBtn = button(
          primaryLabel,
          () => {
            runAction([s.address], {
              archive:
                s.capability === "autoArchiveOnly" ? true : archiveMessages,
              mode:
                s.capability === "autoArchiveOnly"
                  ? "autoArchive"
                  : "unsubscribe",
            });
          },
          s.capability === "oneClick" ? "primary" : "",
          true,
        );
        primaryBtn.disabled = busy;
        actions.append(primaryBtn);

        if (s.capability !== "autoArchiveOnly") {
          const fallbackBtn = button(
            "Auto-arquivar",
            () => {
              runAction([s.address], { archive: true, mode: "autoArchive" });
            },
            "",
            true,
          );
          fallbackBtn.disabled = busy;
          actions.append(fallbackBtn);
        }
      }

      const meta = h(
        "div",
        { class: "mail-newsletters-meta" },
        h(
          "div",
          { class: "mail-newsletters-head" },
          h("span", {
            class: "mail-newsletters-name",
            text: s.senderName || s.address,
          }),
          h("span", {
            class: "mail-newsletters-addr",
            text: s.address,
          }),
          badges,
        ),
        h("div", {
          class: "mail-newsletters-subject",
          text: s.latestSubject || "(sem assunto)",
          title: s.latestSubject,
        }),
      );
      if (outcome) {
        meta.append(
          h("div", {
            class: `mail-newsletters-outcome is-${outcome.status}`,
            text: outcome.detail,
          }),
        );
      }

      listHost.append(
        h(
          "div",
          {
            class: `hub-list-row mail-newsletters-row${s.isVip ? " is-vip" : ""}`,
          },
          check,
          meta,
          actions,
        ),
      );
    }
  };
  const drawList = () => redrawPreservingFocus(listHost, renderList);

  const refreshBtn = button("Analisar remetentes", () => {
    void refreshList(true);
  });

  const refreshList = async (announceResult: boolean) => {
    if (loading) return;
    loading = true;
    refreshBtn.disabled = true;
    refreshBtn.setAttribute("aria-busy", "true");
    refreshBtn.textContent = "Analisando…";
    loadError = null;
    drawList();
    try {
      const res = await MailBridge.newsletters(100);
      if (!res) {
        scanned = false;
        senders = [];
        pendingUndo = null;
        return;
      }
      scanned = true;
      loadError = null;
      senders = res.senders;
      pendingUndo = res.pendingUndo;
      const alive = new Set(
        senders.filter((s) => !s.isVip).map((s) => s.address),
      );
      selected = new Set([...selected].filter((a) => alive.has(a)));
      if (announceResult) {
        status.show(
          `${senders.length} ${senders.length === 1 ? "remetente agrupado" : "remetentes agrupados"} em ${res.scannedMessages} mensagens.`,
          { class: "mail-status-line ok", politeness: "polite", force: true },
        );
      }
    } catch (err) {
      const msg = userErrorText(
        err,
        "Não foi possível listar as newsletters.",
        {
          context: "hub.mail.newsletters.list",
        },
      );
      if (announceResult) {
        loadError = msg;
        status.show(msg, {
          class: "mail-status-line err",
          politeness: "assertive",
          force: true,
        });
      }
    } finally {
      loading = false;
      refreshBtn.disabled = false;
      refreshBtn.removeAttribute("aria-busy");
      refreshBtn.textContent = "Analisar remetentes";
      drawUndo();
      drawToolbar();
      drawList();
    }
  };

  const nlCard = card(
    h(
      "div",
      { class: "mail-section-head" },
      h(
        "div",
        { class: "mail-section-title-col" },
        h("h2", {
          class: "mail-section-title",
          text: "Newsletters e descadastro em lote",
        }),
        h("div", {
          class: "mail-section-sub",
          text: "Remetentes recorrentes agrupados por endereço. Nenhum pedido externo ou e-mail sai sem o seu clique.",
        }),
      ),
      h("div", { class: "mail-section-actions" }, refreshBtn),
    ),
    status.el,
    undoHost,
    toolbarHost,
    listHost,
  );
  nlCard.classList.add("mail-card", "mail-newsletters-card");
  void refreshList(false);
  return nlCard;
}

// ── Contas conectadas (e-mail nativo, spec 2026-12-12) ───────────────────────

const PASSOS_MICROSOFT = [
  "Entre em portal.azure.com com sua conta Microsoft pessoal. Se pedir, crie a conta Azure gratuita: ela pede cartão só para verificar; registrar um app não cobra.",
  'Microsoft Entra ID → Registros de aplicativo → Novo registro. Nome: Lumen. Tipos de conta: "Somente contas pessoais da Microsoft".',
  'URI de redirecionamento: plataforma "Cliente público/nativo (móvel e área de trabalho)", endereço http://localhost. Registrar.',
  'Em Autenticação, ligue "Permitir fluxos de clientes públicos" e salve. Não crie segredo de cliente.',
  "Em Permissões de API → Microsoft Graph → Permissões delegadas, adicione User.Read, Mail.ReadWrite e offline_access. Não adicione Mail.Send.",
  'Copie o "ID do aplicativo (cliente)" da Visão geral e cole abaixo.',
];

const PASSOS_GOOGLE = [
  "Se a Agenda ainda não está ligada, configure primeiro o login Google em Meu dia → Agenda (o Client ID do seu projeto).",
  'No console.cloud.google.com, no mesmo projeto: APIs e serviços → Biblioteca → ative a "Gmail API".',
  "Google Auth Platform → Acesso a dados → Adicionar escopos: .../auth/gmail.modify. Salve.",
  'Público-alvo: se o status for "Teste", seu e-mail precisa estar em Usuários de teste, e o login vence a cada 7 dias. Para não vencer, use "Publicar app" (sem verificação, para uso pessoal).',
  "Volte aqui e clique em Ligar Gmail. Na tela do Google, marque a permissão do Gmail.",
];

async function contasConectadasCard(
  onChange: () => void,
): Promise<HTMLElement> {
  const wrap = h("div");
  const renderContent = (
    estado: MailContasEstado | null,
    aviso?: { ok: boolean; text: string },
  ) => {
    const contas = estado?.contas ?? [];
    const status = aviso
      ? aviso.ok
        ? statusBanner({
            class: "mail-status-line ok",
            text: aviso.text,
            dedupeKey: "mail:contas-status",
          })
        : alertBanner({
            class: "mail-status-line err",
            text: aviso.text,
            dedupeKey: "mail:contas-status",
          })
      : statusBanner({
          class: "mail-status-line is-empty",
          silent: true,
        });
    const lista = contas.length
      ? contas.map((c) =>
          row(
            c.email,
            `${c.provedor === "gmail" ? "Gmail" : "Outlook"}${c.nome ? ` · ${c.nome}` : ""} · leitura, limpeza e rascunhos, sem envio`,
            button(
              "Desconectar",
              () => {
                void MailBridge.desconectar(c.id)
                  .then((next) => {
                    render(next, {
                      ok: true,
                      text:
                        c.provedor === "gmail"
                          ? `${c.email} desconectada do e-mail. O login Google continua para a Agenda e o backup.`
                          : `${c.email} desconectada. Os tokens foram apagados do Credential Manager.`,
                    });
                    onChange();
                  })
                  .catch((err) =>
                    render(estado, {
                      ok: false,
                      text: userErrorText(
                        err,
                        "Não foi possível desconectar a conta de e-mail.",
                        { context: "hub.mail.disconnect" },
                      ),
                    }),
                  );
              },
              "",
              true,
            ),
          ),
        )
      : [
          (() => {
            const emptyCard = emptyState(
              "Nenhuma conta conectada ainda",
              "Conecte o Outlook pessoal ou o Gmail para ler, resumir e salvar rascunhos. Nada é enviado sem o seu clique.",
            );
            emptyCard.classList.add("hub-state-compact");
            return emptyCard;
          })(),
        ];

    const clientInput = input(
      estado?.msClientId
        ? `Salvo: ${estado.msClientId}`
        : "00000000-0000-0000-0000-000000000000",
      undefined,
      "ID do aplicativo (cliente) da Microsoft",
    );
    let conectando = false;
    const conectar = button(
      "Conectar Outlook",
      () => {
        if (conectando) return;
        const id = clientInput.value.trim();
        if (!id && !estado?.msClientId) {
          render(estado, {
            ok: false,
            text: "Cole primeiro o ID do aplicativo (cliente). O passo a passo está logo abaixo.",
          });
          return;
        }
        conectando = true;
        conectar.disabled = true;
        conectar.setAttribute("aria-busy", "true");
        conectar.textContent = "Esperando o login no navegador…";
        void MailBridge.conectarOutlook(id || null)
          .then(async (conta) => {
            render(await MailBridge.contas(), {
              ok: true,
              text: `${conta.email} conectada. O Lumen lê a caixa e salva rascunhos; nada é enviado.`,
            });
            onChange();
          })
          .catch((err) =>
            render(estado, {
              ok: false,
              text: userErrorText(
                err,
                "Não foi possível conectar a conta do Outlook.",
                { context: "hub.mail.connectOutlook" },
              ),
            }),
          );
      },
      "primary",
    );

    let ligandoGmail = false;
    const conectarGmail = button(
      "Ligar Gmail",
      () => {
        if (ligandoGmail) return;
        ligandoGmail = true;
        conectarGmail.disabled = true;
        conectarGmail.setAttribute("aria-busy", "true");
        conectarGmail.textContent = "Esperando o login no navegador…";
        void MailBridge.conectarGmail()
          .then(async (conta) => {
            render(await MailBridge.contas(), {
              ok: true,
              text: `${conta.email} conectada. O Lumen lê a caixa e salva rascunhos; nada é enviado.`,
            });
            onChange();
          })
          .catch((err) =>
            render(estado, {
              ok: false,
              text: userErrorText(
                err,
                "Não foi possível conectar a conta do Gmail.",
                { context: "hub.mail.connectGmail" },
              ),
            }),
          );
      },
      contas.some((x) => x.provedor === "gmail") ? "" : "primary",
    );

    const passosGoogle = h(
      "details",
      { class: "mail-advanced-details" },
      h(
        "summary",
        { class: "mail-advanced-summary" },
        h("span", { text: "Como liberar o Gmail no Google Cloud (uma vez)" }),
      ),
      h(
        "ol",
        { class: "mail-advanced-body" },
        ...PASSOS_GOOGLE.map((p) => h("li", { text: p })),
      ),
    );

    const passos = h(
      "details",
      { class: "mail-advanced-details" },
      h(
        "summary",
        { class: "mail-advanced-summary" },
        h("span", {
          text: "Como registrar o app na Microsoft (uma vez, uns 10 minutos)",
        }),
      ),
      h(
        "ol",
        { class: "mail-advanced-body" },
        ...PASSOS_MICROSOFT.map((p) => h("li", { text: p })),
      ),
    );

    const c = card(
      h(
        "div",
        { class: "mail-section-head" },
        h("h2", { class: "mail-section-title", text: "Contas conectadas" }),
      ),
      h("p", {
        class: "mail-summary-empty-hint",
        text: "Conexão direta com Outlook pessoal e Gmail, sem precisar instalar ou abrir o MailCraft. Excluir move para a Lixeira (Itens Excluídos), com Desfazer; respostas e anexos viram rascunho na própria conta.",
      }),
      ...lista,
      row(
        "Outlook pessoal",
        "Outlook.com, Hotmail ou Live.",
        clientInput,
        conectar,
      ),
      row(
        "Gmail",
        "Usa o mesmo projeto do Google Cloud da Agenda; o Google pede a permissão do Gmail.",
        conectarGmail,
      ),
      status,
      passos,
      passosGoogle,
    );
    c.classList.add("mail-card");
    wrap.append(c);
  };
  const render = (
    estado: MailContasEstado | null,
    aviso?: { ok: boolean; text: string },
  ) => redrawPreservingFocus(wrap, () => renderContent(estado, aviso));
  render(await MailBridge.contas());
  return wrap;
}

// ── Visão geral (MailCraft + Triagem secundária) ─────────────────────────────

export async function mailOverviewPage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("mail-page");
  const overviewTitle = t("Overview");
  const overviewSubtitle =
    "Conexão direta com Outlook pessoal e Gmail (sem exigir MailCraft); MailCraft e Outlook clássico continuam disponíveis como opção.";
  const [view, cfgRaw] = await Promise.all([
    loadTriageOrRenderError(
      page,
      ctx,
      "mailOverview",
      overviewTitle,
      overviewSubtitle,
    ),
    MailBridge.configGet(),
  ]);
  if (!view) return;
  let cfg: MailCraftConfig = cfgRaw ?? {
    backend: "nativo",
    mode: "control",
    host: "127.0.0.1",
    port: 7991,
    mcpCommand: "",
  };
  page.append(
    ctx.hero("mailOverview", overviewTitle, overviewSubtitle, [], true),
  );
  const redraw = () => ctx.navigate("mailOverview");

  const persistCfg = async (next: MailCraftConfig) => {
    cfg = (await MailBridge.configSet(next)) ?? next;
  };

  // ── Barra compacta no topo: Conexão e provedor ─────────────────────────────
  const connBadge = h("span", { class: "mail-conn-pill" });
  const statusReadout = liveBannerSlot({
    class: "mail-status-readout",
    politeness: "polite",
  });
  setConnectionReadout(
    connBadge,
    statusReadout,
    "idle",
    "Não verificado",
    cfg.backend === "nativo"
      ? "Conferindo as contas conectadas (Outlook pessoal e Gmail)."
      : "Validando a conexão local com o MailCraft.",
  );

  const portInput = input(
    "7991",
    undefined,
    "Porta local de controle do MailCraft",
  );
  portInput.classList.add("mail-port-input");
  portInput.type = "number";
  portInput.min = "1";
  portInput.max = "65535";
  portInput.value = String(cfg.port);

  const mcpInput = input(
    "Ex.: mailcraft-cli mcp --connect 127.0.0.1:7991",
    undefined,
    "Comando do servidor MCP",
  );
  mcpInput.value = cfg.mcpCommand;
  const mcpField = h(
    "label",
    {
      class: cfg.mode === "mcp" ? "mail-mcp-field" : "mail-mcp-field is-hidden",
    },
    h("span", { class: "mail-field-label", text: "Comando MCP (opcional)" }),
    mcpInput,
  );

  const advEndpointSummary = h("span", {
    class: "mail-advanced-endpoint",
    text: cfg.mode === "mcp" ? "MCP local" : `${cfg.host}:${cfg.port}`,
  });

  const savePortOrMcp = () => {
    const portNum = Math.max(
      1,
      Math.min(65535, Number.parseInt(portInput.value, 10) || 7991),
    );
    portInput.value = String(portNum);
    const mcpCmd = mcpInput.value.trim();
    if (portNum === cfg.port && mcpCmd === cfg.mcpCommand) return;
    advEndpointSummary.textContent =
      cfg.mode === "mcp" ? "MCP local" : `${cfg.host}:${portNum}`;
    void persistCfg({ ...cfg, port: portNum, mcpCommand: mcpCmd });
  };
  portInput.addEventListener("change", savePortOrMcp);
  portInput.addEventListener("blur", savePortOrMcp);
  mcpInput.addEventListener("change", savePortOrMcp);
  mcpInput.addEventListener("blur", savePortOrMcp);

  const backendSel = select<MailBackend>(
    [
      ["nativo", "Contas conectadas — Outlook e Gmail (recomendado)"],
      ["mailcraft", "MailCraft (opcional)"],
      ["outlook", "Outlook clássico (opcional)"],
    ],
    cfg.backend,
    (b) => {
      void persistCfg({ ...cfg, backend: b }).then(redraw);
    },
    "Provedor ativo de e-mail",
  );
  backendSel.classList.add("mail-config-select");

  const modeSel = select<MailCraftMode>(
    [
      ["control", "Canal local (recomendado)"],
      ["mcp", "MCP local (avançado)"],
    ],
    cfg.mode,
    (m) => {
      mcpField.classList.toggle("is-hidden", m !== "mcp");
      advEndpointSummary.textContent =
        m === "mcp" ? "MCP local" : `${cfg.host}:${cfg.port}`;
      void persistCfg({ ...cfg, mode: m });
    },
    "Transporte local do MailCraft",
  );
  modeSel.classList.add("mail-config-select");

  let testingConn = false;
  const renderConnectionResult = (st: MailCraftStatus | null) => {
    if (!st) {
      setConnectionReadout(
        connBadge,
        statusReadout,
        "idle",
        "Desktop apenas",
        "Teste disponível apenas no aplicativo desktop.",
      );
      return;
    }
    if (st.connected) {
      setConnectionReadout(
        connBadge,
        statusReadout,
        "ok",
        "Conectado",
        `${st.accounts} conta(s), caixa ${st.mailboxState} · leitura e rascunho`,
        st.endpoint,
      );
    } else {
      setConnectionReadout(
        connBadge,
        statusReadout,
        "err",
        "Offline",
        st.error ?? `Sem resposta em ${st.endpoint}.`,
      );
    }
  };

  const runConnTest = (persistFirst: boolean) => {
    if (testingConn) return;
    testingConn = true;
    testBtn.disabled = true;
    testBtn.setAttribute("aria-busy", "true");
    testBtn.textContent = "Verificando…";
    const portNum = Math.max(
      1,
      Math.min(65535, Number.parseInt(portInput.value, 10) || 7991),
    );
    const draftCfg: MailCraftConfig = {
      ...cfg,
      port: portNum,
      mcpCommand: mcpInput.value.trim(),
    };
    setConnectionReadout(
      connBadge,
      statusReadout,
      "busy",
      "Verificando…",
      cfg.backend === "nativo"
        ? "Conferindo o login das contas conectadas…"
        : "Validando canal local com o MailCraft…",
    );
    const step = persistFirst
      ? persistCfg(draftCfg).then(() => MailBridge.testConnection(draftCfg))
      : MailBridge.testConnection(draftCfg);
    void step
      .then((st) => {
        if (page.isConnected === false) return;
        renderConnectionResult(st);
      })
      .catch((err) => {
        if (page.isConnected === false) return;
        setConnectionReadout(
          connBadge,
          statusReadout,
          "err",
          "Erro",
          userErrorText(
            err,
            "Não foi possível testar a conexão com o MailCraft.",
            { context: "hub.mail.testConn" },
          ),
        );
      })
      .finally(() => {
        testingConn = false;
        if (page.isConnected === false) return;
        testBtn.disabled = false;
        testBtn.removeAttribute("aria-busy");
        testBtn.textContent = "Testar conexão";
      });
  };

  const testBtn = button("Testar conexão", () => runConnTest(true));

  let openingMailCraft = false;
  const openStatus = liveBannerSlot({
    class: "mail-status-line",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  const openBtn = button("Abrir MailCraft", () => {
    if (openingMailCraft) return;
    openingMailCraft = true;
    openBtn.disabled = true;
    openBtn.setAttribute("aria-busy", "true");
    openBtn.textContent = "Abrindo…";
    openStatus.show("Abrindo o MailCraft…", {
      class: "mail-status-line",
      politeness: "polite",
      force: true,
    });
    void MailBridge.openMailCraft()
      .then((msg) => {
        openStatus.show(msg, {
          class: "mail-status-line ok",
          politeness: "polite",
          force: true,
        });
        void MailBridge.configGet().then((next) => {
          cfg = next ?? cfg;
        });
      })
      .catch((err) => {
        openStatus.show(
          userErrorText(err, "Não foi possível abrir o MailCraft.", {
            context: "hub.mail.openMailCraft",
          }),
          {
            class: "mail-status-line err",
            politeness: "assertive",
            keepRole: true,
            force: true,
          },
        );
      })
      .finally(() => {
        openingMailCraft = false;
        openBtn.disabled = false;
        openBtn.removeAttribute("aria-busy");
        openBtn.textContent = "Abrir MailCraft";
      });
  });

  const onMailCraft = cfg.backend !== "outlook";
  // O app MailCraft (abrir, porta, MCP) só existe na fonte MailCraft; as contas conectadas têm o card delas.
  const onMailCraftApp = cfg.backend === "mailcraft";
  const activeRules = view.settings.rules.filter((r) => r.enabled).length;
  const quickLink = (id: PageId, text: string) =>
    h("button", {
      type: "button",
      class: "mail-quick-link",
      text,
      onclick: () => ctx.navigate(id),
    });

  const advancedDetails = h(
    "details",
    { class: "mail-advanced-details" },
    h(
      "summary",
      { class: "mail-advanced-summary" },
      h("span", { text: "Avançado" }),
      advEndpointSummary,
    ),
    h(
      "div",
      { class: "mail-advanced-body" },
      row(
        "Transporte local",
        "Canal autenticado sem permissão de envio.",
        modeSel,
      ),
      h(
        "div",
        { class: "mail-port-row" },
        h(
          "label",
          { class: "mail-port-field" },
          h("span", { class: "mail-field-label", text: "Porta local" }),
          portInput,
        ),
        mcpField,
      ),
    ),
  );

  const configCard = card(
    h(
      "div",
      { class: "mail-config-bar" },
      h(
        "div",
        { class: "mail-config-title-group" },
        h("h2", { class: "mail-section-title", text: "Conexão e provedor" }),
        connBadge,
      ),
      h(
        "div",
        { class: "mail-config-controls" },
        backendSel,
        onMailCraft ? testBtn : null,
        onMailCraftApp ? openBtn : null,
      ),
    ),
    onMailCraft ? statusReadout.el : null,
    onMailCraftApp ? openStatus.el : null,
    onMailCraftApp ? advancedDetails : null,
    h(
      "div",
      { class: "mail-quick-links" },
      quickLink("mailVIP", `Remetentes VIP (${view.settings.vip.length})`),
      quickLink(
        "mailBanned",
        `Palavras proibidas (${view.settings.banned.length})`,
      ),
      quickLink("mailRules", `Regras (${activeRules})`),
    ),
  );
  configCard.classList.add("mail-card", "mail-config-top");
  page.append(configCard);
  if (cfg.backend === "nativo")
    page.append(await contasConectadasCard(() => runConnTest(false)));

  // ── Resumo rápido da caixa ─────────────────────────────────────────────────
  const summaryWrap = h("div", { class: "mail-summary-output is-idle" });
  const summaryMeta = liveBannerSlot({
    class: "mail-summary-meta",
    politeness: "polite",
  });
  summaryMeta.show("Ainda não gerado nesta sessão", { silent: true });
  const summaryEmpty = emptyState(
    "Resumo sob demanda",
    "Clique em Resumir caixa agora para ver prioridades, pendências e avisos de toda a caixa de entrada sem enviar ou apagar nada.",
  );
  summaryEmpty.classList.add("hub-state-compact");
  const summaryBody = h("div", { class: "mail-summary-body" }, summaryEmpty);
  summaryWrap.append(summaryMeta.el, summaryBody);

  let summarizing = false;
  const summarizeBtn = button("Resumir caixa agora", () => {
    if (summarizing) return;
    summarizing = true;
    summarizeBtn.disabled = true;
    summarizeBtn.setAttribute("aria-busy", "true");
    summarizeBtn.textContent = "Resumindo…";
    summaryWrap.classList.remove("is-idle", "is-revealed");
    summaryMeta.show("Lendo todas as mensagens da caixa…", {
      class: "mail-summary-meta",
      politeness: "polite",
      force: true,
    });
    const loadingCard = loadingState("Preparando resumo com o provedor ativo…");
    loadingCard.classList.add("hub-state-compact");
    summaryBody.replaceChildren(loadingCard);
    void MailBridge.summarizeInbox(200)
      .then((res) => {
        summaryMeta.show(
          `${res.count} mensagens · ${res.unread} não lidas · ${time(Date.now())} · ${res.backend}`,
          {
            class: "mail-summary-meta",
            politeness: "polite",
            force: true,
          },
        );
        renderSummaryBody(summaryBody, res.summary, res.warnings);
        summaryWrap.classList.add("is-revealed");
      })
      .catch((err) => {
        summaryMeta.show("Falha ao resumir caixa", {
          class: "mail-summary-meta err",
          politeness: "assertive",
          force: true,
        });
        const errCard = errorState(
          "Não foi possível resumir a caixa",
          userErrorText(err, "Não foi possível resumir a caixa de e-mail.", {
            context: "hub.mail.summary",
          }),
          () => summarizeBtn.click(),
        );
        errCard.classList.add("hub-state-compact");
        summaryBody.replaceChildren(errCard);
      })
      .finally(() => {
        summarizing = false;
        summarizeBtn.disabled = false;
        summarizeBtn.removeAttribute("aria-busy");
        summarizeBtn.textContent = "Resumir caixa agora";
      });
  });
  summarizeBtn.classList.add("mail-summary-trigger");

  const inboxCard = card(
    h(
      "div",
      { class: "mail-section-head" },
      h(
        "div",
        { class: "mail-section-title-col" },
        h("h2", {
          class: "mail-section-title",
          text: "Resumo rápido da caixa",
        }),
        h("div", {
          class: "mail-section-sub",
          text: "Leitura sob demanda do mesmo conjunto analisado na triagem. O Lumen nunca envia e-mails daqui.",
        }),
      ),
      h("div", { class: "mail-section-actions" }, summarizeBtn),
    ),
    summaryWrap,
  );
  inboxCard.classList.add("mail-card");

  // ── Preparar rascunho (com resposta encadeada e validação clara) ───────────
  const draftTo = input(
    "contato@exemplo.com",
    undefined,
    "Destinatário do rascunho",
  );
  const draftSubject = input(
    "Assunto do rascunho",
    undefined,
    "Assunto do rascunho",
  );
  const draftBody = h("textarea", {
    class: "hub-input mail-draft-body",
    placeholder:
      "Escreva a mensagem — o Lumen salva apenas como rascunho para sua revisão.",
    "aria-label": "Corpo do rascunho",
    rows: "4",
  }) as HTMLTextAreaElement;
  const draftStatus = liveBannerSlot({
    class: "mail-status-line",
    emptyClass: "is-empty",
    politeness: "polite",
  });

  let replyTo: { id: string; subject: string } | null = null;
  const replyChipText = h("span", { class: "mail-reply-chip-text" });
  const replyCancelBtn = h("button", {
    type: "button",
    class: "mail-filter-clear",
    text: "Cancelar",
  });
  const replyChip = h(
    "div",
    { class: "mail-reply-chip is-hidden" },
    replyChipText,
    replyCancelBtn,
  );
  const setReplyContext = (next: { id: string; subject: string } | null) => {
    replyTo = next;
    replyChip.classList.toggle("is-hidden", !next);
    replyChipText.textContent = next ? `Em resposta a: ${next.subject}` : "";
  };
  replyCancelBtn.addEventListener("click", () => setReplyContext(null));

  const clearInvalid = (el: HTMLElement) => {
    el.classList.remove("is-invalid");
    el.removeAttribute("aria-invalid");
  };
  for (const el of [draftTo, draftSubject, draftBody]) {
    el.addEventListener("input", () => clearInvalid(el));
  }

  let savingDraft = false;
  const resetDraft = () => {
    draftTo.value = "";
    draftSubject.value = "";
    draftBody.value = "";
    setReplyContext(null);
    clearInvalid(draftTo);
    clearInvalid(draftSubject);
    clearInvalid(draftBody);
    draftStatus.clear();
  };

  const clearDraftBtn = button("Limpar", resetDraft, "", true);

  const submitDraft = () => {
    if (savingDraft) return;
    const to = (draftTo.value ?? "").trim();
    const subject = (draftSubject.value ?? "").trim();
    const body = draftBody.value ?? "";
    const missing: [HTMLElement, string][] = [];
    if (!to) missing.push([draftTo, "o destinatário"]);
    if (!subject) missing.push([draftSubject, "o assunto"]);
    if (!body.trim()) missing.push([draftBody, "a mensagem"]);

    if (missing.length > 0) {
      for (const [el] of missing) {
        el.classList.add("is-invalid");
        el.setAttribute("aria-invalid", "true");
      }
      draftStatus.show(
        `Preencha ${missing.map(([, name]) => name).join(", ")} antes de salvar o rascunho.`,
        {
          class: "mail-status-line err",
          politeness: "assertive",
          force: true,
        },
      );
      missing[0][0].focus();
      return;
    }

    savingDraft = true;
    draftBtn.disabled = true;
    draftBtn.setAttribute("aria-busy", "true");
    draftBtn.textContent = "Salvando rascunho…";
    draftStatus.show("Gravando rascunho para revisão…", {
      class: "mail-status-line",
      politeness: "polite",
      force: true,
    });
    void MailBridge.prepareDraft({
      replyToId: replyTo?.id ?? null,
      to,
      subject,
      body,
    })
      .then((res) => {
        draftStatus.show(res.note, {
          class: "mail-status-line ok",
          politeness: "polite",
          force: true,
        });
      })
      .catch((err) => {
        draftStatus.show(
          userErrorText(err, "Não foi possível salvar o rascunho de e-mail.", {
            context: "hub.mail.saveDraft",
          }),
          {
            class: "mail-status-line err",
            politeness: "assertive",
            force: true,
          },
        );
      })
      .finally(() => {
        savingDraft = false;
        draftBtn.disabled = false;
        draftBtn.removeAttribute("aria-busy");
        draftBtn.textContent = "Salvar rascunho (sem enviar)";
      });
  };
  const draftBtn = button("Salvar rascunho (sem enviar)", submitDraft);
  draftBody.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      submitDraft();
    }
  });

  const guardBadge = h(
    "span",
    { class: "mail-guard-badge" },
    icon("lock"),
    h("span", { text: "Nunca envia sozinho" }),
  );

  const draftCard = card(
    h(
      "div",
      { class: "mail-section-head" },
      h(
        "div",
        { class: "mail-section-title-col" },
        h("h2", { class: "mail-section-title", text: "Preparar rascunho" }),
        h("div", {
          class: "mail-section-sub",
          text:
            cfg.backend === "nativo"
              ? "Salva o rascunho direto na pasta Rascunhos do Outlook ou Gmail para revisão humana antes de enviar."
              : "Abre ou grava o rascunho no MailCraft para revisão humana antes de enviar.",
        }),
      ),
      guardBadge,
    ),
    replyChip,
    h(
      "div",
      { class: "mail-draft-meta" },
      h(
        "label",
        { class: "mail-field" },
        h("span", { class: "mail-field-label", text: "Para" }),
        draftTo,
      ),
      h(
        "label",
        { class: "mail-field" },
        h("span", { class: "mail-field-label", text: "Assunto" }),
        draftSubject,
      ),
    ),
    h(
      "label",
      { class: "mail-field" },
      h("span", { class: "mail-field-label", text: "Mensagem" }),
      draftBody,
    ),
    h(
      "div",
      { class: "mail-draft-foot" },
      h("span", {
        class: "mail-foot-note",
        text: "Nenhum envio ocorre pelo Lumen · Ctrl+Enter salva rascunho",
      }),
      h("div", { class: "mail-draft-foot-actions" }, clearDraftBtn, draftBtn),
    ),
    draftStatus.el,
  );
  draftCard.classList.add("mail-card");

  const startReplyFromTriage = (item: ClassifiedMail) => {
    const m = item.message;
    setReplyContext({ id: m.entryId, subject: m.subject });
    draftTo.value = m.address || m.senderName;
    draftSubject.value = /^re:/i.test(m.subject.trim())
      ? m.subject
      : `Re: ${m.subject}`;
    clearInvalid(draftTo);
    clearInvalid(draftSubject);
    scrollIntoViewRespectingMotion(draftCard, { block: "nearest" });
    draftBody.focus();
  };

  // ── Card secundário do Outlook clássico ────────────────────────────────────
  const statTile = (
    val: number,
    caption: string,
    dotTone: "neutral" | "warn" | "ok",
  ) =>
    h(
      "div",
      { class: "mail-stat-tile" },
      h("div", { class: "mail-stat", text: String(val) }),
      h(
        "div",
        { class: "mail-stat-label" },
        h("span", { class: `mail-stat-dot ${dotTone}`, "aria-hidden": "true" }),
        h("span", { text: caption }),
      ),
    );

  const sortCard = card(
    h("h2", {
      class: "mail-section-title",
      text: "Outlook clássico (triagem)",
    }),
    h("div", {
      class: "mail-section-sub",
      text: t(
        "Coucou sorts your Outlook inboxes: VIPs first, then banned words, then your rules. It never deletes a message.",
      ),
    }),
    divider(),
    row(
      t("Sort new messages automatically"),
      t(
        "Only messages that arrive from now on, in every Outlook account. The classic Outlook must be open.",
      ),
      toggle(
        view.settings.autoSort,
        (on) => {
          save({ ...view.settings, autoSort: on });
          view.settings.autoSort = on;
        },
        { labelledByRow: true },
      ),
    ),
  );
  sortCard.classList.add("mail-card");
  if (!view.windows) {
    sortCard.append(
      divider(),
      h("div", {
        class: "mail-section-sub",
        text: t("Outlook is only reached on Windows."),
      }),
    );
  } else if (!view.outlookOpen) {
    sortCard.append(
      divider(),
      h("div", {
        class: "mail-section-sub",
        text: t("Outlook is closed: nothing is sorted until it is open."),
      }),
    );
  }
  sortCard.append(
    h(
      "div",
      { class: "mail-stats" },
      statTile(view.today.sorted, t("sorted today"), "neutral"),
      statTile(view.today.junk, t("sent to Junk"), "warn"),
      statTile(view.today.important, t("marked important"), "ok"),
    ),
  );

  // ── Montagem Master-Detail ─────────────────────────────────────────────────
  const primaryCol = h("div", { class: "mail-primary" });
  const sidebarCol = h("div", {
    class: onMailCraft ? "mail-sidebar mail-sticky-sidebar" : "mail-sidebar",
  });
  if (onMailCraft) {
    primaryCol.append(
      mailCraftTriageCard(view.classified ?? [], {
        backend: cfg.backend,
        onReply: startReplyFromTriage,
      }),
      newslettersCard(),
    );
    sidebarCol.append(inboxCard, draftCard);
    window.setTimeout(() => {
      if (page.isConnected !== false) runConnTest(false);
    }, 0);
  } else {
    sortCard.dataset.anchor = "mail.autosort";
    primaryCol.append(inboxCard, newslettersCard(), draftCard);
    sidebarCol.append(sortCard);
  }
  page.append(h("div", { class: "mail-workbench" }, primaryCol, sidebarCol));

  if (view.sent.length > 0) {
    const sentHead = h(
      "div",
      { class: "mail-journal-head" },
      label(t("Sent by Coucou")),
      h("span", { class: "mail-chips-count", text: `${view.sent.length}` }),
    );
    page.append(sentHead);
    const sentList = card();
    sentList.classList.add("mail-card");
    sentList.classList.add("mail-activity-card");
    view.sent.forEach((e, i) => {
      if (i > 0) sentList.append(divider());
      sentList.append(
        h(
          "div",
          { class: "hub-list-row mail-journal" },
          h("b", { text: e.to.join(", ") }),
          h("span", { class: "grow mail-dim", text: e.subject }),
          e.attachments.length > 0
            ? h("span", {
                class: "mail-dim",
                text: `Anexo: ${e.attachments.join(", ")}`,
              })
            : h("span"),
          h("span", { class: "mail-ts", text: time(e.date, true) }),
        ),
      );
    });
    page.append(sentList);
  }

  // O diário registra só o que a triagem do Outlook fez; no MailCraft nada é movido automaticamente.
  if (onMailCraft && view.journal.length === 0) return;
  const journalHead = h(
    "div",
    { class: "mail-journal-head" },
    label(t("Journal")),
  );
  if (view.journal.length > 0) {
    journalHead.append(
      button(
        t("Clear"),
        () => {
          void MailBridge.clearJournal().then(redraw);
        },
        "",
        true,
      ),
    );
  }
  page.append(journalHead);
  const journal = card();
  journal.classList.add("mail-card");
  journal.classList.add("mail-activity-card");
  if (view.journal.length === 0) {
    const emptyCard = emptyState(
      "Nenhuma atividade registrada",
      t(
        "Nothing sorted yet. What Coucou does to your messages shows up here, with an Undo.",
      ),
      [
        button(
          "Configurar regras",
          () => ctx.navigate("mailRules"),
          "primary",
          true,
        ),
      ],
    );
    emptyCard.classList.add("hub-state-compact");
    journal.append(h("div", { class: "mail-empty-inline" }, emptyCard));
  }
  view.journal.forEach((e, i) => {
    if (i > 0) journal.append(divider());
    const undo = e.undone
      ? h("span", { class: "mail-ts", text: t("Undone") })
      : button(
          t("Undo"),
          () => void MailBridge.undo(e.id).then(redraw),
          "",
          true,
        );
    journal.append(
      h(
        "div",
        { class: "hub-list-row mail-journal" },
        h(
          "div",
          { class: "grow" },
          h(
            "div",
            {},
            h("b", { text: nameOf(e.sender) }),
            h("span", { class: "mail-dim", text: `  ${e.subject}` }),
          ),
          h("div", {
            class: "mail-dim small",
            text: `${journalLine(e.action)} · ${reasonLine(e.reason)}`,
          }),
        ),
        h("span", { class: "mail-ts", text: time(e.date) }),
        undo,
      ),
    );
  });
  page.append(journal);
}

// ── Regras ───────────────────────────────────────────────────────────────────

type Kind = "junk" | "important" | "read" | "move";

function actionToKind(action: MailAction): Kind {
  switch (action.kind) {
    case "junk":
      return "junk";
    case "important":
      return "important";
    case "markRead":
      return "read";
    case "move":
      return "move";
  }
}

function buildActionFromDraft(kind: Kind, mailbox: string): MailAction | null {
  switch (kind) {
    case "junk":
      return { kind: "junk" };
    case "important":
      return { kind: "important" };
    case "read":
      return { kind: "markRead" };
    case "move": {
      const trimmed = mailbox.trim();
      return trimmed ? { kind: "move", mailbox: trimmed } : null;
    }
  }
}

function buildRuleProposalInspector(
  proposal: MailRuleProposal,
  onDiscard: () => void,
  onConfirm: (rule: MailRule) => void,
): HTMLElement {
  let draftName = proposal.rule.name;
  let draftConditions: { field: MailField; value: string }[] =
    proposal.rule.conditions.length > 0
      ? proposal.rule.conditions.map((c) => ({ ...c }))
      : [{ field: "subject", value: "" }];
  let draftKind: Kind = actionToKind(proposal.rule.action);
  let draftMailbox =
    proposal.rule.action.kind === "move" ? proposal.rule.action.mailbox : "";

  const nameField = textInput("Nome da regra", {
    value: draftName,
    placeholder: "Nome da regra",
    inputClass: "mail-rule-inspector-input",
    fieldClass: "mail-rule-inspector-field",
    labelClass: "mail-rule-inspector-label",
    onInput: (val) => {
      draftName = val;
    },
  });

  const ambiguityBox = fieldErrorSlot({
    class: "mail-rule-ambiguity-banner",
    politeness: "assertive",
    hideWhenEmpty: true,
    idPrefix: "mail-rule-err",
  });

  const condList = h("div", { class: "mail-rule-cond-list" });
  let conditionInputs: HTMLInputElement[] = [];

  const mailboxInput = h("input", {
    type: "text",
    class: "hub-input mail-rule-inspector-mailbox",
    value: draftMailbox,
    placeholder: "Nome da pasta",
    "aria-label": "Pasta de destino",
  }) as HTMLInputElement;
  mailboxInput.value = draftMailbox;
  mailboxInput.style.display = draftKind === "move" ? "" : "none";
  mailboxInput.addEventListener("input", () => {
    draftMailbox = mailboxInput.value;
    syncValidation();
  });

  const actionSelect = select<Kind>(
    [
      ["move", "Mover para pasta"],
      ["important", "Marcar como importante"],
      ["junk", "Mover para o lixo"],
      ["read", "Marcar como lida"],
    ],
    draftKind,
    (k) => {
      draftKind = k;
      mailboxInput.style.display = k === "move" ? "" : "none";
      syncValidation();
      if (k === "move" && !draftMailbox.trim()) {
        mailboxInput.focus();
      }
    },
    "Ação da regra",
  );
  actionSelect.classList.add("mail-rule-inspector-select");

  const discardBtn = button("Descartar", onDiscard);
  const confirmBtn = button(
    "Confirmar regra",
    () => {
      const cleanedConditions = draftConditions
        .map((c) => ({ field: c.field, value: c.value.trim() }))
        .filter((c) => c.value.length > 0);
      const compiledAction = buildActionFromDraft(draftKind, draftMailbox);
      if (
        cleanedConditions.length === 0 ||
        cleanedConditions.length !== draftConditions.length ||
        !compiledAction
      ) {
        syncValidation();
        if (draftKind === "move" && !draftMailbox.trim()) {
          mailboxInput.focus();
        } else {
          const firstEmptyCond = conditionInputs.find(
            (input) => !input.value.trim(),
          );
          firstEmptyCond?.focus?.();
        }
        return;
      }
      const first = cleanedConditions[0];
      const finalName =
        draftName.trim() || ruleName(first.field, first.value, compiledAction);
      onConfirm({
        id:
          proposal.rule.id ||
          `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`,
        name: finalName,
        enabled: true,
        conditions: cleanedConditions,
        action: compiledAction,
      });
    },
    "primary",
  ) as HTMLButtonElement;

  const syncValidation = () => {
    const missingMailbox = draftKind === "move" && !draftMailbox.trim();
    const hasEmptyCondition =
      draftConditions.length === 0 ||
      draftConditions.some((c) => !c.value.trim());

    mailboxInput.classList.toggle("is-missing", missingMailbox);

    const invalidControls: Element[] = [];
    if (missingMailbox) invalidControls.push(mailboxInput);
    for (const valInput of conditionInputs) {
      const missingCond = !valInput.value.trim();
      valInput.classList.toggle("is-missing", missingCond);
      if (missingCond) invalidControls.push(valInput);
    }

    const notes = [...proposal.ambiguities];
    if (
      missingMailbox &&
      !notes.some((n) => n.toLowerCase().includes("pasta"))
    ) {
      notes.push("Informe o nome da pasta de destino antes de confirmar.");
    }
    if (
      hasEmptyCondition &&
      !notes.some((n) => n.toLowerCase().includes("condição"))
    ) {
      notes.push("Preencha o valor de todas as condições antes de confirmar.");
    }

    if (notes.length > 0) {
      ambiguityBox.show(notes.join(" "), {
        controls: invalidControls,
        children: notes.map((note) =>
          h("p", { class: "mail-rule-ambiguity-line", text: note }),
        ),
        replaceContent: true,
      });
    } else {
      ambiguityBox.clear();
    }

    confirmBtn.disabled = missingMailbox || hasEmptyCondition;
  };

  const renderConditions = () => {
    conditionInputs = [];
    draftConditions.forEach((cond, idx) => {
      const fieldSel = select<MailField>(
        MAIL_FIELDS.map((f) => [f, fieldTitle(f)] as [MailField, string]),
        cond.field,
        (f) => {
          draftConditions[idx].field = f;
        },
        `Campo da condição ${idx + 1}`,
      );
      fieldSel.classList.add("mail-rule-cond-field");

      const valInput = h("input", {
        type: "text",
        class: "hub-input mail-rule-cond-value",
        value: cond.value,
        placeholder: "termo, domínio ou endereço",
        "aria-label": `Valor da condição ${idx + 1}`,
      }) as HTMLInputElement;
      valInput.value = cond.value;
      valInput.classList.toggle("is-missing", !cond.value.trim());
      conditionInputs.push(valInput);
      valInput.addEventListener("input", () => {
        draftConditions[idx].value = valInput.value;
        valInput.classList.toggle("is-missing", !valInput.value.trim());
        syncValidation();
      });

      const removeBtn = iconButton("x", `Remover condição ${idx + 1}`, () => {
        if (draftConditions.length <= 1) return;
        draftConditions = draftConditions.filter((_, i) => i !== idx);
        drawConditions();
        syncValidation();
      }) as HTMLButtonElement;
      removeBtn.classList.add("mail-rule-cond-remove");
      removeBtn.disabled = draftConditions.length <= 1;

      condList.append(
        h(
          "div",
          { class: "mail-rule-cond-row" },
          fieldSel,
          h("span", { class: "mail-rule-op", text: "contém" }),
          valInput,
          removeBtn,
        ),
      );
    });
  };
  const drawConditions = () =>
    redrawPreservingFocus(condList, renderConditions, {
      fallback: () => addCondBtn,
    });

  const addCondBtn = h("button", {
    type: "button",
    class: "mail-rule-add-cond",
    text: "+ Adicionar condição",
    onclick: () => {
      draftConditions = [...draftConditions, { field: "subject", value: "" }];
      drawConditions();
      syncValidation();
      const inputs = condList.querySelectorAll?.("input");
      const last = inputs?.[inputs.length - 1] as HTMLElement | undefined;
      last?.focus?.();
    },
  });

  drawConditions();
  syncValidation();

  const inspector = h(
    "aside",
    {
      class: "hub-card mail-card mail-rule-inspector",
      "aria-label": "Revisar regra proposta",
    },
    h(
      "div",
      { class: "mail-rule-inspector-head" },
      h("h2", {
        class: "mail-section-title",
        text: "Revisar regra proposta",
      }),
      h(
        "div",
        { class: "mail-rule-inspector-meta" },
        h("span", {
          class: "mail-rule-inspector-badge",
          text: "Nada é salvo até você confirmar",
        }),
        proposal.source === "fallback"
          ? h("span", {
              class: "mail-rule-inspector-source",
              text: "Analisada localmente",
            })
          : null,
      ),
    ),
    h("blockquote", {
      class: "mail-rule-quote",
      text: `“${proposal.originalSentence}”`,
    }),
    ambiguityBox.el,
    nameField.el,
    h(
      "div",
      { class: "mail-rule-inspector-field" },
      h("h3", {
        class: "mail-rule-inspector-label",
        text: "Condições (todas devem bater)",
      }),
      condList,
      addCondBtn,
    ),
    h(
      "div",
      { class: "mail-rule-inspector-field" },
      h("h3", {
        class: "mail-rule-inspector-label",
        text: "Ação",
      }),
      h("div", { class: "mail-rule-action-row" }, actionSelect, mailboxInput),
    ),
    h("div", { class: "mail-rule-inspector-foot" }, discardBtn, confirmBtn),
  );

  inspector.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onDiscard();
    }
  });

  return inspector;
}

export async function mailRulesPage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("mail-page");
  const rulesTitle = t("Rules");
  const rulesSubtitle = t(
    "If a message matches, Coucou does the action. The first rule that matches wins; VIPs and banned words come before.",
  );
  const view = await loadTriageOrRenderError(
    page,
    ctx,
    "mailRules",
    rulesTitle,
    rulesSubtitle,
  );
  if (!view) return;
  const redraw = () => ctx.navigate("mailRules");
  page.append(ctx.hero("mailRules", rulesTitle, rulesSubtitle, [], true));
  const hint = autoSortHint(view, redraw);
  if (hint) page.append(hint);

  let activeProposal: MailRuleProposal | null = null;
  let manualOpen = false;
  let proposing = false;

  const nlInput = input(
    "Ex: newsletter de banco vai para Arquivo",
    () => void propose(),
    "Nova regra em português",
  );
  nlInput.id = "mail-rule-nl-input";
  nlInput.classList.add("mail-rule-nl-input");

  const composerFeedback = alertBanner({
    class: "mail-rule-composer-feedback",
    silent: true,
  });
  composerFeedback.hidden = true;
  composerFeedback.style.display = "none";

  const showComposerError = (msg: string) => {
    composerFeedback.textContent = msg;
    composerFeedback.hidden = !msg;
    composerFeedback.style.display = msg ? "" : "none";
    if (msg) announce(msg, { politeness: "assertive" });
  };

  const proposeBtn = button(
    "Propor regra",
    () => void propose(),
    "primary",
  ) as HTMLButtonElement;

  const manualToggle = disclosureButton({
    expanded: false,
    text: "Usar formulário manual",
    attrs: {
      class: "mail-rule-manual-toggle",
    },
    onClick: () => {
      manualOpen = !manualOpen;
      setExpanded(manualToggle, manualOpen, {
        controls: builderCard,
        controlsIdPrefix: "mail-rule-builder",
        syncTarget: "hidden",
      });
      builderCard.style.display = manualOpen ? "" : "none";
      manualToggle.textContent = manualOpen
        ? "Ocultar formulário manual"
        : "Usar formulário manual";
      if (manualOpen) value.focus();
    },
  });

  const composerCard = card(
    h("label", {
      class: "mail-rule-composer-label",
      for: "mail-rule-nl-input",
      text: "Nova regra em português",
    }),
    h(
      "div",
      { class: "mail-rule-composer-row" },
      nlInput,
      h(
        "div",
        { class: "mail-rule-composer-actions" },
        proposeBtn,
        manualToggle,
      ),
    ),
    composerFeedback,
  );
  composerCard.classList.add("mail-card", "mail-rule-composer");

  const propose = async () => {
    if (proposing) return;
    const sentence = nlInput.value.trim();
    if (!sentence) {
      showComposerError("Descreva a regra em português antes de propor.");
      nlInput.focus();
      return;
    }
    showComposerError("");
    proposing = true;
    proposeBtn.disabled = true;
    proposeBtn.textContent = "Propondo…";
    try {
      const proposal = await MailBridge.proposeRule(sentence);
      activeProposal = proposal;
      drawSide();
      announce("Proposta de regra pronta para revisão.", {
        politeness: "polite",
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : "Não foi possível gerar a proposta de regra.";
      showComposerError(message);
    } finally {
      proposing = false;
      proposeBtn.disabled = false;
      proposeBtn.textContent = "Propor regra";
    }
  };

  let field: MailField = "sender";
  let kind: Kind = "junk";
  const value = input(
    t("newsletter, @shop.com, invoice…"),
    () => add(),
    t("newsletter, @shop.com, invoice…"),
  );
  value.classList.add("mail-rule-value");
  const mailbox = input(t("Mailbox name"), () => add(), t("Mailbox name"));
  mailbox.classList.add("mail-rule-mailbox");
  mailbox.style.display = "none";

  const action = (): MailAction | null =>
    buildActionFromDraft(kind, mailbox.value);

  const add = () => {
    const v = value.value.trim();
    const a = action();
    if (!v) {
      value.focus();
      return;
    }
    if (!a) {
      mailbox.focus();
      return;
    }
    const rules = [
      ...view.settings.rules,
      {
        id: `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`,
        name: ruleName(field, v, a),
        enabled: true,
        conditions: [{ field, value: v }],
        action: a,
      },
    ];
    view.settings = { ...view.settings, rules };
    save(view.settings);
    value.value = "";
    mailbox.value = "";
    drawRules();
    if (!activeProposal) drawSide();
  };
  const fields = select(
    MAIL_FIELDS.map((f) => [f, fieldTitle(f)] as [MailField, string]),
    field,
    (f) => (field = f),
    t("If"),
  );
  fields.classList.add("mail-rule-select");

  const kinds = select<Kind>(
    [
      ["junk", ruleLine({ kind: "junk" })],
      ["important", ruleLine({ kind: "important" })],
      ["read", ruleLine({ kind: "markRead" })],
      ["move", t("Move to mailbox…")],
    ],
    kind,
    (k) => {
      kind = k;
      mailbox.style.display = k === "move" ? "" : "none";
    },
    t("Then"),
  );
  kinds.classList.add("mail-rule-select");

  const builderCard = card(
    h(
      "div",
      { class: "mail-rule-grid" },
      h("b", { class: "mail-if", text: t("If") }),
      fields,
      h("span", { class: "mail-rule-connector", text: t("contains") }),
      value,
      h("b", { class: "mail-if", text: t("Then") }),
      kinds,
      h(
        "div",
        { class: "mail-rule-then-tail" },
        mailbox,
        button(t("Add"), add, "primary"),
      ),
    ),
  );
  builderCard.classList.add("mail-rule-builder");
  setExpanded(manualToggle, false, {
    controls: builderCard,
    controlsIdPrefix: "mail-rule-builder",
    syncTarget: "hidden",
  });
  builderCard.style.display = "none";

  const list = card();
  list.classList.add("mail-card");
  list.dataset.anchor = "mail.rules";

  const renderRules = () => {
    if (view.settings.rules.length === 0) {
      const emptyCard = emptyState(
        "Nenhuma regra criada",
        t(
          "No rules yet. Example: if the sender contains “newsletter”, move to Junk.",
        ),
        [
          button(
            "Criar primeira regra",
            () => {
              scrollIntoViewRespectingMotion(composerCard, {
                block: "center",
              });
              nlInput.focus();
            },
            "",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      list.append(emptyCard);
      return;
    }
    const activeCount = view.settings.rules.filter((r) => r.enabled).length;
    list.append(
      h(
        "div",
        { class: "mail-section-head mail-rules-head" },
        h("h2", {
          class: "mail-section-title",
          text: `Regras configuradas (${view.settings.rules.length})`,
        }),
        h("span", {
          class: "mail-chips-count",
          text: `${activeCount} ${activeCount === 1 ? "ativa" : "ativas"}`,
        }),
      ),
    );
    view.settings.rules.forEach((r, idx) => {
      if (idx > 0) list.append(divider());
      const actionTone =
        r.action.kind === "junk"
          ? "warn"
          : r.action.kind === "important"
            ? "accent"
            : "neutral";
      const rowContent =
        r.conditions.length > 0
          ? (() => {
              const summary = h("div", { class: "mail-rule-summary grow" });
              r.conditions.forEach((cond, cIdx) => {
                if (cIdx > 0) {
                  summary.append(
                    h("span", { class: "mail-rule-join", text: "e" }),
                  );
                }
                summary.append(
                  h("span", {
                    class: "mail-rule-field-tag",
                    text: fieldTitle(cond.field),
                  }),
                  h("span", {
                    class: "mail-rule-op",
                    text: t("contains"),
                  }),
                  h("code", { class: "mail-rule-term", text: cond.value }),
                );
              });
              summary.append(
                h("span", {
                  class: "mail-rule-arrow",
                  text: "→",
                  "aria-hidden": "true",
                }),
                h("span", {
                  class: `mail-rule-outcome ${actionTone}`,
                  text: ruleLine(r.action),
                }),
              );
              return summary;
            })()
          : h("span", { class: "grow", text: r.name });

      const ruleContext = r.name.trim() || ruleLine(r.action);
      const delBtn = iconButton(
        "trash",
        contextualLabel(t("Delete"), ruleContext),
        () => {
          view.settings = {
            ...view.settings,
            rules: view.settings.rules.filter((x) => x.id !== r.id),
          };
          save(view.settings);
          drawRules();
          if (!activeProposal) drawSide();
        },
      );
      delBtn.classList.add("mail-delete-btn");
      delBtn.setAttribute("data-focus-key", `mail-rule-delete-${r.id}`);

      const ruleToggle = toggle(
        r.enabled,
        (on) => {
          view.settings = {
            ...view.settings,
            rules: view.settings.rules.map((x) =>
              x.id === r.id ? { ...x, enabled: on } : x,
            ),
          };
          save(view.settings);
          drawRules();
          if (!activeProposal) drawSide();
        },
        contextualLabel("Ativar regra", ruleContext),
      );
      ruleToggle.setAttribute("data-focus-key", `mail-rule-toggle-${r.id}`);

      const rowEl = h(
        "div",
        {
          class: r.enabled
            ? "hub-list-row mail-rule-row"
            : "hub-list-row mail-rule-row is-paused",
        },
        ruleToggle,
        rowContent,
        !r.enabled
          ? h("span", { class: "mail-rule-paused-tag", text: "Pausada" })
          : null,
        delBtn,
      );
      list.append(rowEl);
    });
  };
  const drawRules = () =>
    redrawPreservingFocus(list, renderRules, { fallback: () => nlInput });

  const sideSlot = h("div", { class: "mail-triage-side" });
  const mainCol = h(
    "div",
    { class: "mail-triage-main" },
    composerCard,
    builderCard,
    list,
  );
  const workbench = h(
    "div",
    { class: "mail-triage-workbench" },
    mainCol,
    sideSlot,
  );

  const renderSide = () => {
    if (activeProposal) {
      workbench.classList.add("has-proposal");
      const inspector = buildRuleProposalInspector(
        activeProposal,
        () => {
          activeProposal = null;
          drawSide();
          nlInput.focus();
          announce("Proposta de regra descartada.", {
            politeness: "polite",
          });
        },
        (confirmedRule) => {
          view.settings = {
            ...view.settings,
            rules: [...view.settings.rules, confirmedRule],
          };
          save(view.settings);
          activeProposal = null;
          nlInput.value = "";
          drawRules();
          drawSide();
          nlInput.focus();
          announce("Regra confirmada e salva.", { politeness: "polite" });
        },
      );
      sideSlot.append(inspector);
      return;
    }
    workbench.classList.remove("has-proposal");
    sideSlot.append(triageAside(ctx, "mailRules", view));
  };
  const drawSide = () =>
    redrawPreservingFocus(sideSlot, renderSide, { fallback: () => nlInput });

  drawRules();
  drawSide();
  page.append(workbench);
}

// ── Palavras proibidas e VIPs ────────────────────────────────────────────────

function chipsPage(
  page: HTMLElement,
  ctx: HubContext,
  view: TriageView,
  id: "mailBanned" | "mailVIP",
  key: "banned" | "vip",
  placeholder: string,
  empty: string,
  _color: string,
  asideTitle: string,
  asideTips: string[],
) {
  const hint = autoSortHint(view, () => ctx.navigate(id));
  if (hint) page.append(hint);
  const countEl = h("span", { class: "mail-chips-count" });
  const chips = h("div", { class: "hub-chips mail-token-list" });
  const feedback = liveBannerSlot({
    class: "mail-status-line",
    emptyClass: "is-empty",
    politeness: "polite",
  });
  const field = input(placeholder, () => add(), placeholder);
  field.classList.add("mail-chips-input");
  field.addEventListener("input", () => {
    if (!feedback.el.classList.contains("is-empty")) {
      feedback.clear();
    }
  });

  const add = () => {
    const w = field.value.trim();
    const list = view.settings[key];
    if (!w) {
      field.focus();
      return;
    }
    if (list.some((x) => x.toLowerCase() === w.toLowerCase())) {
      feedback.show(`“${w}” já está na lista.`, {
        class: "mail-status-line",
        politeness: "polite",
        force: true,
      });
      field.focus();
      return;
    }
    view.settings = { ...view.settings, [key]: [...list, w] };
    save(view.settings);
    field.value = "";
    feedback.clear();
    draw();
  };
  const renderChips = () => {
    const list = view.settings[key];
    countEl.textContent = `${list.length} ${list.length === 1 ? "item" : "itens"}`;
    if (list.length === 0) {
      const emptyCard = emptyState(
        key === "vip" ? "Nenhum remetente VIP" : "Nenhuma palavra bloqueada",
        empty,
        [button(t("Add"), () => field.focus?.(), "", true)],
      );
      emptyCard.classList.add("hub-state-compact");
      chips.append(emptyCard);
      return;
    }
    const dotTone = key === "vip" ? "accent" : "warn";
    for (const w of list) {
      const remove = h("button", {
        type: "button",
        class: "hit-target",
        title: `${t("Delete")} ${w}`,
        "aria-label": `${t("Delete")} ${w}`,
      });
      remove.append(icon("x"));
      remove.addEventListener("click", () => {
        view.settings = {
          ...view.settings,
          [key]: view.settings[key].filter((x) => x !== w),
        };
        save(view.settings);
        draw();
      });
      const textCls = w.includes("@")
        ? "mail-token-text mono"
        : "mail-token-text";
      chips.append(
        h(
          "span",
          { class: "hub-chip mail-token-chip" },
          h("span", {
            class: `mail-token-dot ${dotTone}`,
            "aria-hidden": "true",
          }),
          h("span", { class: textCls, text: w }),
          remove,
        ),
      );
    }
  };
  const draw = () =>
    redrawPreservingFocus(chips, renderChips, { fallback: () => field });

  const chipsCard = card(
    h(
      "div",
      { class: "mail-chips-head" },
      field,
      countEl,
      button(t("Add"), add, "primary"),
    ),
    feedback.el,
    divider(),
    chips,
  );
  chipsCard.classList.add("mail-chips-card");
  chipsCard.dataset.anchor = id === "mailBanned" ? "mail.banned" : "mail.vip";

  const tipsCard = card(
    h("h2", { class: "mail-section-title", text: asideTitle }),
    ...asideTips.map((tip) => h("p", { class: "mail-aside-tip", text: tip })),
  );
  tipsCard.classList.add("mail-card");
  tipsCard.classList.add("mail-aside-card");

  const mainCol = h("div", { class: "mail-triage-main" }, chipsCard);
  const sideCol = h(
    "div",
    { class: "mail-triage-side" },
    triageAside(ctx, id, view),
    tipsCard,
  );
  page.append(h("div", { class: "mail-triage-workbench" }, mainCol, sideCol));
  draw();
}

export async function mailBannedPage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("mail-page");
  const bannedTitle = t("Banned words");
  const bannedSubtitle = t(
    "A message whose sender, subject or text holds one of these words or addresses goes straight to Junk. Whole words only: “sale” does not catch “Salesforce”.",
  );
  const view = await loadTriageOrRenderError(
    page,
    ctx,
    "mailBanned",
    bannedTitle,
    bannedSubtitle,
  );
  if (!view) return;
  page.append(ctx.hero("mailBanned", bannedTitle, bannedSubtitle, [], true));
  chipsPage(
    page,
    ctx,
    view,
    "mailBanned",
    "banned",
    t("A word, a phrase or an address"),
    t(
      "No banned words. Add a word, or click “Always ignore this sender” on a message in the island.",
    ),
    LUMEN_WINDOWS ? "#FF5A4E" : "#FF453A",
    "Como o bloqueio combina termos",
    [
      "Palavras inteiras apenas: “promo” nunca bloqueia “promoção”.",
      "Você também pode adicionar endereços completos ou usar “Sempre ignorar este remetente” pela Ilha.",
    ],
  );
}

export async function mailVIPPage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("mail-page");
  const vipTitle = t("VIP");
  const vipSubtitle = t(
    "Messages from these addresses or domains are always flagged important, and no rule ever moves them.",
  );
  const view = await loadTriageOrRenderError(
    page,
    ctx,
    "mailVIP",
    vipTitle,
    vipSubtitle,
  );
  if (!view) return;
  page.append(ctx.hero("mailVIP", vipTitle, vipSubtitle, [], true));
  chipsPage(
    page,
    ctx,
    view,
    "mailVIP",
    "vip",
    t("paul@client.com or @client.com"),
    t("No VIPs yet. Add an address, or a whole domain with @."),
    LUMEN_WINDOWS ? "#E99A3D" : "#F5A524",
    "Dicas de remetentes VIP",
    [
      "Use um endereço exato (ex.: ana@cliente.exemplo) para contatos individuais.",
      "Use @dominio.com para proteger toda a empresa ou equipe acima de qualquer regra.",
    ],
  );
}
