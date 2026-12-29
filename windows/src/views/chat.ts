// Chat view — DOM port of PromptView / ChatBubble / TypingDotsView /
// ModelPickerView from IslandViewContent.swift.
//
// Answers are rendered as Markdown (markdown.ts). A local model streams its
// answer: Rust sends `chat-delta` events with the text visible so far. The
// model name above the text field opens the picker: provider chips, then the
// models of the chosen provider, asked for only once it is picked.

import { redrawPreservingFocus } from "./a11y";
import {
  h,
  svg,
  clear,
  describeControl,
  disclosureButton,
  iconButton,
  scrollableRegion,
  setExpanded,
  setPressed,
  toggleButton,
} from "./dom";
import { announce, liveBannerSlot, statusBanner } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { dictateButton } from "./dictate";
import { ICONS } from "./icons";
import { renderMarkdown } from "./markdown";
import {
  Bridge,
  MochiBridge,
  onEvent,
  type ChatAttachmentRef,
  type ChatContext,
  type ModelInfo,
} from "../core/bridge";
import { questionContext } from "../chat/question";
import {
  activeModel,
  pickModel,
  providerDef,
  visibleProviders,
  withModel,
  type ProviderDef,
} from "../core/providers";
import { Sound } from "../core/sound";
import { washRGBA } from "../core/layout";
import {
  chipLabel,
  loadSubscriptions,
  subscribedProviders,
  subscription,
} from "../core/subscriptions";
import {
  MOCHI_RUN_DONE_PHASE,
  MOCHI_RUN_FAILED_PHASE,
  MOCHI_RUN_LABEL_KEY,
  MOCHI_RUN_THINKING_PHASE,
  State,
  type ChatMessage,
  type MochiDeferredOutcomePayload,
  type MochiDeferredOutcomeStatus,
  type MochiQueuedMessage,
  type MochiRunStatePayload,
} from "../core/state";
import type { ViewHost } from "./views";
import { N_, t, tl } from "../i18n/runtime";
import { HOST_OS } from "../core/pills";
import { MailChat, splitPlan } from "../core/mail";
import { mailPlanCard, pruneMailPlans } from "./mailplan";
import { splitReceipt, splitTodoProposal } from "../core/tasks";
import { chatTodoListCard, chatTodoProposalCard } from "./tasks";
import { attachPicker } from "./attach";
import { buildHistoryDrawer } from "./chat-history";
import { fazerPorMim, type MensagemFazerPorMim } from "./fazer-por-mim";
import {
  formatPreparedActionPrompt,
  sourceLabel,
  type PreparedActionChatContext,
} from "../core/esperando-voce";

/** Remove blocos intermediários `<mochi_tool_call>` e `<mochi_tool_result>` da interface. */
export function stripMochiToolMarkup(raw: string): string {
  return raw
    .replace(/<mochi_tool_call>[\s\S]*?<\/mochi_tool_call>/g, "")
    .replace(/<mochi_tool_call>[\s\S]*$/g, "")
    .replace(/<mochi_tool_result\b[^>]*>[\s\S]*?<\/mochi_tool_result>/g, "")
    .replace(/<mochi_tool_result\b[\s\S]*$/g, "")
    .trim();
}

const STRINGS = {
  placeholderFirst: N_("Ask me anything…"),
  placeholderNext: N_("Continue…"),
  send: N_("Send"),
  switchModel: N_("Switch provider or model"),
  noModel: N_("Choose a model"),
  loading: N_("Loading models…"),
  noKey: N_("No API key — add it in Settings."),
  noChatGpt: "Conecte uma conta ChatGPT com acesso ao plano em Configurações.",
  openSettings: N_("Open Settings"),
  retry: N_("Try again"),
  switchModelAction: N_("Switch model"),
  dismiss: N_("Discard"),
  cancel: N_("Cancel"),
  cancelTitle: N_("Cancel execution"),
  pause: N_("Pause"),
  paused: N_("Paused"),
  pauseTitle: N_("Pause or resume assistant actions"),
  copy: N_("Copy"),
  copied: N_("Copied"),
  edit: N_("Edit"),
  regenerate: N_("Regenerate"),
  resend: N_("Resend"),
};

const QUEUE_COPY = {
  header: "Na fila · Entra no próximo passo",
  sendNow: "Enviar agora",
  remove: "Remover",
};

const DEFERRED_OUTCOME_FALLBACK: Record<MochiDeferredOutcomeStatus, string> = {
  succeeded: "Ação concluída.",
  verification_failed: "Falha na verificação pós-execução.",
  execution_failed: "Falha ao executar a ação.",
  denied: "Ação negada.",
  timed_out: "Ação expirada por tempo limite.",
  cancelled: "Ação cancelada.",
  paused: "Ação bloqueada pela pausa rápida.",
};

function deferredOutcomeTone(
  status: MochiDeferredOutcomeStatus,
): "ok" | "fail" | "warn" {
  if (status === "succeeded") return "ok";
  if (status === "verification_failed" || status === "execution_failed") {
    return "fail";
  }
  return "warn";
}

let nextId = 1;
let queueTitleSeq = 0;

interface BubbleHandlers {
  busy: boolean;
  onRegenerate(index: number): void;
  onEditSave(index: number, nextText: string): void;
  onEditOpen(cancel: (restoreFocus?: boolean) => boolean): void;
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function copyActionButton(text: string): HTMLButtonElement {
  const btn = iconButton(
    tl(STRINGS.copy),
    { class: "chat-action-btn chat-action-copy", title: tl(STRINGS.copy) },
    svg(ICONS.copy, 11),
  );
  let timer: number | undefined;
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!(await writeClipboard(text))) return;
    btn.replaceChildren(svg(ICONS.check, 11, { stroke: 2.2 }));
    btn.classList.add("done");
    const copiedLabel = t(STRINGS.copied);
    btn.title = copiedLabel;
    btn.setAttribute("aria-label", copiedLabel);
    announce(copiedLabel, { politeness: "polite" });
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      btn.replaceChildren(svg(ICONS.copy, 11));
      btn.classList.remove("done");
      const copyLabel = t(STRINGS.copy);
      btn.title = copyLabel;
      btn.setAttribute("aria-label", copyLabel);
    }, 1500);
  });
  return btn;
}

