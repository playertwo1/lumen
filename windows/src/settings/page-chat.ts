// Notch Settings -> Chat page (lazy-loaded).

import {
  Bridge,
  type ChatGptAccountStatus,
  type SubscriptionStatus,
} from "../core/bridge";
import { alertBanner, liveBannerSlot, statusBanner } from "../core/live-region";
import {
  showUserErrorInSlot,
  userErrorBanner,
  userErrorText,
} from "../core/user-error";
import { CUSTOM_SERVER_KEY, providerDef, urlExposure } from "../core/providers";
import { anchor } from "../hub/ui";
import { LUMEN_WINDOWS, N_, t, tn } from "../i18n/runtime";
import { clear, h } from "../views/dom";
import { KEY_STORE, save, settingsState, toggle } from "./context";
import {
  labeledRow,
  providerKeyRow,
  redrawSection,
  reviewDiffChange,
  setStatusDot,
  statusDot,
  guardAsyncButton,
  wireDestructiveAction,
} from "./parts";

// ── Your AI subscriptions ─────────────────────────────────────────────────────

/** The plan people know, by provider. */
const SUBSCRIPTION_NAMES: Record<string, string> = {
  anthropic: "Claude",
  google: "Google Gemini",
  openai: "ChatGPT",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
};

/**
 * One switch per provider (cli_relay.rs): on, the chat goes through its
 * official terminal tool, signed in with the user's own account; off, through
 * its API key. Says whether the tool is installed and how to sign in.
 */
