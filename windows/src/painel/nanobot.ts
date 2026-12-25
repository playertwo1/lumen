// Área principal da aba Agentes (NB1): conversa com o nanobot via ACP v1 stdio.
// Todo texto entra via textContent; nunca HTML cru. Sem nanobot ou Ollama, mostra
// apenas instruções manuais e nunca instala nem baixa nada.

import type { NanobotMessage, NanobotProviderStatus } from "../core/bridge";
import {
  alertBanner,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import {
  findNanobotProvider,
  isNanobotBusy,
  isNanobotReady,
  type NanobotViewState,
} from "../core/nanobot";
import { t } from "../i18n/i18n";
import { h, scrollableRegion } from "../views/dom";

export interface NanobotPaneCallbacks {
  onSend: (text: string) => void;
  onStop: () => void;
  onClear: () => void;
  onRetry: () => void;
  onDraftChange: (draft: string) => void;
  onTogglePicker: () => void;
  onSelectProvider: (provider: string) => void;
  onPickerModelChange: (model: string) => void;
  onPickerApiBaseChange: (apiBase: string) => void;
  onSaveModel: (provider: string, model: string, apiBase: string) => void;
  onSaveKey: (provider: string, apiKey: string) => void;
  onDeleteKey: (provider: string) => void;
  onLogin: (provider: string, model: string) => void;
}

function messageBubble(
  role: string,
  content: string,
  streaming = false,
): HTMLElement {
  if (role === "note") {
    return h(
      "div",
      { class: "pn-nb-msg note", "data-role": "note" },
      h("div", { class: "pn-nb-msg-text", text: content }),
    );
  }
  const isUser = role === "user";
  const cls = streaming
    ? "pn-nb-msg assistant streaming"
    : isUser
      ? "pn-nb-msg user"
      : "pn-nb-msg assistant";
  return h(
    "div",
    { class: cls, "data-role": isUser ? "user" : "assistant" },
    h("div", { class: "pn-nb-msg-text", text: content }),
  );
}

function setupNotice(
  title: string,
  body: string,
  codeLines: string[],
  configPath: string | null,
  onRetry: () => void,
): HTMLElement {
  return h(
    "div",
    { class: "pn-nb-notice" },
    h("div", { class: "pn-nb-notice-title", text: title }),
    h("p", { class: "pn-nb-notice-body", text: body }),
    h(
      "div",
      { class: "pn-nb-codes" },
      ...codeLines.map((line) =>
        h("code", { class: "pn-nb-code", text: line }),
      ),
    ),
    configPath
      ? h(
          "div",
          { class: "pn-nb-config-path" },
          h("span", { text: `${t("Config file")}: ` }),
          h("code", { text: configPath }),
        )
      : null,
    h(
      "div",
      { class: "pn-nb-notice-actions" },
      h("button", {
        type: "button",
        class: "pn-btn",
        "data-focus-key": "nanobot:retry",
        text: t("Check again"),
        onclick: onRetry,
      }),
    ),
  );
}

function providerLabel(p: NanobotProviderStatus): string {
  return p.id === "custom" ? t("OpenAI-compatible") : p.label;
}

function modelPickerPanel(
  state: NanobotViewState,
  cb: NanobotPaneCallbacks,
): HTMLElement {
  const providers = state.status?.providers ?? [];
  const selected = findNanobotProvider(state.status, state.pickerProvider);
  const groups: Array<{
    kind: NanobotProviderStatus["kind"];
    title: string;
    note?: string;
  }> = [
    {
      kind: "oauth",
      title: t("Subscription (login)"),
      note: t("Claude subscription is not available in nanobot: API key only."),
    },
    { kind: "api_key", title: t("API key") },
    { kind: "local", title: t("Local") },
  ];

  const radios: Array<{ id: string; el: HTMLButtonElement }> = [];
  const groupEls = groups.map((g) => {
    const items = providers.filter((p) => p.kind === g.kind);
    const groupLabelId = `pn-nb-picker-group-${g.kind}`;
    return h(
      "div",
      { class: "pn-nb-picker-group", "data-group": g.kind },
      h("div", {
        id: groupLabelId,
        class: "pn-nb-picker-group-label",
        text: g.title,
      }),
      g.note ? h("p", { class: "pn-nb-picker-note", text: g.note }) : null,
      h(
        "div",
        {
          class: "pn-nb-provider-list",
          role: "group",
          "aria-labelledby": groupLabelId,
        },
        ...items.map((p) => {
          const active = selected?.id === p.id;
          const badge =
            p.kind !== "local"
              ? h("span", {
                  class: p.configured
                    ? "pn-nb-provider-badge ready"
                    : "pn-nb-provider-badge",
                  text: p.configured ? t("Ready") : t("Set up"),
                })
              : null;
          const btn = h(
            "button",
            {
              type: "button",
              role: "radio",
              "aria-checked": String(active),
              tabindex: active ? "0" : "-1",
              class: active ? "pn-nb-provider on" : "pn-nb-provider",
              "data-provider": p.id,
              "data-focus-key": `nanobot:provider:${p.id}`,
              disabled: state.pickerBusy,
              onclick: () => cb.onSelectProvider(p.id),
            },
            h("span", { text: providerLabel(p) }),
            badge,
          ) as HTMLButtonElement;
          radios.push({ id: p.id, el: btn });
          return btn;
        }),
      ),
    );
  });

  if (
    radios.length > 0 &&
    !radios.some((r) => r.el.getAttribute("tabindex") === "0")
  ) {
    radios[0].el.setAttribute("tabindex", "0");
    radios[0].el.tabIndex = 0;
  }

  const radiogroup = h(
    "div",
    {
      class: "pn-nb-radiogroup",
      role: "radiogroup",
      "aria-labelledby": "pn-nb-picker-title",
    },
    ...groupEls,
  );
  radiogroup.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (state.pickerBusy || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (radios.length === 0) return;
    const activeEl = document.activeElement as HTMLElement | null;
    const currentIndex = radios.findIndex(
      (r) => r.el === activeEl || r.el === ev.target,
    );
    if (currentIndex === -1) return;
    let nextIndex = -1;
    if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % radios.length;
    } else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + radios.length) % radios.length;
    } else if (ev.key === "Home") {
      nextIndex = 0;
    } else if (ev.key === "End") {
      nextIndex = radios.length - 1;
    }
    if (nextIndex === -1) return;
    ev.preventDefault();
    for (let i = 0; i < radios.length; i++) {
      const isNext = i === nextIndex;
      radios[i].el.setAttribute("tabindex", isNext ? "0" : "-1");
      radios[i].el.tabIndex = isNext ? 0 : -1;
    }
    const next = radios[nextIndex];
    next.el.focus();
    cb.onSelectProvider(next.id);
  });

  const modelInput = h("input", {
    type: "text",
    class: "pn-nb-field-input pn-nb-model-input",
    "data-focus-key": "nanobot:picker:model",
    placeholder: selected?.defaultModel ?? "",
    "aria-label": t("Model"),
    disabled: state.pickerBusy,
  }) as HTMLInputElement;
  modelInput.value = state.pickerModel;
  modelInput.addEventListener("input", () => {
    cb.onPickerModelChange(modelInput.value);
  });

  const needsBase = Boolean(
    selected && (selected.requiresApiBase || selected.kind === "local"),
  );
  let baseInput: HTMLInputElement | null = null;
  if (needsBase && selected) {
    baseInput = h("input", {
      type: "url",
      class: "pn-nb-field-input pn-nb-base-input",
      "data-focus-key": "nanobot:picker:api-base",
      placeholder: selected.defaultApiBase || "https://api.example.com/v1",
      "aria-label": t("API address"),
      disabled: state.pickerBusy,
    }) as HTMLInputElement;
    baseInput.value = state.pickerApiBase;
    const ref = baseInput;
    ref.addEventListener("input", () => {
      cb.onPickerApiBaseChange(ref.value);
    });
  }

  let keyInput: HTMLInputElement | null = null;
  if (selected?.kind === "api_key") {
    keyInput = h("input", {
      type: "password",
      autocomplete: "off",
      class: "pn-nb-field-input pn-nb-key-input",
      "data-focus-key": "nanobot:picker:api-key",
      placeholder: selected.configured
        ? t("API key stored in Credential Manager")
        : t("API key"),
      "aria-label": t("API key"),
      disabled: state.pickerBusy,
    }) as HTMLInputElement;
  }

  const actions: Array<HTMLElement | null> = [];
  if (selected?.kind === "oauth") {
    actions.push(
      h("button", {
        type: "button",
        class: "pn-btn pn-nb-login-btn",
        "data-focus-key": "nanobot:picker:login",
        text: t("Sign in"),
        disabled: state.pickerBusy || !state.status?.nanobotInstalled,
        onclick: () => cb.onLogin(selected.cliName, modelInput.value),
      }),
    );
  }
  if (selected?.kind === "api_key" && keyInput) {
    const ref = keyInput;
    actions.push(
      h("button", {
        type: "button",
        class: "pn-btn pn-nb-save-key-btn",
        "data-focus-key": "nanobot:picker:save-key",
        text: t("Save key"),
        disabled: state.pickerBusy,
        onclick: () => {
          const val = ref.value;
          ref.value = "";
          cb.onSaveKey(selected.id, val);
        },
      }),
    );
    if (selected.configured) {
      actions.push(
        h("button", {
          type: "button",
          class: "pn-btn pn-nb-delete-key-btn",
          "data-focus-key": "nanobot:picker:delete-key",
          text: t("Delete key"),
          disabled: state.pickerBusy,
          onclick: () => cb.onDeleteKey(selected.id),
        }),
      );
    }
  }
  if (selected) {
    actions.push(
      h("button", {
        type: "button",
        class: "pn-btn primary pn-nb-save-model-btn",
        "data-focus-key": "nanobot:picker:save-model",
        text: t("Save"),
        disabled: state.pickerBusy,
        onclick: () =>
          cb.onSaveModel(
            selected.id,
            modelInput.value,
            baseInput ? baseInput.value : "",
          ),
      }),
    );
  }

  if (!state.pickerMessage) {
    resetBannerDedupe("nanobot-picker-msg", "polite");
  }
  if (!state.pickerError) {
    resetBannerDedupe("nanobot-picker-err", "assertive");
  }

  const pickerEl = h(
    "div",
    {
      id: "pn-nb-picker",
      class: "pn-nb-picker",
      role: "region",
      "aria-label": t("Choose model and account"),
    },
    h(
      "div",
      { class: "pn-nb-picker-head" },
      h("div", {
        id: "pn-nb-picker-title",
        class: "pn-nb-picker-title",
        text: t("Choose model and account"),
      }),
      h("button", {
        type: "button",
        class: "pn-btn",
        "data-focus-key": "nanobot:picker:close",
        text: t("Close"),
        onclick: cb.onTogglePicker,
      }),
    ),
    radiogroup,
    selected
      ? h(
          "div",
          { class: "pn-nb-picker-form" },
          h(
            "label",
            { class: "pn-nb-field" },
            h("span", { class: "pn-nb-field-label", text: t("Model") }),
            modelInput,
          ),
          baseInput
            ? h(
                "label",
                { class: "pn-nb-field" },
                h("span", {
                  class: "pn-nb-field-label",
                  text: t("API address"),
                }),
                baseInput,
              )
            : null,
          keyInput
            ? h(
                "label",
                { class: "pn-nb-field" },
                h("span", { class: "pn-nb-field-label", text: t("API key") }),
                keyInput,
              )
            : null,
          state.pickerMessage
            ? statusBanner({
                class: "pn-nb-picker-msg",
                text: state.pickerMessage,
                dedupeKey: "nanobot-picker-msg",
              })
            : null,
          state.pickerError
            ? alertBanner({
                class: "pn-nb-picker-err",
                text: state.pickerError,
                dedupeKey: "nanobot-picker-err",
              })
            : null,
          h("div", { class: "pn-nb-picker-actions" }, ...actions),
        )
      : null,
  );
  pickerEl.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    cb.onTogglePicker();
  });
  return pickerEl;
}