function bubble(
  message: ChatMessage,
  index: number,
  handlers: BubbleHandlers,
): HTMLElement {
  if (message.role === "user") {
    const textEl = h("div", { class: "bubble", text: message.content });
    const copyBtn = copyActionButton(message.content);
    const editBtn = iconButton(
      tl(STRINGS.edit),
      {
        class: "chat-action-btn chat-action-edit",
        title: tl(STRINGS.edit),
        disabled: handlers.busy,
      },
      svg(ICONS.pencil, 11, { stroke: 1.8 }),
    );
    const actions = h("div", { class: "chat-actions" }, copyBtn, editBtn);
    const row = h("div", { class: "chat-row user" }, textEl, actions);

    let closeEditor: ((restoreFocus?: boolean) => boolean) | null = null;
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (editBtn.disabled) return;
      if (closeEditor) {
        closeEditor(true);
        return;
      }

      const editor = h("textarea", {
        class: "chat-edit-input",
        rows: String(
          Math.min(6, Math.max(2, message.content.split("\n").length)),
        ),
        "aria-label": tl(STRINGS.edit),
      }) as HTMLTextAreaElement;
      editor.value = message.content;

      let open = true;
      const finish = (restoreFocus = true): boolean => {
        if (!open) return false;
        open = false;
        if (closeEditor === finish) closeEditor = null;
        form.remove();
        textEl.hidden = false;
        actions.hidden = false;
        row.classList.remove("editing");
        if (restoreFocus) editBtn.focus();
        return true;
      };

      const submitEdit = () => {
        if (saveBtn.disabled) return;
        const nextText = editor.value.trim();
        if (!nextText) return;
        finish(false);
        handlers.onEditSave(index, nextText);
      };

      const cancelBtn = h("button", {
        type: "button",
        class: "chat-edit-btn chat-edit-cancel",
        text: tl(STRINGS.cancel),
        onclick: () => finish(true),
      });
      const saveBtn = h("button", {
        type: "button",
        class: "chat-edit-btn chat-edit-save",
        text: tl(STRINGS.resend),
        disabled: editBtn.disabled,
        onclick: () => submitEdit(),
      });
      const form = h(
        "div",
        { class: "chat-edit-form" },
        editor,
        h("div", { class: "chat-edit-actions" }, cancelBtn, saveBtn),
      );

      form.addEventListener("keydown", (ev) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          finish(true);
        }
      });

      editor.addEventListener("keydown", (ev) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === "Enter" && !ke.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          submitEdit();
          return;
        }
        if (ke.key === "Escape") return;
        ev.stopPropagation();
      });

      closeEditor = finish;
      handlers.onEditOpen((restoreFocus = false) => finish(restoreFocus));
      textEl.hidden = true;
      actions.hidden = true;
      row.classList.add("editing");
      row.append(form);
      editor.focus();
    });

    return row;
  }
  const reply = h("div", { class: "reply" });
  // A mail plan (```coucou-mail) or task proposal (```lumen-todo) renders as a card under the answer.
  const cleanRaw = stripMochiToolMarkup(message.content);
  const { prose, plan } = splitPlan(cleanRaw);
  const { text: withoutReceipt, lines } = splitReceipt(prose);
  const {
    text: cleanProse,
    proposal,
    proposals,
  } = splitTodoProposal(withoutReceipt);
  renderMarkdown(reply, cleanProse);
  if (plan) reply.append(mailPlanCard(`chat-${message.id}`, "", cleanRaw));
  if (proposal) reply.append(chatTodoProposalCard(proposal));
  if (proposals.length > 0) reply.append(chatTodoListCard(proposals));
  // J10.5: o resultado real (lido pelo verify), nunca o que o modelo disse.
  for (const line of lines)
    reply.append(
      h("div", {
        class: `chat-receipt ${line.ok ? "ok" : "fail"}`,
        text: line.texto,
      }),
    );
  const copyBtn = copyActionButton(cleanProse || cleanRaw);
  const regenBtn = iconButton(
    tl(STRINGS.regenerate),
    {
      class: "chat-action-btn chat-action-regenerate",
      title: tl(STRINGS.regenerate),
      disabled: handlers.busy,
      onclick: (e) => {
        e.stopPropagation();
        if (regenBtn.disabled) return;
        handlers.onRegenerate(index);
      },
    },
    svg(ICONS.arrowClockwise, 11, { stroke: 1.8 }),
  );
  const actions = h("div", { class: "chat-actions" }, copyBtn, regenBtn);
  return h("div", { class: "chat-row" }, reply, actions);
}

function typingDots(): HTMLElement {
  return statusBanner(
    {
      class: "chat-row",
      "aria-label": t(MOCHI_RUN_LABEL_KEY[MOCHI_RUN_THINKING_PHASE]),
      silent: true,
    },
    h("div", { class: "typing" }, h("i"), h("i"), h("i")),
  );
}

/** The coloured chip showing what the question is about (a dropped file). */
function contextChip(label: string): HTMLElement {
  const chip = h(
    "div",
    { class: "chip" },
    h("i", { class: "chip-dot" }),
    h("span", { text: label }),
  );
  requestAnimationFrame(() => chip.classList.add("settled"));
  return chip;
}

/** Chip removível com contexto somente leitura de uma ação preparada ("Perguntar à Lúmen"). */
function preparedActionChip(
  ctx: PreparedActionChatContext,
  onRemove: () => void,
): HTMLElement {
  const label = `${sourceLabel(ctx.source)}: ${ctx.title}`;
  const detail = [ctx.context, ctx.draftPreview].filter(Boolean).join(" · ");
  const removeBtn = h(
    "button",
    {
      type: "button",
      class: "chat-action-btn ev-context-remove",
      "aria-label": "Remover contexto da ação preparada",
      title: "Remover contexto",
      onclick: (e) => {
        e.stopPropagation();
        onRemove();
      },
    },
    svg(ICONS.xmark, 10, { stroke: 2 }),
  );
  const chip = h(
    "div",
    {
      class: "chip ev-chat-context-chip",
      title: detail || label,
    },
    h("i", { class: "chip-dot" }),
    h("span", { text: label }),
    removeBtn,
  );
  requestAnimationFrame(() => chip.classList.add("settled"));
  return chip;
}

function saveSettings() {
  void Bridge.saveSettings(State.settings);
}

// ── Model picker ──────────────────────────────────────────────────────────────

interface Picker {
  el: HTMLElement;
  open(): void;
  close(): void;
  readonly isOpen: boolean;
}