function subscriptionsSection(): HTMLElement {
  const list = h("div", { class: "stack-12" });
  const draw = (rows: SubscriptionStatus[]) => {
    redrawSection(list, () => {
      for (const row of rows) {
        const p = providerDef(row.provider);
        const sw = toggle(
          row.on,
          (on) => {
            void Bridge.subscriptionSet(row.provider, on).then((next) => {
              if (next) draw(next);
            });
          },
          SUBSCRIPTION_NAMES[row.provider] ?? p.name,
        );
        sw.setAttribute("data-focus-key", `sub-${row.provider}-switch`);
        const lines: HTMLElement[] = [];
        if (row.installed) {
          if (!row.signedIn) {
            lines.push(
              h("div", {
                class: "hint hint-ok",
                text: t("{tool} found ✓", { tool: row.tool }),
              }),
            );
          }

          const signInError = h("div");
          const authRow = h("div", { class: "row row-mt-2" });
          const connectBtn = row.signedIn
            ? null
            : (h("button", {
                class: "primary",
                "data-focus-key": `sub-${row.provider}-connect`,
                text: t("Connect"),
                onclick: async () => {
                  if (!connectBtn) return;
                  connectBtn.disabled = true;
                  clear(signInError);
                  try {
                    await Bridge.subscriptionSignIn(row.provider);
                  } catch (err) {
                    signInError.append(
                      userErrorBanner(err, {
                        fallback: "Não foi possível conectar a assinatura.",
                        context: "settings.chat.subscriptionSignIn",
                      }),
                    );
                  } finally {
                    connectBtn.disabled = false;
                  }
                },
              }) as HTMLButtonElement);
          authRow.append(
            statusDot(row.signedIn),
            h("span", {
              class: row.signedIn ? "hint hint-ok" : "hint",
              text: !row.signedIn
                ? t("Not connected")
                : row.authMode
                  ? t("Connected · {detail}", { detail: row.authMode })
                  : t("Connected"),
            }),
            h("span", { class: "spacer" }),
            // Signing in again (e.g. `codex login`) drops the current session first: offered only when signed out.
            ...(connectBtn ? [connectBtn] : []),
          );
          lines.push(authRow, signInError);

          if (row.provider === "google") {
            const isOAuth =
              row.signedIn ||
              (row.authMode
                ? row.authMode.toLowerCase().includes("oauth")
                : false);
            // ~/.gemini/settings.json belongs to the Gemini CLI: diff, dated backup, then a click.
            const box = h("div", { class: "stack-4" });
            const back = async () => {
              const fresh = await Bridge.subscriptionStatus();
              if (fresh) draw(fresh);
            };
            box.append(
              h(
                "div",
                { class: "row row-mt-2" },
                h("span", { class: "spacer" }),
                h("button", {
                  "data-focus-key": "sub-google-auth",
                  text: isOAuth ? t("Use API key") : t("Use Google OAuth"),
                  onclick: () =>
                    void reviewDiffChange({
                      container: box,
                      preview: () => Bridge.geminiAuthPreview(!isOAuth),
                      apply: (fingerprint) =>
                        Bridge.geminiAuthApply(!isOAuth, fingerprint),
                      onCancel: () => void back(),
                      onApplied: back,
                      backupText: (backup) =>
                        backup
                          ? t("Backup → {path}", { path: backup })
                          : t("No existing file — nothing to back up."),
                      confirmLabel: t("Back up and write"),
                      confirmClass: "primary",
                      errorButtonLabel: t("Cancel"),
                      formatApplyError: (err) =>
                        userErrorText(
                          err,
                          "Não foi possível atualizar a configuração do Gemini.",
                          { context: "settings.chat.geminiAuth" },
                        ),
                      clearBeforePreview: true,
                    }),
                }),
              ),
            );
            lines.push(box);
          }

          if (!row.signedIn) {
            lines.push(
              h("div", {
                class: "hint",
                text: t(
                  "Not signed in yet? Run this once in a terminal: {command}",
                  { command: row.signIn },
                ),
              }),
            );
          }
        } else {
          lines.push(
            h(
              "div",
              { class: "row" },
              h("span", {
                class: "hint",
                text: t("{tool} not found.", { tool: row.tool }),
              }),
              h("button", {
                "data-focus-key": `sub-${row.provider}-install`,
                text: t("Install it"),
                onclick: () => void Bridge.openUrl(row.installUrl),
              }),
            ),
          );
        }
        if (!row.subscriptionOnly && !row.on) {
          lines.push(
            h("div", {
              class: "hint",
              text: t("Off: the chat uses your API key below."),
            }),
          );
        }
        list.append(
          h(
            "div",
            { class: "stack-4 sub-item" },
            h(
              "div",
              { class: "row" },
              h("i", {
                class: "dot",
                "aria-hidden": "true",
                style: `background:${p.accent}`,
              }),
              h("label", { text: SUBSCRIPTION_NAMES[row.provider] ?? p.name }),
              sw,
            ),
            ...lines,
          ),
        );
      }
    });
  };
  void Bridge.subscriptionStatus().then((rows) => draw(rows ?? []));
  return anchor(
    "chat.subscriptions",
    h(
      "section",
      {},
      h("h2", { text: t("Your AI subscriptions") }),
      h("div", {
        class: "hint",
        text: t(
          "Chat on the plan you already pay for. Coucou asks your AI's official terminal tool, signed in with your own account: it never sees your password or your key.",
        ),
      }),
      list,
    ),
  );
}

// ── Claude API section ────────────────────────────────────────────────────────

/** The state line under Claude: the key, else Claude Code (switched on above), else what is missing. */
function apiState(hasKey: boolean, relay: boolean): string {
  if (hasKey) return t("Key saved in the {store}.", { store: KEY_STORE });
  return relay
    ? t("No key: the chat can go through your Claude subscription above.")
    : t("No key yet — the chat needs one.");
}