export function nanobotPane(
  state: NanobotViewState,
  cb: NanobotPaneCallbacks,
): HTMLElement {
  const status = state.status;
  const busy = isNanobotBusy(state);
  const ready = isNanobotReady(status);
  const hasMessages = state.messages.length > 0 || state.streamingId !== null;

  const modelButtonText = status?.model
    ? `${t("Model")}: ${status.model}`
    : t("Model");
  const head = h(
    "div",
    { class: "pn-nb-head" },
    h(
      "div",
      { class: "pn-nb-head-left" },
      h("h2", { class: "pn-title pn-nb-title", text: "nanobot" }),
      h("button", {
        type: "button",
        class: state.pickerOpen
          ? "pn-btn primary pn-nb-model-btn"
          : "pn-btn pn-nb-model-btn",
        "data-focus-key": "nanobot:model-btn",
        "aria-expanded": String(state.pickerOpen),
        "aria-controls": "pn-nb-picker",
        text: modelButtonText,
        onclick: cb.onTogglePicker,
      }),
    ),
    hasMessages
      ? h("button", {
          type: "button",
          class: "pn-btn pn-nb-clear",
          "data-focus-key": "nanobot:clear",
          text: t("Clear conversation"),
          disabled: busy,
          onclick: cb.onClear,
        })
      : null,
  );

  if (!state.pickerOpen) {
    resetBannerDedupe("nanobot-picker-msg", "polite");
    resetBannerDedupe("nanobot-picker-err", "assertive");
  }
  const picker = state.pickerOpen ? modelPickerPanel(state, cb) : null;

  const banners: HTMLElement[] = [];
  if (status?.ephemeral) {
    banners.push(
      statusBanner({
        class: "pn-nb-ephemeral",
        text: t(
          "System vault unavailable: this conversation stays in memory only.",
        ),
        dedupeKey: "nanobot-ephemeral",
      }),
    );
  } else {
    resetBannerDedupe("nanobot-ephemeral", "polite");
  }
  if (status && !status.nanobotInstalled) {
    banners.push(
      setupNotice(
        t("nanobot is not installed"),
        t(
          "Lumen does not install nanobot or download models automatically. Install it manually in your terminal and check again.",
        ),
        ["uv tool install nanobot-ai", "pip install nanobot-ai"],
        status.configPath,
        cb.onRetry,
      ),
    );
  } else if (status?.usesLocalOllama && !status.ollamaReachable) {
    banners.push(
      setupNotice(
        t("Ollama is not reachable locally"),
        t(
          "Start Ollama locally (ollama serve) and pull a model (for example: ollama pull llama3.2). Lumen never downloads models automatically. You can change the model in config.json.",
        ),
        ["ollama serve", "ollama pull llama3.2"],
        status.configPath,
        cb.onRetry,
      ),
    );
  }

  const logItems: HTMLElement[] = [];
  if (state.messages.length === 0 && !state.streamingId) {
    logItems.push(
      h("div", {
        class: "pn-nb-empty",
        text: t(
          "Start a conversation with nanobot. Work requests for Claude, Codex or agy appear as a card and only run after your click.",
        ),
      }),
    );
  } else {
    for (const msg of state.messages as NanobotMessage[]) {
      logItems.push(messageBubble(msg.role, msg.content));
    }
    if (state.streamingId !== null) {
      logItems.push(
        messageBubble("assistant", state.streamingText || t("Thinking…"), true),
      );
    }
  }

  const log = scrollableRegion(
    h(
      "div",
      {
        class: "pn-nb-log",
        "data-focus-key": "nanobot:log",
        role: "log",
        "aria-live": "polite",
      },
      ...logItems,
    ),
    t("Conversation with nanobot"),
  );

  if (!state.error) {
    resetBannerDedupe("nanobot-error", "assertive");
  }
  const errorBanner = state.error
    ? alertBanner({
        class: "pn-nb-error",
        text: state.error,
        dedupeKey: "nanobot-error",
      })
    : null;

  const textarea = h("textarea", {
    class: "pn-nb-input",
    "data-focus-key": "nanobot:input",
    rows: "2",
    placeholder: t("Ask nanobot or request work for your agents…"),
    "aria-label": t("nanobot message"),
    disabled: busy || !ready,
  }) as HTMLTextAreaElement;
  textarea.value = state.draft;

  const submit = () => {
    const text = textarea.value.trim();
    if (!text || busy || !ready) return;
    textarea.value = "";
    cb.onDraftChange("");
    cb.onSend(text);
  };

  textarea.addEventListener("input", () => {
    cb.onDraftChange(textarea.value);
  });
  textarea.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      submit();
    }
  });

  const actionBtn = busy
    ? h("button", {
        type: "button",
        class: "pn-btn pn-nb-stop",
        "data-focus-key": "nanobot:action",
        text: t("Stop"),
        onclick: cb.onStop,
      })
    : h("button", {
        type: "button",
        class: "pn-btn primary pn-nb-send",
        "data-focus-key": "nanobot:action",
        text: t("Send"),
        disabled: !ready || !state.draft.trim(),
        onclick: submit,
      });

  // Atualiza disabled do botão Enviar enquanto digita sem redesenhar toda a aba.
  if (!busy) {
    const sendBtn = actionBtn as HTMLButtonElement;
    textarea.addEventListener("input", () => {
      sendBtn.disabled = !ready || !textarea.value.trim();
    });
  }

  const composer = h(
    "form",
    {
      class: "pn-nb-composer",
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        submit();
      },
    },
    textarea,
    actionBtn,
  );

  return h(
    "section",
    {
      class: "pn-nb",
      "aria-label": t("Conversation with nanobot"),
    },
    head,
    picker,
    ...banners,
    log,
    errorBanner,
    composer,
  );
}