/** Provider chips, then the chosen provider's models — ModelPickerView. */
function buildPicker(onChange: () => void): Picker {
  const chips = h("div", { class: "picker-chips" });
  const list = h("div", { class: "picker-list" });
  const el = h(
    "div",
    { class: "picker" },
    chips,
    h("div", { class: "picker-rule" }),
    list,
  );

  /** Models already asked for, by provider; a model server is asked again each time. */
  const cache = new Map<string, ModelInfo[]>();
  let isOpen = false;
  let request = 0;
  let chatGptConnected = false;

  async function refreshChatGptConnected(): Promise<boolean> {
    try {
      const state = await Bridge.chatGptStatus();
      chatGptConnected = Boolean(
        state?.accounts?.some((a) => a.connected && a.planEnabled),
      );
    } catch {
      chatGptConnected = false;
    }
    return chatGptConnected;
  }

  function drawChips() {
    clear(chips);
    for (const p of visibleProviders(
      State.settings,
      subscribedProviders(),
      chatGptConnected,
    )) {
      const on = p.id === State.settings.chatProvider;
      const chip = toggleButton({
        pressed: on,
        attrs: {
          class: "picker-chip",
          style: `--accent:${p.accent}`,
        },
        children: [
          h("i", { class: "picker-dot" }),
          h("span", { text: t(p.name) }),
        ],
      });
      chip.addEventListener("click", () => {
        if (p.id === State.settings.chatProvider) return;
        State.settings = { ...State.settings, chatProvider: p.id };
        saveSettings();
        Sound.play("pop");
        drawChips();
        void loadModels();
        onChange();
      });
      chips.append(chip);
    }
  }

  function status(text: string, withSettings = false, withRetry = false) {
    clear(list);
    const line = statusBanner({ class: "picker-status", text });
    if (withRetry) {
      line.append(
        h("button", {
          type: "button",
          class: "picker-retry",
          text: tl(STRINGS.retry),
          onclick: () => void loadModels(),
        }),
      );
    }
    if (withSettings) {
      line.append(
        h("button", {
          type: "button",
          class: "picker-link",
          text: tl(STRINGS.openSettings),
          onclick: () => void Bridge.openSettingsWindow(),
        }),
      );
    }
    list.append(line);
  }

  function drawModels(p: ProviderDef, models: ModelInfo[]) {
    clear(list);
    // Through a subscription, a tool other than Claude Code uses its own model ("").
    const ownModel = subscription(p.id)?.on && p.id !== "anthropic";
    const current = ownModel ? "" : activeModel(State.settings);
    for (const m of models) {
      const on = m.id === current;
      const row = toggleButton({
        pressed: on,
        attrs: {
          class: "picker-model",
          style: `--accent:${p.accent}`,
          title: m.id,
        },
        children: [
          h("span", { class: "picker-model-name", text: m.label }),
          on ? svg(ICONS.check, 11, { stroke: 2.2 }) : null,
        ],
      });
      row.addEventListener("click", () => {
        if (!m.id) return close();
        State.settings = withModel(State.settings, p.id, m.id);
        saveSettings();
        Sound.play("blip");
        close();
      });
      list.append(row);
    }
    list
      .querySelector(".picker-model.on")
      ?.scrollIntoView({ block: "nearest" });
  }

  async function loadModels() {
    const p = providerDef(State.settings.chatProvider);
    const ticket = ++request;
    const subscribed = subscription(p.id)?.on ?? false;
    const cacheKey = `${p.id}:${subscribed}`;
    const cached = p.urlField ? undefined : cache.get(cacheKey);
    if (cached) {
      drawModels(p, cached);
      return;
    }
    // Nothing is asked of a provider that has no key or connected ChatGPT plan yet.
    if (p.id === "chatgpt") {
      if (!chatGptConnected && !(await refreshChatGptConnected())) {
        if (ticket === request) status(STRINGS.noChatGpt, true);
        return;
      }
    } else if (!subscribed && p.key && !(await Bridge.keyReady(p.key))) {
      if (ticket === request) status(t(STRINGS.noKey), true);
      return;
    }
    if (ticket !== request) return;
    status(t(STRINGS.loading));
    try {
      const models = await Bridge.chatModels(p.id);
      if (ticket !== request) return;
      if (!p.urlField) cache.set(cacheKey, models);
      const keep =
        subscribed && p.id !== "anthropic"
          ? null
          : pickModel(
              p,
              models.map((m) => m.id),
              activeModel(State.settings),
            );
      if (keep && keep !== activeModel(State.settings)) {
        State.settings = withModel(State.settings, p.id, keep);
        saveSettings();
        onChange();
      }
      drawModels(p, models);
    } catch (err) {
      if (ticket === request)
        status(
          userErrorText(
            err,
            "Não foi possível carregar os modelos do provedor.",
            {
              context: "views.chat.models",
            },
          ),
          Boolean(p.key) || p.id === "chatgpt",
          true,
        );
    }
  }

  function open() {
    isOpen = true;
    el.classList.add("on");
    drawChips();
    onChange();
    // Which subscriptions or ChatGPT accounts are active may have changed in Settings: ask, then list.
    void Promise.all([loadSubscriptions(), refreshChatGptConnected()]).then(
      () => {
        if (!isOpen) return;
        drawChips();
        onChange();
        void loadModels();
      },
    );
  }

  function close() {
    isOpen = false;
    request++;
    el.classList.remove("on");
    onChange();
  }

  return {
    el,
    open,
    close,
    get isOpen() {
      return isOpen;
    },
  };
}

// ── View ──────────────────────────────────────────────────────────────────────

/** Onde o chat mora: na ilha (a vista "prompt") ou dentro do painel grande ("Pergunte ao Lumen"). */
export interface PromptOptions {
  /** O chat está à vista agora (na ilha: a vista é "prompt"). */
  active?: () => boolean;
  /** Dentro do painel: um erro fica na faixa do chat em vez de trocar a vista da ilha. */
  embedded?: boolean;
}

/**
 * Coloca um rascunho no campo sem apagar o que o dono já digitou (acrescenta depois).
 * O campo é `type="text"`: quebras de linha viram espaço, para não sumirem sem aviso.
 */
function acrescentaAoCampo(input: HTMLInputElement, texto: string): void {
  const novo = texto.replace(/\s*\r?\n\s*/g, " ").trim();
  const atual = input.value.trim();
  input.value = atual ? `${input.value.trimEnd()} ${novo}` : novo;
}