function apiSection(
  hasKey: boolean,
  relay: boolean,
  claudeModelControl: typeof import("./claude-models").claudeModelControl,
): HTMLElement {
  const dot = statusDot(hasKey || relay);
  const state = h("span", { class: "hint", text: apiState(hasKey, relay) });

  const field = h("input", {
    type: "password",
    class: "field-grow",
    placeholder: hasKey ? `••••••••••••  ${t("(stored)")}` : "sk-ant-...",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;

  const saveBtn = h("button", {
    class: hasKey ? "" : "primary",
    text: t("Save key"),
  });
  const clearBtn = h("button", { class: "danger", text: t("Remove") });
  const feedback = h("div", {});

  async function refresh() {
    const present = (await Bridge.secretPresent("anthropic-api-key")) ?? false;
    const ready = (await Bridge.claudeReady()) ?? false;
    setStatusDot(dot, ready);
    state.textContent = apiState(present, ready && !present);
    field.placeholder = present
      ? `••••••••••••  ${t("(stored)")}`
      : "sk-ant-...";
    saveBtn.classList.toggle("primary", !present);
    clearBtn.style.display = present ? "" : "none";
    void model.reload(present);
  }

  const clearConfirmHost = h("div", {});
  saveBtn.addEventListener(
    "click",
    guardAsyncButton(saveBtn as HTMLButtonElement, async () => {
      const value = field.value.trim();
      if (!value) return;
      clear(feedback);
      try {
        await Bridge.secretSet("anthropic-api-key", value);
        field.value = "";
        feedback.append(
          statusBanner({
            class: "notice ok",
            text: t("Saved. It never touches disk."),
          }),
        );
        await refresh();
      } catch (err) {
        setStatusDot(dot, "error");
        feedback.append(
          userErrorBanner(err, {
            fallback:
              "Não foi possível salvar a chave da API no cofre do sistema.",
            context: "settings.chat.anthropicKeySave",
          }),
        );
      }
    }),
  );

  wireDestructiveAction(clearBtn as HTMLButtonElement, {
    host: clearConfirmHost,
    message: t("Remove the saved Anthropic API key from the system vault?"),
    confirmLabel: t("Remove"),
    onConfirm: async () => {
      clear(feedback);
      try {
        await Bridge.secretClear("anthropic-api-key");
        feedback.append(
          statusBanner({ class: "notice ok", text: t("Key removed.") }),
        );
        await refresh();
      } catch (err) {
        setStatusDot(dot, "error");
        feedback.append(
          userErrorBanner(err, {
            fallback: "Não foi possível remover a chave da API.",
            context: "settings.chat.anthropicKeyClear",
          }),
        );
      }
    },
  });

  const model = claudeModelControl(
    () => settingsState.settings.model,
    async (value) => {
      settingsState.settings.model = value;
      await save();
    },
  );
  void model.reload(hasKey);

  clearBtn.style.display = hasKey ? "" : "none";

  return anchor(
    "chat.anthropic",
    h(
      "section",
      {},
      h("h2", {}, dot, h("span", { text: "Claude" })),
      state,
      labeledRow(t("API key"), field, { extra: [saveBtn, clearBtn] }),
      clearConfirmHost,
      model.element,
      feedback,
    ),
  );
}

// ── Active pills section ──────────────────────────────────────────────────────

// ── Chat providers section ────────────────────────────────────────────────────

function chatLocationSection(): HTMLElement {
  const input = h("input", {
    type: "text",
    class: "field-grow",
    placeholder: "Cidade, UF",
    maxLength: 120,
    spellcheck: "false",
    autocomplete: "off",
  }) as HTMLInputElement;
  input.value = settingsState.settings.chatLocation;
  const saveBtn = h("button", { class: "primary", text: "Salvar" });
  const clearBtn = h("button", { text: "Apagar" }) as HTMLButtonElement;
  const note = liveBannerSlot({ class: "hint" });
  const refresh = () => {
    clearBtn.disabled = !settingsState.settings.chatLocation;
  };
  async function store(value: string, done: string) {
    try {
      settingsState.settings.chatLocation = value;
      await save();
      note.show(done, { class: "hint", politeness: "polite", force: true });
    } catch (err) {
      showUserErrorInSlot(note, err, {
        fallback: "Não foi possível salvar a localização do chat.",
        class: "notice err",
        force: true,
        context: "settings.chat.location",
      });
    }
    refresh();
  }
  saveBtn.addEventListener(
    "click",
    () => void store(input.value.trim(), "Salvo."),
  );
  clearBtn.addEventListener("click", () => {
    input.value = "";
    void store("", "Apagado.");
  });
  refresh();
  const hint = h("div", {
    class: "hint",
    text: "Opcional. Se você preencher, a cidade é enviada ao provedor do chat junto com cada pergunta, para respostas locais como clima e lugares. Apague para parar de enviar.",
  });
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: "Sua localização" })),
    hint,
    labeledRow("Sua localização", input, {
      visuallyHiddenLabel: true,
      describedBy: hint,
      extra: [saveBtn, clearBtn],
    }),
    note.el,
  );
}

