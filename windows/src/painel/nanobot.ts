// Área principal da aba Agentes (NB1): conversa com o nanobot via ACP v1 stdio.
// Todo texto entra via textContent; nunca HTML cru. Sem nanobot ou Ollama, mostra
// apenas instruções manuais e nunca instala nem baixa nada.

import type { NanobotMessage } from "../core/bridge";
import {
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
}

function messageBubble(
  role: string,
  content: string,
  streaming = false,
): HTMLElement {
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
        text: t("Check again"),
        onclick: onRetry,
      }),
    ),
  );
}

export function nanobotPane(
  state: NanobotViewState,
  cb: NanobotPaneCallbacks,
): HTMLElement {
  const status = state.status;
  const busy = isNanobotBusy(state);
  const ready = isNanobotReady(status);
  const hasMessages = state.messages.length > 0 || state.streamingId !== null;

  const head = h(
    "div",
    { class: "pn-nb-head" },
    h(
      "div",
      { class: "pn-nb-head-left" },
      h("h2", { class: "pn-title pn-nb-title", text: "nanobot" }),
      status?.model
        ? h("span", { class: "pn-chip pn-nb-model", text: status.model })
        : null,
    ),
    hasMessages
      ? h("button", {
          type: "button",
          class: "pn-btn pn-nb-clear",
          text: t("Clear conversation"),
          disabled: busy,
          onclick: cb.onClear,
        })
      : null,
  );

  const banners: HTMLElement[] = [];
  if (status?.ephemeral) {
    banners.push(
      h("div", {
        class: "pn-nb-ephemeral",
        text: t(
          "System vault unavailable: this conversation stays in memory only.",
        ),
      }),
    );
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
        role: "log",
        "aria-live": "polite",
      },
      ...logItems,
    ),
    t("Conversation with nanobot"),
  );

  const errorBanner = state.error
    ? h("div", {
        class: "pn-nb-error",
        text: state.error,
      })
    : null;

  const textarea = h("textarea", {
    class: "pn-nb-input",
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
        text: t("Stop"),
        onclick: cb.onStop,
      })
    : h("button", {
        type: "button",
        class: "pn-btn primary pn-nb-send",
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
    ...banners,
    log,
    errorBanner,
    composer,
  );
}