export function buildPrompt(
  onHeightChange: () => void,
  options: PromptOptions = {},
): ViewHost {
  const active = options.active ?? (() => State.view === "prompt");
  const chipRow = h("div", { class: "chip-row" });
  const log = scrollableRegion(
    h("div", {
      class: "chat-log",
      role: "log",
      "aria-live": "polite",
      "aria-relevant": "additions",
    }),
    "Histórico do chat",
  );
  log.setAttribute("role", "log");
  const input = h("input", {
    type: "text",
    class: "chat-input",
    placeholder: t(STRINGS.placeholderFirst),
    "aria-label": tl(STRINGS.placeholderFirst),
    spellcheck: "false",
  }) as HTMLInputElement;
  const send = h(
    "button",
    {
      type: "button",
      class: "send-btn",
      title: tl(STRINGS.send),
      "aria-label": tl(STRINGS.send),
    },
    svg(ICONS.arrowUp, 11),
  );
  // J10.8: o clipe só existe no Windows (as tarefas e notas são do Lumen).
  const attach =
    HOST_OS === "windows" ? attachPicker(() => onHeightChange()) : null;
  const bar = h(
    "div",
    { class: "chat-bar" },
    input,
    ...(attach ? [attach.button] : []),
    dictateButton(input),
    send,
  );

  const modelDot = h("i", { class: "model-dot" });
  const modelName = h("span", { class: "model-name" });
  const modelBtn = disclosureButton({
    expanded: false,
    activeClass: "open",
    attrs: { class: "model-btn", title: tl(STRINGS.switchModel) },
    children: [modelDot, modelName, svg(ICONS.chevronUpDown, 9, { stroke: 2 })],
  });
  const historyBtn = disclosureButton({
    expanded: false,
    activeClass: "open",
    attrs: {
      class: "chat-history-btn",
      title: "Histórico de conversas",
      "aria-label": "Histórico de conversas",
    },
    children: [
      svg(ICONS.stack, 11),
      h("span", { class: "chat-history-btn-label", text: "Conversas" }),
    ],
  });
  const newChatBtn = h(
    "button",
    {
      type: "button",
      class: "chat-new-btn",
      title: "Nova conversa",
      "aria-label": "Nova conversa",
    },
    svg(ICONS.plus, 11),
  ) as HTMLButtonElement;
  // The Mail switch (classic Outlook, Windows): on, the AI sees the latest messages and may
  // prepare actions on them, which run only after a click on the plan's card.
  const mailBtn = toggleButton({
    pressed: MailChat.on,
    attrs: {
      class: "mail-toggle",
      title: tl(
        "Lets the AI see your latest messages and prepare actions on them. Nothing happens until you click Run.",
      ),
    },
    children: [h("span", { text: "✉" }), h("span", { text: tl("Mail") })],
    onClick: () => {
      MailChat.on = !MailChat.on;
      setPressed(mailBtn, MailChat.on);
    },
  });
  const modelRow = h(
    "div",
    { class: "model-row" },
    historyBtn,
    newChatBtn,
    modelBtn,
  );
  if (HOST_OS === "windows") modelRow.prepend(mailBtn);
  // O agente de desktop e o de navegador só existem no Windows. A tarefa vai ao chat pelo mesmo `submit`.
  const fazer =
    HOST_OS === "windows"
      ? fazerPorMim({
          onChange: () => onHeightChange(),
          enviar: (texto) => void submit(texto),
          ocupado: () => sending,
        })
      : null;
  if (fazer) modelRow.prepend(fazer.button);

  const runStatus = liveBannerSlot({
    tag: "span",
    class: "mochi-run-status",
    politeness: "polite",
  });
  const cancelBtn = h("button", {
    class: "mochi-cancel-btn",
    title: tl(STRINGS.cancelTitle),
    text: tl(STRINGS.cancel),
  });
  const pauseBtn = h("button", {
    class: "mochi-pause-btn",
    title: tl(STRINGS.pauseTitle),
    text: t(STRINGS.pause),
  });
  const statusActions = h(
    "div",
    { class: "mochi-status-actions" },
    cancelBtn,
    pauseBtn,
  );
  const statusRow = h(
    "div",
    { class: "mochi-status-row" },
    runStatus.el,
    statusActions,
  );
  const errorBanner = liveBannerSlot({
    class: "mochi-run-error",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  const deferredOutcomeBanner = liveBannerSlot({
    class: "mochi-deferred-outcome",
    politeness: "polite",
    hideWhenEmpty: true,
  });

  const queueTitleId = `mochi-queue-title-${++queueTitleSeq}`;
  const queueList = h("div", { class: "mochi-queue-list", role: "list" });
  const queueStrip = h(
    "div",
    {
      class: "mochi-queue-strip",
      role: "region",
      "aria-labelledby": queueTitleId,
      hidden: true,
    },
    h(
      "div",
      { class: "mochi-queue-head" },
      h("h3", {
        id: queueTitleId,
        class: "mochi-queue-title",
        text: QUEUE_COPY.header,
      }),
    ),
    queueList,
  );

  const body = h("div", {
    class: options.embedded ? "chat-body embedded" : "chat-body",
  });
  const picker = buildPicker(() => {
    body.classList.toggle("picking", picker.isOpen);
    drawModelButton();
  });
  const historyDrawer = buildHistoryDrawer({
    embedded: Boolean(options.embedded),
    isBusy: () => sending || State.stateOverride === "thinking",
    onToggle: (open) => {
      body.classList.toggle("history-open", open);
      if (open && picker.isOpen) picker.close();
      setExpanded(historyBtn, open, {
        controls: historyDrawer.el,
        activeClass: "open",
      });
      onHeightChange();
    },
    onThreadChanged: () => {
      failedSubmission = null;
      sentCapture = null;
      lastErrorKey = "";
      errorBanner.clear();
      State.applyMochiDeferredOutcome(null);
      lastDeferredOutcomeKey = "";
      deferredOutcomeBanner.clear();
      renderedKey = "";
      onHeightChange();
      if (active() && !historyDrawer.isOpen) input.focus();
    },
    onReturnFocus: () => {
      if (active()) historyBtn.focus();
    },
  });
  setExpanded(modelBtn, false, {
    controls: picker.el,
    controlsIdPrefix: "chat-model-picker",
    activeClass: "open",
  });
  setExpanded(historyBtn, false, {
    controls: historyDrawer.el,
    controlsIdPrefix: "chat-history-drawer",
    activeClass: "open",
  });
  body.append(
    chipRow,
    log,
    picker.el,
    historyDrawer.el,
    statusRow,
    errorBanner.el,
    deferredOutcomeBanner.el,
    modelRow,
  );
  if (attach) body.append(attach.menu, attach.chipRow);
  if (fazer) body.append(fazer.panel);
  body.append(queueStrip, bar);
  void loadSubscriptions().then(() => drawModelButton());

  const card = h("div", { class: "card wash chat-card" }, body);
  card.style.setProperty("--wash", washRGBA("amber"));
  const el = h("div", { class: "view" }, card);

  interface FailedSubmission {
    prompt: string;
    display: string;
    anexo: ChatAttachmentRef | null;
    mailOn: boolean;
    context: ChatContext | null;
    win: typeof State.windowContext;
    preparedAction: PreparedActionChatContext | null;
    fromInput: boolean;
  }

  let sending = false;
  let renderedKey = "";
  // A local model answers token by token: where its text so far is shown.
  let live: HTMLElement | null = null;
  let lastRunStatus = "";
  let lastErrorKey = "";
  let lastDeferredOutcomeKey = "";
  let lastQueueKey = "";
  let lastThreadId: string | null = State.activeThreadId;
  let announcedTyping = false;
  let failedSubmission: FailedSubmission | null = null;
  let interruptingTarget: FailedSubmission | null = null;
  let rewinding = false;
  let cancelActiveEdit: ((restoreFocus?: boolean) => boolean) | null = null;

  function isTurnActive(): boolean {
    return (
      sending ||
      rewinding ||
      State.mochiRunState?.state === MOCHI_RUN_THINKING_PHASE ||
      State.mochiRunState?.state === "awaiting_click" ||
      State.mochiRunState?.state === "executing"
    );
  }

  function renderQueue() {
    const items = State.mochiQueue;
    const key = items.map((item) => `${item.id}:${item.text}`).join("\u001f");
    if (key === lastQueueKey) return;
    lastQueueKey = key;
    redrawPreservingFocus(
      queueList,
      () => {
        if (items.length === 0) {
          queuedPreparedActions.clear();
          queueStrip.hidden = true;
          return;
        }
        queueStrip.hidden = false;
        for (const item of items) {
          const sendNowBtn = h("button", {
            type: "button",
            class: "mochi-queue-send-now",
            "data-focus-key": `queue:${item.id}:send-now`,
            text: QUEUE_COPY.sendNow,
            onclick: () => void sendQueuedNow(item),
          });
          const removeBtn = h("button", {
            type: "button",
            class: "mochi-queue-remove",
            "data-focus-key": `queue:${item.id}:remove`,
            text: QUEUE_COPY.remove,
            onclick: () => void removeQueued(item.id),
          });
          const actions = h(
            "div",
            { class: "mochi-queue-actions" },
            sendNowBtn,
            removeBtn,
          );
          describeControl(
            sendNowBtn,
            `Mensagem na fila: ${item.text}`,
            actions,
            "mochi-queue-send-desc",
          );
          describeControl(
            removeBtn,
            `Mensagem na fila: ${item.text}`,
            actions,
            "mochi-queue-remove-desc",
          );
          queueList.append(
            h(
              "div",
              {
                class: "mochi-queue-item",
                role: "listitem",
                "data-queue-id": String(item.id),
              },
              h("span", {
                class: "mochi-queue-preview",
                text: item.text,
                title: item.text,
              }),
              actions,
            ),
          );
        }
      },
      { fallback: input },
    );
  }

  const queuedPreparedActions = new Map<number, PreparedActionChatContext>();

  // Devolve a mensagem à fila na posição em que estava, usando a fila atual
  // (ela pode ter mudado durante a espera) e sem repor uma cópia antiga.
  function restoreQueuedItem(
    item: MochiQueuedMessage,
    index: number,
    beforeId: number | null,
    preparedAction: PreparedActionChatContext | null,
  ) {
    if (preparedAction) queuedPreparedActions.set(item.id, preparedAction);
    const next = [...State.mochiQueue];
    if (next.some((q) => q.id === item.id)) return;
    let at = Math.min(index, next.length);
    if (beforeId === null) {
      at = 0;
    } else {
      const pos = next.findIndex((q) => q.id === beforeId);
      if (pos >= 0) at = pos + 1;
    }
    next.splice(at, 0, item);
    State.applyMochiQueue(next);
    renderQueue();
    onHeightChange();
  }

  async function removeQueued(id: number) {
    const index = State.mochiQueue.findIndex((item) => item.id === id);
    if (index < 0) return;
    const removed = State.mochiQueue[index];
    const beforeId = index > 0 ? State.mochiQueue[index - 1].id : null;
    const preparedAction = queuedPreparedActions.get(id) ?? null;
    queuedPreparedActions.delete(id);
    State.applyMochiQueue(State.mochiQueue.filter((item) => item.id !== id));
    renderQueue();
    onHeightChange();
    if (id > 0) {
      // `call` devolve null quando a chamada falha (não lança): null é falha.
      const removedFromBackend = await MochiBridge.removeQueuedMessage(id);
      if (removedFromBackend === false) {
        // O turno já tirou a mensagem da fila (enviada ou encerrada): não volta para a tela.
        announce("Essa mensagem já não estava na fila.", {
          politeness: "polite",
        });
        return;
      }
      if (removedFromBackend !== true) {
        restoreQueuedItem(removed, index, beforeId, preparedAction);
        errorBanner.show(
          "Não foi possível remover a mensagem da fila. Tente de novo.",
          {
            politeness: "assertive",
            children: [
              h("button", {
                type: "button",
                class: "mochi-error-btn mochi-error-dismiss",
                text: tl(STRINGS.dismiss),
                onclick: () => errorBanner.clear(),
              }),
            ],
          },
        );
        return;
      }
    }
    announce(
      removed.text
        ? `Mensagem removida da fila: ${removed.text}`
        : "Mensagem removida da fila.",
      { politeness: "polite" },
    );
  }

  async function sendQueuedNow(item: MochiQueuedMessage) {
    const preparedAction = queuedPreparedActions.get(item.id) ?? null;
    queuedPreparedActions.delete(item.id);
    State.applyMochiQueue(State.mochiQueue.filter((q) => q.id !== item.id));
    renderQueue();
    onHeightChange();
    announce(`Enviando agora: ${item.text}`, { politeness: "polite" });

    const nextPayload: FailedSubmission = {
      prompt: preparedAction
        ? formatPreparedActionPrompt(preparedAction, item.text)
        : item.text,
      display: item.text,
      anexo: null,
      mailOn: MailChat.on && HOST_OS === "windows",
      context: null,
      win: null,
      preparedAction,
      fromInput: false,
    };

    State.mochiInterrupting = true;
    clearErrorState();
    if (sending) {
      interruptingTarget = nextPayload;
      await MochiBridge.interruptRun(item.id > 0 ? item.id : null);
      return;
    }

    await MochiBridge.interruptRun(item.id > 0 ? item.id : null);
    State.mochiInterrupting = false;
    await sendPayload(nextPayload);
  }

  function errorNeedsSettings(provider: ProviderDef, message: string): boolean {
    if (!provider.key && provider.id !== "chatgpt") return false;
    return /(?:api[\s_-]*)?key|chave|settings|configuraç|ajustes|unauthorized|401|403|quota|crédit|credit|billing|plano|plan|oauth|login|reconect|conecte|conta/i.test(
      message,
    );
  }

  function clearErrorState() {
    failedSubmission = null;
    lastErrorKey = "";
    errorBanner.clear();
  }

  function dismissDeferredOutcome() {
    State.applyMochiDeferredOutcome(null);
    lastDeferredOutcomeKey = "";
    deferredOutcomeBanner.clear();
    delete deferredOutcomeBanner.el.dataset.status;
    delete deferredOutcomeBanner.el.dataset.tone;
    onHeightChange();
    if (active() && !sending) {
      input.focus();
    }
  }

  function renderDeferredOutcome() {
    const outcome = State.mochiDeferredOutcome;
    if (!outcome) {
      if (lastDeferredOutcomeKey) {
        lastDeferredOutcomeKey = "";
        deferredOutcomeBanner.clear();
        delete deferredOutcomeBanner.el.dataset.status;
        delete deferredOutcomeBanner.el.dataset.tone;
      }
      return;
    }
    const text =
      outcome.summary || DEFERRED_OUTCOME_FALLBACK[outcome.status] || "";
    const key = `${outcome.requestId}|${outcome.toolId}|${outcome.status}|${text}`;
    if (key === lastDeferredOutcomeKey) return;
    lastDeferredOutcomeKey = key;
    const tone = deferredOutcomeTone(outcome.status);
    deferredOutcomeBanner.el.dataset.status = outcome.status;
    deferredOutcomeBanner.el.dataset.tone = tone;
    const dismissBtn = h("button", {
      type: "button",
      class: "mochi-deferred-dismiss",
      text: tl(STRINGS.dismiss),
      onclick: () => dismissDeferredOutcome(),
    });
    deferredOutcomeBanner.show(text, {
      politeness: tone === "fail" ? "assertive" : "polite",
      children: [dismissBtn],
    });
  }

  function dismissError() {
    clearErrorState();
    if (State.mochiRunState?.state === MOCHI_RUN_FAILED_PHASE) {
      State.applyMochiRunState(null);
    }
    syncControls();
    onHeightChange();
    if (active() && !sending) {
      input.focus();
    }
  }

  function syncControls() {
    const run = State.mochiRunState;
    if (run) {
      const label = t(MOCHI_RUN_LABEL_KEY[run.state]);
      const statusText = run.tool ? `${label} (${run.tool})` : label;
      runStatus.el.dataset.phase = run.state;
      runStatus.el.className = `mochi-run-status phase-${run.state}`;
      runStatus.el.style.display = "inline-flex";
      runStatus.show(statusText, { silent: statusText === lastRunStatus });
      if (statusText !== lastRunStatus) {
        lastRunStatus = statusText;
      }
    } else {
      runStatus.clear();
      delete runStatus.el.dataset.phase;
      runStatus.el.className = "mochi-run-status";
      runStatus.el.style.display = "none";
      lastRunStatus = "";
    }

    const showErr =
      run?.state === MOCHI_RUN_FAILED_PHASE && Boolean(run.detail);
    const errText = showErr ? (run?.detail ?? "") : "";
    if (showErr && errText) {
      const provider = providerDef(State.settings.chatProvider);
      const canRetry = failedSubmission !== null;
      const showSettings = errorNeedsSettings(provider, errText);
      const errorKey = `${errText}|${canRetry}|${showSettings}`;
      if (errorKey !== lastErrorKey) {
        lastErrorKey = errorKey;
        const icon = h(
          "span",
          { class: "mochi-run-error-icon", "aria-hidden": "true" },
          svg(ICONS.bang, 11),
        );
        const actions = h("div", { class: "mochi-run-error-actions" });
        if (canRetry) {
          actions.append(
            h("button", {
              type: "button",
              class: "mochi-error-btn mochi-error-retry",
              text: tl(STRINGS.retry),
              onclick: () => void retryFailed(),
            }),
          );
        }
        actions.append(
          h("button", {
            type: "button",
            class: "mochi-error-btn mochi-error-switch",
            text: tl(STRINGS.switchModelAction),
            onclick: () => {
              if (sending) return;
              if (!picker.isOpen) picker.open();
            },
          }),
        );
        if (showSettings) {
          actions.append(
            h("button", {
              type: "button",
              class: "mochi-error-btn mochi-error-settings",
              text: tl(STRINGS.openSettings),
              onclick: () => void Bridge.openSettingsWindow(),
            }),
          );
        }
        actions.append(
          h("button", {
            type: "button",
            class: "mochi-error-btn mochi-error-dismiss",
            text: tl(STRINGS.dismiss),
            onclick: () => dismissError(),
          }),
        );
        errorBanner.show(errText, {
          politeness: "assertive",
          children: [icon, actions],
        });
      }
    } else if (lastErrorKey) {
      lastErrorKey = "";
      errorBanner.clear();
    }

    cancelBtn.style.display = sending ? "inline-flex" : "none";
    cancelBtn.disabled = !sending;

    const showPause = sending || Boolean(run) || State.paused;
    lastSyncedPaused = State.paused;
    pauseBtn.style.display = showPause ? "inline-flex" : "none";
    pauseBtn.textContent = t(State.paused ? STRINGS.paused : STRINGS.pause);
    setPressed(pauseBtn, State.paused);

    const showStatusRow = Boolean(run) || sending || showPause;
    statusRow.style.display = showStatusRow ? "" : "none";
    setPressed(mailBtn, MailChat.on);

    const turnBusy = isTurnActive();
    for (const sel of [
      ".chat-action-regenerate",
      ".chat-action-edit",
      ".chat-edit-save",
    ]) {
      for (const btn of log.querySelectorAll<HTMLButtonElement>(sel)) {
        btn.disabled = turnBusy;
      }
    }
  }

  pauseBtn.addEventListener("click", () => {
    const next = !State.paused;
    State.applyPaused(next);
    syncControls();
    void Bridge.setPaused(next);
  });

  cancelBtn.addEventListener("click", () => {
    if (!sending) return;
    cancelBtn.disabled = true;
    void MochiBridge.cancelExecution();
  });

  function drawModelButton() {
    const p = providerDef(State.settings.chatProvider);
    modelDot.style.background = p.accent;
    const picked = chipLabel(State.settings, activeModel(State.settings));
    modelName.textContent =
      p.id === "chatgpt"
        ? picked
          ? `${picked} · Plano ChatGPT`
          : "Plano ChatGPT"
        : picked || t(STRINGS.noModel);
    setExpanded(modelBtn, picker.isOpen, {
      controls: picker.el,
      activeClass: "open",
    });
    const busy = sending || State.stateOverride === "thinking";
    modelBtn.disabled = sending;
    newChatBtn.disabled = busy;
    historyDrawer.sync();
  }

  modelBtn.addEventListener("click", () => {
    if (sending) return;
    if (historyDrawer.isOpen) historyDrawer.close(false);
    if (picker.isOpen) picker.close();
    else picker.open();
  });

  historyBtn.addEventListener("click", () => {
    if (historyDrawer.isOpen) historyDrawer.close(false);
    else historyDrawer.open();
  });

  newChatBtn.addEventListener("click", () => {
    if (sending || State.stateOverride === "thinking") return;
    State.droppedFile = null;
    State.droppedFileReady = false;
    State.promptContext = null;
    State.setChatThread(null, []);
    void Bridge.chatThreadCreate();
    failedSubmission = null;
    sentCapture = null;
    lastErrorKey = "";
    errorBanner.clear();
    State.applyMochiDeferredOutcome(null);
    lastDeferredOutcomeKey = "";
    deferredOutcomeBanner.clear();
    renderedKey = "";
    if (historyDrawer.isOpen) historyDrawer.close(false);
    Sound.play("blip");
    onHeightChange();
    if (active()) input.focus();
  });

  void onEvent<MochiRunStatePayload>("mochi-run-state", (payload) => {
    if (State.mochiInterrupting && payload.state === MOCHI_RUN_FAILED_PHASE) {
      return;
    }
    State.applyMochiRunState(payload);
    syncControls();
  });

  void onEvent<MochiQueuedMessage[]>("mochi-queue", (items) => {
    State.applyMochiQueue(items);
    renderQueue();
    onHeightChange();
  });

  let lastSyncedPaused = State.paused;
  State.subscribe(() => {
    if (State.paused !== lastSyncedPaused) {
      syncControls();
    }
  });

  void onEvent<boolean>("mochi-paused", (on) => {
    State.applyPaused(Boolean(on));
    syncControls();
  });

  void onEvent<MochiDeferredOutcomePayload>(
    "mochi-deferred-outcome",
    (payload) => {
      State.applyMochiDeferredOutcome(payload);
      renderDeferredOutcome();
      onHeightChange();
    },
  );

  void onEvent<string>("chat-delta", (text) => {
    if (!sending) return;
    const visible = stripMochiToolMarkup(text);
    const display = splitReceipt(
      splitTodoProposal(splitPlan(visible).prose).text,
    ).text;
    if (!display.trim()) {
      if (live) {
        live.parentElement?.remove();
        live = null;
        renderedKey = "";
      }
      return; // nothing visible yet: the dots stay
    }
    if (!live) {
      // Suppress raw token-by-token screen reader chatter; the completed reply is announced once done.
      live = h("div", { class: "reply", "aria-live": "off" });
      log.querySelector(".typing")?.parentElement?.remove();
      log.append(h("div", { class: "chat-row" }, live));
    }
    renderMarkdown(live, display);
    log.scrollTop = log.scrollHeight;
  });

  /** The capture that already went out with a question: it does not go again. */
  let sentCapture: string | null = null;

  async function sendPayload(payload: FailedSubmission) {
    if (sending) return;
    if (picker.isOpen) picker.close();
    fazer?.close();
    clearErrorState();
    sending = true;
    // O cartão preparado vale só para esta pergunta: enviada, o chip sai (Tentar de novo leva o próprio payload).
    if (
      payload.preparedAction &&
      State.preparedActionContext === payload.preparedAction
    ) {
      State.setPreparedActionContext(null);
    }
    log.setAttribute("aria-busy", "true");
    drawModelButton();
    Sound.play("send");

    const userMsg: ChatMessage = {
      id: nextId++,
      role: "user",
      content: payload.display,
    };
    State.chatHistory.push(userMsg);
    State.applyMochiRunState({
      state: MOCHI_RUN_THINKING_PHASE,
      tool: null,
      detail: null,
    });
    syncControls();
    onHeightChange();

    attach?.close();
    let completedReply = "";
    let turnSucceeded = false;
    try {
      const reply = await Bridge.chatSend(
        payload.prompt,
        payload.context,
        payload.mailOn,
        payload.anexo,
      );
      turnSucceeded = true;
      // O anexo vale só para a pergunta que o levou.
      if (payload.anexo) attach?.reset();
      if (payload.context?.kind === "capture")
        sentCapture = payload.context.path;
      // Sent: the window rode along once. A newer drop during the answer stays.
      if (State.windowContext === payload.win) State.windowContext = null;
      const cleanReply = stripMochiToolMarkup(reply.text);
      if (reply.threadId) {
        State.activeThreadId = reply.threadId;
      }
      State.chatHistory.push({
        id: nextId++,
        role: "assistant",
        content: cleanReply,
      });
      completedReply = splitReceipt(
        splitTodoProposal(splitPlan(cleanReply).prose).text,
      ).text.trim();
      if (State.mochiRunState?.state !== MOCHI_RUN_FAILED_PHASE) {
        State.applyMochiRunState({
          state: MOCHI_RUN_DONE_PHASE,
          tool: State.mochiRunState?.tool ?? null,
          detail: null,
        });
      }
      Sound.play("finish");
    } catch (err) {
      const wasInterrupted =
        interruptingTarget !== null || State.mochiInterrupting;
      if (!wasInterrupted) {
        const last = State.chatHistory.at(-1);
        if (last && last.id === userMsg.id) State.chatHistory.pop();
        failedSubmission = payload;
        if (!input.value.trim()) {
          // A pergunta do dono volta ao campo; o bloco de contexto do cartão nunca.
          input.value = payload.display;
          if (payload.preparedAction && State.preparedActionContext === null) {
            State.setPreparedActionContext(payload.preparedAction);
          }
        }
        const msg = userErrorText(err, "Não foi possível enviar a mensagem.", {
          context: "views.chat.send",
        });
        State.applyMochiRunState({
          state: MOCHI_RUN_FAILED_PHASE,
          tool: null,
          detail: msg,
        });
        Sound.play("error");
      }
    } finally {
      sending = false;
      log.removeAttribute("aria-busy");
      live = null;
      renderedKey = ""; // the finished answer replaces the streamed one
      const nextInterrupt = interruptingTarget;
      interruptingTarget = null;
      if (nextInterrupt) {
        State.mochiInterrupting = false;
      }
      let nextAuto: FailedSubmission | null = null;
      if (
        !nextInterrupt &&
        turnSucceeded &&
        State.mochiQueue.length > 0 &&
        State.mochiRunState?.tool !== "perguntar_ao_dono"
      ) {
        const [head, ...rest] = State.mochiQueue;
        const queuedPrepared = queuedPreparedActions.get(head.id) ?? null;
        queuedPreparedActions.delete(head.id);
        State.applyMochiQueue(rest);
        nextAuto = {
          prompt: queuedPrepared
            ? formatPreparedActionPrompt(queuedPrepared, head.text)
            : head.text,
          display: head.text,
          anexo: null,
          mailOn: MailChat.on && HOST_OS === "windows",
          context: null,
          win: null,
          preparedAction: queuedPrepared,
          fromInput: false,
        };
      }
      drawModelButton();
      syncControls();
      renderQueue();
      if (completedReply) announce(completedReply, { politeness: "polite" });
      State.notify();
      onHeightChange();
      if (active()) {
        input.disabled = false;
        input.focus();
      }
      const followup = nextInterrupt ?? nextAuto;
      if (followup) {
        void sendPayload(followup);
      }
    }
  }

  async function rewindAndResend(keepIndex: number, prompt: string) {
    if (isTurnActive()) return;
    const trimmed = prompt.trim();
    if (!trimmed) return;
    cancelActiveEdit?.();
    cancelActiveEdit = null;
    rewinding = true;
    syncControls();
    try {
      State.chatHistory.splice(keepIndex);
      renderedKey = "";
      await Bridge.chatRewind(keepIndex);
    } finally {
      rewinding = false;
    }
    const win = State.windowContext;
    const context: ChatContext | null = questionContext(
      State.chatHistory.length === 0,
      State.droppedFile,
      win,
      sentCapture !== null && sentCapture === State.droppedFile?.path,
    );
    await sendPayload({
      prompt: trimmed,
      display: trimmed,
      anexo: null,
      mailOn: MailChat.on && HOST_OS === "windows",
      context,
      win,
      preparedAction: null,
      fromInput: false,
    });
  }

  function regenerateAt(assistantIndex: number) {
    if (isTurnActive()) return;
    let userIndex = -1;
    for (let i = assistantIndex - 1; i >= 0; i--) {
      if (State.chatHistory[i]?.role === "user") {
        userIndex = i;
        break;
      }
    }
    if (userIndex === -1) return;
    const prompt = State.chatHistory[userIndex].content;
    void rewindAndResend(userIndex, prompt);
  }

  async function retryFailed() {
    if (sending || !failedSubmission) return;
    const retry = failedSubmission;
    if (retry.fromInput && input.value.trim() === retry.display) {
      input.value = "";
    }
    await sendPayload(retry);
  }

  /** `texto` vem do "Fazer por mim": vai como se o dono tivesse digitado, sem tocar no que ele já escrevia. */
  async function submit(texto?: string | MensagemFazerPorMim) {
    const display = (
      typeof texto === "string" ? texto : texto ? texto.display : input.value
    ).trim();
    const prompt = (
      typeof texto === "string" ? texto : texto ? texto.prompt : input.value
    ).trim();
    if (!display || !prompt) return;
    const fromInput = texto === undefined;
    if (fromInput) input.value = "";
    const preparedAction = fromInput ? State.preparedActionContext : null;

    if (isTurnActive()) {
      const queued = await MochiBridge.enqueueMessage(prompt);
      if (queued) {
        if (preparedAction) {
          queuedPreparedActions.set(queued.id, preparedAction);
          if (State.preparedActionContext === preparedAction) {
            State.setPreparedActionContext(null);
          }
        }
        if (!State.mochiQueue.some((item) => item.id === queued.id)) {
          State.applyMochiQueue([...State.mochiQueue, queued]);
        }
        renderQueue();
        onHeightChange();
        if (active()) input.focus();
        return;
      }
      if (sending) {
        const fallbackId = -Date.now();
        if (preparedAction) {
          queuedPreparedActions.set(fallbackId, preparedAction);
          if (State.preparedActionContext === preparedAction) {
            State.setPreparedActionContext(null);
          }
        }
        State.applyMochiQueue([
          ...State.mochiQueue,
          { id: fallbackId, text: prompt },
        ]);
        renderQueue();
        onHeightChange();
        if (active()) input.focus();
        return;
      }
    }

    const win = State.windowContext;
    const finalPrompt = preparedAction
      ? formatPreparedActionPrompt(preparedAction, prompt)
      : prompt;
    const context: ChatContext | null = questionContext(
      State.chatHistory.length === 0,
      State.droppedFile,
      win,
      sentCapture !== null && sentCapture === State.droppedFile?.path,
    );
    const anexo = attach?.current() ?? null;
    const mailOn = MailChat.on && HOST_OS === "windows";

    await sendPayload({
      prompt: finalPrompt,
      display,
      anexo,
      mailOn,
      context,
      win,
      preparedAction,
      fromInput,
    });
  }

  function dismissEscape(): boolean {
    if (cancelActiveEdit) {
      const cancel = cancelActiveEdit;
      cancelActiveEdit = null;
      if (cancel(true)) return true;
    }
    if (historyDrawer.handleEscape()) {
      return true;
    }
    if (picker.isOpen) {
      picker.close();
      if (active()) modelBtn.focus();
      return true;
    }
    if (fazer?.isOpen) {
      fazer.close(active());
      onHeightChange();
      return true;
    }
    return false;
  }

  send.addEventListener("click", () => void submit());
  input.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (key === "Tab" || key === "Escape") {
      return;
    }
    e.stopPropagation(); // Escape bubbles to the chat root and then the host
  });
  card.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key !== "Escape" || ke.defaultPrevented) return;
    if (dismissEscape()) {
      ke.preventDefault();
      ke.stopPropagation();
    }
  });

  return {
    el,
    sync() {
      if (State.activeThreadId !== lastThreadId) {
        lastThreadId = State.activeThreadId;
        queuedPreparedActions.clear();
      }
      const wantChip =
        State.windowContext?.title ?? State.droppedFile?.name ?? "";
      const paCtx = State.preparedActionContext;
      const chipKey = paCtx
        ? `pa:${paCtx.id ?? ""}:${paCtx.source}:${paCtx.title}:${paCtx.context}:${paCtx.draftPreview ?? ""}|${wantChip}`
        : wantChip;
      if (chipRow.dataset.label !== chipKey) {
        chipRow.dataset.label = chipKey;
        clear(chipRow);
        if (wantChip) chipRow.append(contextChip(wantChip));
        if (paCtx) {
          chipRow.append(
            preparedActionChip(paCtx, () => {
              State.setPreparedActionContext(null);
              if (active()) input.focus();
            }),
          );
        }
      }

      const thinking = sending || State.stateOverride === "thinking";
      const count = State.chatHistory.length + (thinking ? 0.5 : 0);
      const nextKey = `${State.activeThreadId ?? ""}:${State.chatThreadRevision}:${count}`;
      if (nextKey !== renderedKey && !live) {
        renderedKey = nextKey;
        cancelActiveEdit = null;
        clear(log);
        pruneMailPlans(new Set(State.chatHistory.map((m) => `chat-${m.id}`)));
        const handlers: BubbleHandlers = {
          busy: isTurnActive(),
          onRegenerate: (index) => regenerateAt(index),
          onEditSave: (index, nextText) =>
            void rewindAndResend(index, nextText),
          onEditOpen: (cancel) => {
            cancelActiveEdit?.(false);
            cancelActiveEdit = cancel;
          },
        };
        for (let i = 0; i < State.chatHistory.length; i++) {
          log.append(bubble(State.chatHistory[i], i, handlers));
        }
        if (thinking) {
          log.append(typingDots());
          if (!announcedTyping && !State.mochiRunState) {
            announcedTyping = true;
            announce(t(MOCHI_RUN_LABEL_KEY[MOCHI_RUN_THINKING_PHASE]), {
              politeness: "polite",
            });
          }
        } else {
          announcedTyping = false;
        }
        log.scrollTop = log.scrollHeight;
      }

      // Leaving the chat folds the picker and history drawer away.
      if (!active() && picker.isOpen) picker.close();
      if (!active() && historyDrawer.isOpen) historyDrawer.close(false);
      if (!active()) fazer?.close();
      drawModelButton();
      syncControls();
      renderDeferredOutcome();
      renderQueue();

      input.placeholder = t(
        State.chatHistory.length === 0
          ? STRINGS.placeholderFirst
          : STRINGS.placeholderNext,
      );
      input.disabled = false;
      if (active() && State.pendingChatPrompt) {
        const pending = State.pendingChatPrompt;
        State.pendingChatPrompt = null;
        acrescentaAoCampo(input, pending);
        syncControls();
      }
    },
    focus() {
      input.focus();
      input.select();
    },
    prefill(text: string) {
      acrescentaAoCampo(input, text);
      syncControls();
      input.focus();
      input.setSelectionRange?.(input.value.length, input.value.length);
    },
    command(cmd: string) {
      if (cmd === "closeHistory") {
        return historyDrawer.handleEscape();
      }
      if (cmd === "dismissOverlay") {
        return dismissEscape();
      }
      return false;
    },
  };
}