const CHAT_STRINGS = {
  get providersTitle() {
    return t("Chat providers");
  },
  get providersHint() {
    return t(
      "Chat with Google AI, OpenAI or OpenRouter instead of Claude: add a key here, then click the model name above the chat box to switch provider and model. Keys stay in the system keychain. These providers get no web search and no tools: they can answer, never act on this computer.",
    );
  },
  get stored() {
    return `••••••••  ${t("(stored)")}`;
  },
  get save() {
    return t("Save");
  },
  get remove() {
    return t("Remove");
  },
  get localTitle() {
    return t("Local models");
  },
  get localHint() {
    return t(
      "Chat with a model you run yourself: Ollama or LM Studio (leave the address empty for the usual one on this computer), or any server that speaks the OpenAI API, such as vLLM or llama.cpp. Once connected, pick it above the chat box.",
    );
  },
  get connect() {
    return t("Connect");
  },
  get connecting() {
    return t("Connecting…");
  },
  get disconnect() {
    return t("Disconnect");
  },
  get useInChat() {
    return t("Use in chat");
  },
  get inUse() {
    return t("In use");
  },
  get keyOptional() {
    return t("API key (optional)");
  },
  get localOnly() {
    return t("Nothing leaves your PC: the server runs on this computer.");
  },
  get remote() {
    return t("This address is another machine: what you ask is sent to it.");
  },
  get remoteHttp() {
    return t(
      "This address is another machine, over plain http: what you ask travels unencrypted.",
    );
  },
  get keyOverHttp() {
    return t(
      "Warning: the key would be sent unencrypted (http://) to another machine. Use https://, or a server on this computer.",
    );
  },
  get invalid() {
    return t("Not a valid http:// or https:// address.");
  },
  noModels: (name: string) =>
    t("No models yet. Download one in {name} first.", { name }),
  models: (n: number) => tn("{count} model", "{count} models", n),
};

interface CloudDef {
  id: "google" | "openai" | "openrouter";
  name: string;
  placeholder: string;
  where: string;
}

const CLOUD: CloudDef[] = [
  {
    id: "google",
    name: "Google AI",
    placeholder: "AIza…",
    where: "aistudio.google.com",
  },
  {
    id: "openai",
    name: "OpenAI",
    placeholder: "sk-…",
    where: "platform.openai.com",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    placeholder: "sk-or-…",
    where: "openrouter.ai/keys",
  },
];

export function chatProvidersSection(
  present: Record<string, boolean>,
  keyChanged: (key: string, on: boolean) => void,
): HTMLElement {
  const list = h("div", { class: "stack-8" });
  for (const def of CLOUD) {
    const p = providerDef(def.id);
    const key = p.key;
    if (!key) continue;
    const input = h("input", {
      type: "password",
      class: "field-grow",
      placeholder: present[key] ? CHAT_STRINGS.stored : def.placeholder,
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;
    const dotEl = statusDot(present[key] ?? false);
    const saveBtn = h("button", { text: CHAT_STRINGS.save });
    const removeBtn = h("button", {
      class: "danger",
      text: CHAT_STRINGS.remove,
    });
    const feedback = h("div", {});
    const removeConfirmHost = h("div", {});
    const refresh = () => {
      input.placeholder = present[key] ? CHAT_STRINGS.stored : def.placeholder;
      setStatusDot(dotEl, present[key] ?? false);
      removeBtn.style.display = present[key] ? "" : "none";
    };
    saveBtn.addEventListener(
      "click",
      guardAsyncButton(saveBtn as HTMLButtonElement, async () => {
        const value = input.value.trim();
        if (!value) return;
        clear(feedback);
        try {
          await Bridge.secretSet(key, value);
          present[key] = true;
          input.value = "";
          keyChanged(key, true);
          refresh();
          feedback.append(
            statusBanner({
              class: "notice ok",
              text: t("Saved. It never touches disk."),
            }),
          );
        } catch (err) {
          setStatusDot(dotEl, "error");
          feedback.append(
            userErrorBanner(err, {
              fallback: "Não foi possível salvar a chave do provedor.",
              context: "settings.chat.providerKeySave",
            }),
          );
        }
      }),
    );
    wireDestructiveAction(removeBtn as HTMLButtonElement, {
      host: removeConfirmHost,
      message: t("Remove the saved {name} API key?", { name: def.name }),
      confirmLabel: CHAT_STRINGS.remove,
      onConfirm: async () => {
        clear(feedback);
        try {
          await Bridge.secretClear(key);
          present[key] = false;
          keyChanged(key, false);
          refresh();
          feedback.append(
            statusBanner({ class: "notice ok", text: t("Key removed.") }),
          );
        } catch (err) {
          setStatusDot(dotEl, "error");
          feedback.append(
            userErrorBanner(err, {
              fallback: "Não foi possível remover a chave do provedor.",
              context: "settings.chat.providerKeyClear",
            }),
          );
        }
      },
    });
    refresh();
    const hint = h("div", {
      class: "hint provider-hint",
      text: t("Key from {site}", { site: def.where }),
    });
    list.append(
      providerKeyRow({
        name: def.name,
        accent: p.accent,
        input,
        saveButton: saveBtn,
        removeButton: removeBtn,
        status: dotEl,
        describedBy: hint,
      }),
      removeConfirmHost,
      hint,
      feedback,
    );
  }
  return anchor(
    "chat.others",
    h(
      "section",
      {},
      h("h2", {}, h("span", { text: CHAT_STRINGS.providersTitle })),
      h("div", { class: "hint", text: CHAT_STRINGS.providersHint }),
      list,
    ),
  );
}

// ── Local models section ──────────────────────────────────────────────────────

type LocalId = "ollama" | "lmstudio" | "custom";

const LOCAL: Record<LocalId, { name: string; usual: string }> = {
  ollama: { name: "Ollama", usual: "http://127.0.0.1:11434" },
  lmstudio: { name: "LM Studio", usual: "http://127.0.0.1:1234" },
  // No usual address: any server that speaks the OpenAI API.
  custom: { name: N_("OpenAI-compatible"), usual: "" },
};

/** What an address means for the user's data, as a hint line. */
function exposureNotice(url: string, withKey: boolean): HTMLElement | null {
  switch (urlExposure(url)) {
    case "local":
      return h("div", { class: "hint", text: CHAT_STRINGS.localOnly });
    case "remote":
      return h("div", { class: "hint", text: CHAT_STRINGS.remote });
    case "remote-http":
      return withKey
        ? statusBanner({ class: "notice warn", text: CHAT_STRINGS.keyOverHttp })
        : h("div", { class: "hint", text: CHAT_STRINGS.remoteHttp });
    case "invalid":
      return url.trim()
        ? alertBanner({ class: "notice err", text: CHAT_STRINGS.invalid })
        : null;
  }
}

function localSection(customKey: boolean): HTMLElement {
  const body = h("div", { class: "stack-14" });
  const section = anchor(
    "chat.local",
    h(
      "section",
      {},
      h("h2", {}, h("span", { text: CHAT_STRINGS.localTitle })),
      h("div", { class: "hint", text: CHAT_STRINGS.localHint }),
      body,
    ),
  );
  const redraw = () => {
    redrawSection(body, () => {
      for (const id of Object.keys(LOCAL) as LocalId[])
        body.append(serverBlock(id));
    });
  };

  function serverBlock(id: LocalId): HTMLElement {
    const def = LOCAL[id];
    const p = providerDef(id);
    const field = p.urlField;
    if (!field) throw new Error(`Missing urlField for provider ${id}`);
    const connected = settingsState.settings[field] !== "";
    const status = h("div", {});
    const exposure = h("div", {});
    const label = h(
      "label",
      {},
      h("i", {
        class: "dot dot-mr",
        style: `background:${p.accent}`,
      }),
      h("span", { text: t(def.name) }),
    );
    const block = h("div", { class: "stack-6" });

    if (connected) {
      const inUse = settingsState.settings.chatProvider === id;
      const use = h("button", {
        class: inUse ? "" : "primary",
        "data-focus-key": `local-${id}-use`,
        text: inUse ? CHAT_STRINGS.inUse : CHAT_STRINGS.useInChat,
      });
      use.disabled = inUse;
      use.addEventListener("click", () => {
        settingsState.settings.chatProvider = id;
        void save().then(redraw);
      });
      const disconnectConfirmHost = h("div", {});
      const disconnect = h("button", {
        class: "danger",
        "data-focus-key": `local-${id}-connection`,
        text: CHAT_STRINGS.disconnect,
      }) as HTMLButtonElement;
      wireDestructiveAction(disconnect, {
        host: disconnectConfirmHost,
        message: t("Disconnect {name}?", { name: def.name }),
        confirmLabel: CHAT_STRINGS.disconnect,
        ariaDisabled: true,
        onConfirm: async () => {
          settingsState.settings[field] = "";
          if (settingsState.settings.chatProvider === id)
            settingsState.settings.chatProvider = "anthropic";
          if (id === "custom") {
            await Bridge.secretClear(CUSTOM_SERVER_KEY).catch(() => {});
            customKey = false;
          }
          await save();
          redraw();
        },
      });
      block.append(
        h(
          "div",
          { class: "row" },
          label,
          h("span", { class: "path", text: settingsState.settings[field] }),
          statusDot(true),
          use,
          disconnect,
        ),
        disconnectConfirmHost,
        status,
      );
      exposure.append(
        exposureNotice(
          settingsState.settings[field],
          id === "custom" && customKey,
        ) ?? "",
      );
      block.append(exposure);
      return block;
    }

    const input = h("input", {
      type: "text",
      class: "field-grow",
      "data-focus-key": `local-${id}-url`,
      placeholder: def.usual || "https://llm.example.com",
      spellcheck: "false",
      autocomplete: "off",
    }) as HTMLInputElement;
    // A custom server may want a key; it goes to the keychain, never to settings.json.
    const key = h("input", {
      type: "password",
      class: "field-grow",
      "data-focus-key": `local-${id}-key`,
      placeholder: customKey ? CHAT_STRINGS.stored : CHAT_STRINGS.keyOptional,
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;
    const connect = h("button", {
      "data-focus-key": `local-${id}-connection`,
      text: CHAT_STRINGS.connect,
    });

    const showExposure = () => {
      clear(exposure);
      const withKey = id === "custom" && (customKey || key.value.trim() !== "");
      const notice = exposureNotice(input.value || def.usual, withKey);
      if (notice) exposure.append(notice);
    };
    input.addEventListener("input", showExposure);
    key.addEventListener("input", showExposure);

    connect.addEventListener("click", async () => {
      connect.disabled = true;
      clear(status);
      status.append(h("div", { class: "hint", text: CHAT_STRINGS.connecting }));
      try {
        const enteredKey = id === "custom" ? key.value.trim() : "";
        if (enteredKey) {
          // Stored with this address: the key is only ever sent there.
          await Bridge.localSetKey(input.value || def.usual, enteredKey);
          customKey = true;
        }
        const server = await Bridge.localConnect(id, input.value);
        if (enteredKey) {
          key.value = "";
          key.placeholder = CHAT_STRINGS.stored;
        }
        if (!server.models.length) {
          clear(status);
          status.append(
            alertBanner({
              class: "notice err",
              text: CHAT_STRINGS.noModels(t(def.name)),
            }),
          );
        } else {
          settingsState.settings[field] = server.url;
          if (
            !server.models.includes(settingsState.settings.chatModels[id] ?? "")
          ) {
            settingsState.settings.chatModels = {
              ...settingsState.settings.chatModels,
              [id]: server.models[0],
            };
          }
          await save();
          redraw();
          return;
        }
      } catch (err) {
        clear(status);
        status.append(
          userErrorBanner(err, {
            fallback: "Não foi possível conectar ao servidor de modelos.",
            context: "settings.chat.localServer",
          }),
        );
      }
      connect.disabled = false;
    });

    const inputRow = labeledRow(t(def.name), input, { extra: [connect] });
    const inputLabel = inputRow.children[0];
    if (inputLabel) {
      inputLabel.prepend(
        h("i", {
          class: "dot dot-mr",
          style: `background:${p.accent}`,
        }),
      );
    }
    block.append(inputRow);
    if (id === "custom") block.append(labeledRow(t("API key"), key));
    block.append(status, exposure);
    showExposure();
    return block;
  }

  redraw();
  settingsState.localRedraw = redraw;
  return section;
}

export async function buildChatPage(
  container: HTMLElement,
): Promise<(() => HTMLElement[]) | null> {
  const [
    { hasKey, claudeRelay },
    chatKeyEntries,
    customKey,
    chatGpt,
    { claudeModelControl },
    chatGptMod,
  ] = await Promise.all([
    (async () => {
      const present =
        (await Bridge.secretPresent("anthropic-api-key")) ?? false;
      const relay = !present && ((await Bridge.claudeReady()) ?? false);
      return { hasKey: present, claudeRelay: relay };
    })(),
    Promise.all(
      CLOUD.flatMap((def) => {
        const key = providerDef(def.id).key;
        if (!key) return [];
        return [
          Bridge.secretPresent(key).then((v) => [key, v ?? false] as const),
        ];
      }),
    ),
    Bridge.secretPresent(CUSTOM_SERVER_KEY).then((v) => v ?? false),
    LUMEN_WINDOWS
      ? Bridge.chatGptStatus()
          .then((status) => ({
            status,
            error: null as string | null,
          }))
          .catch((err) => ({
            status: null as ChatGptAccountStatus | null,
            error: userErrorText(
              err,
              "Não foi possível verificar o status da conta ChatGPT.",
              { context: "settings.chat.chatGptStatus" },
            ),
          }))
      : Promise.resolve({
          status: null as ChatGptAccountStatus | null,
          error: null as string | null,
        }),
    import("./claude-models"),
    LUMEN_WINDOWS ? import("./chatgpt") : Promise.resolve(null),
  ]);
  if (settingsState.root !== container) return null;
  const chatKeys: Record<string, boolean> = Object.fromEntries(chatKeyEntries);
  const keyChanged = () => {
    for (const redraw of settingsState.declaredViews) redraw();
  };
  return () => [
    subscriptionsSection(),
    apiSection(hasKey, claudeRelay, claudeModelControl),
    ...(chatGptMod
      ? [
          chatGptMod.chatGptAccountSection(chatGpt.status, chatGpt.error, {
            getSettings: () => settingsState.settings,
            save,
            onUpdated: () => settingsState.localRedraw?.(),
            registerView: (draw) => settingsState.declaredViews.push(draw),
          }),
          chatLocationSection(),
        ]
      : []),
    chatProvidersSection(chatKeys, keyChanged),
    localSection(customKey),
  ];
}
