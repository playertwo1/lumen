// The Coucou window (settings.html): Flow dictation, the Notetaker and, under
// Notch, every setting of the island — the place where anything that writes to
// disk is confirmed. The window's frame and the Flow pages live in ../hub; the
// island's settings are drawn here, one Notch page at a time.

import "./settings.css";
import { googleWizard } from "../hub/conectar";
import {
  Bridge,
  GoogleBridge,
  MochiBridge,
  onEvent,
  type ChatGptAccountStatus,
  type GoogleStatus,
  type HookPreview,
  type HookStatus,
  type MochiAuditEntry,
  type OrcaState,
  type ShortcutsReport,
  type SubscriptionStatus,
} from "../core/bridge";
import { CUSTOM_SERVER_KEY, providerDef, urlExposure } from "../core/providers";
import {
  ISLAND_SHORTCUTS,
  SHORTCUTS,
  SHORTCUT_TEXT,
  activeKeys,
  displayKeys,
  duplicates,
  effective,
  recordPress,
  type Binding,
} from "../core/shortcuts";
import { DEFAULT_SETTINGS, type Settings } from "../core/state";
import { closedIsland } from "../core/closed";
import {
  horaDoBomDia,
  horaDoFecharDia,
  MAX_INSTRUCOES,
  MAX_TEXTO_INSTRUCAO,
} from "../core/falas";
import type { UpdateStatus } from "../core/update";
import { SOUND_NAMES } from "../core/sound";
import {
  HOST_OS,
  MAX_DECLARED,
  PILL_CATEGORIES,
  availablePills,
  chooseMainPill,
  isComingSoon,
  mainPillChoices,
  sanitizeDeclared,
  toggleDeclared,
  type PillDefinition,
} from "../core/pills";
import { h, clear } from "../views/dom";
import { startHub, type PageId } from "../hub/shell";
import { FLOW_PAGE_RENDERERS } from "../hub/pages";
import { claudeModelControl } from "./claude-models";
import { agentsSection } from "./agents";
import { orcaAgentSection, orcaTabsSections } from "./orca";
import { mcpSection } from "./mcp";
import { chatGptAccountSection } from "./chatgpt";
import { phoneSection } from "./phone";
import { whatsappSection } from "./whatsapp";
import { githubContaSection } from "./github-conta";
import { whatsappPessoalSection } from "./whatsapp-pessoal";
import { WHATSAPP_ID } from "../core/whatsapp";
import { AVISOS_WINDOWS_ID } from "../core/avisos-windows";
import { avisosWindowsSection } from "./avisos-windows";
import { updateRows, updatesListener } from "./updates";
import { backupRows } from "./backup";
import { colorDot } from "./colors";
import { renderDiff, statusDot } from "./parts";
import {
  LANGUAGES,
  LUMEN_WINDOWS,
  N_,
  PRODUCT_NAME,
  isRtl,
  onLanguageChange,
  resolveLanguage,
  setLanguage,
  systemLanguages,
  t,
  tn,
} from "../i18n/i18n";

/** Where secrets.rs keeps the keys on this OS. */
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

let settings: Settings = { ...DEFAULT_SETTINGS };
let version = "";

const windowRoot = document.getElementById("hub");
/** Where the Notch page being shown draws its sections. */
let root: HTMLElement = windowRoot ?? document.body;
let hub: { redraw(): void; current(): PageId } | null = null;

async function save() {
  await Bridge.saveSettings(settings);
}

/** A colour was picked for a pill's Mochi (see ./colors.ts): the island follows. */
function pickColor(next: Record<string, string>) {
  settings.pillColors = next;
  void save();
}

// ── Reusable bits ─────────────────────────────────────────────────────────────

function toggle(on: boolean, onChange: (v: boolean) => void): HTMLElement {
  const el = h("button", {
    class: on ? "switch on" : "switch",
    "aria-pressed": on,
  });
  el.addEventListener("click", () => {
    const next = !el.classList.contains("on");
    el.classList.toggle("on", next);
    onChange(next);
  });
  return el;
}

/** Shows a switch made by toggle() as on or off, without calling its onChange. */
function setSwitch(el: HTMLElement, on: boolean) {
  el.classList.toggle("on", on);
  el.setAttribute("aria-pressed", String(on));
}

// ── Changes to Claude Code's settings.json ────────────────────────────────────

/** One kind of change to ~/.claude/settings.json, with the words that go with it. */
interface Change {
  preview: (install: boolean) => Promise<HookPreview | null>;
  apply: (install: boolean, fingerprint: string) => Promise<string | null>;
  installText: string;
  removeText: string;
  installButton: string;
  removeButton: string;
  /** The note once written; `backup` is "" when there was no file to back up. */
  done: (backup: string) => string;
}

const HOOKS_CHANGE: Change = {
  preview: Bridge.hooksPreview,
  apply: Bridge.hooksApply,
  get installText() {
    return t(
      "This is exactly what will change in your settings.json. Your own hooks are left untouched.",
    );
  },
  get removeText() {
    return t(
      "This removes Coucou's entries only. Your own hooks are left untouched.",
    );
  },
  get installButton() {
    return t("Back up and write");
  },
  get removeButton() {
    return t("Back up and remove");
  },
  done: (backup) =>
    backup
      ? t(
          "Done. Previous settings saved as {backup}. Open a new Claude Code session to pick the hooks up.",
          { backup },
        )
      : t("Done. Open a new Claude Code session to pick the hooks up."),
};

const STATUS_LINE_CHANGE: Change = {
  preview: Bridge.statusLinePreview,
  apply: Bridge.statusLineApply,
  get installText() {
    return t(
      "This is exactly what will change: only the status line. If you already have one it keeps working, Coucou's relay runs it for you.",
    );
  },
  get removeText() {
    return t(
      "This puts your previous status line back, or removes the entry if there was none.",
    );
  },
  get installButton() {
    return t("Back up and write");
  },
  get removeButton() {
    return t("Back up and remove");
  },
  done: (backup) =>
    backup
      ? t(
          "Done. Previous settings saved as {backup}. The numbers appear after the next reply of a Claude Code session.",
          { backup },
        )
      : t(
          "Done. The numbers appear after the next reply of a Claude Code session.",
        ),
};

/**
 * Shows the diff of a change in `body` and writes it only after an explicit
 * click, and only if settings.json still matches the diff that was shown.
 * `back` redraws the section; `applied` runs a moment after a successful write.
 */
async function reviewChange(
  body: HTMLElement,
  change: Change,
  install: boolean,
  back: () => void,
  applied: () => void,
) {
  let preview: Awaited<ReturnType<Change["preview"]>>;
  try {
    preview = await change.preview(install);
  } catch (err) {
    // An unreadable or invalid settings.json stops here rather than being
    // treated as empty and written over.
    clear(body);
    body.append(
      h("div", {
        class: "notice err",
        text: String(err).replace(/^Error:\s*/, ""),
      }),
      h(
        "div",
        { class: "row" },
        h("button", { text: t("Back"), onclick: back }),
      ),
    );
    return;
  }
  if (!preview) return;
  clear(body);
  body.append(
    h("div", {
      class: "hint",
      text: install ? change.installText : change.removeText,
    }),
    renderDiff(preview.diff),
    h(
      "div",
      { class: "row" },
      h("span", {
        class: "path",
        text: preview.backup
          ? t("Backup → {path}", { path: preview.backup })
          : t("No settings.json yet — nothing to back up."),
      }),
    ),
  );
  const confirm = h("button", {
    class: install ? "primary" : "danger",
    text: install ? change.installButton : change.removeButton,
  });
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      const backup = await change.apply(install, preview.fingerprint);
      clear(body);
      body.append(
        h("div", { class: "notice ok", text: change.done(backup ?? "") }),
      );
      window.setTimeout(applied, 2600);
    } catch (err) {
      confirm.disabled = false;
      body.append(
        h("div", {
          class: "notice err",
          text: t("Could not write: {error}", { error: String(err) }),
        }),
      );
    }
  });
  body.append(
    h(
      "div",
      { class: "row" },
      confirm,
      h("button", { text: t("Cancel"), onclick: back }),
    ),
  );
}

// ── Claude Code section ───────────────────────────────────────────────────────

function claudeSection(status: HookStatus): HTMLElement {
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:12px",
  });
  const section = h(
    "section",
    {},
    h(
      "h2",
      {},
      statusDot(status.installed),
      h("span", { text: "Claude Code" }),
    ),
    body,
  );

  const redraw = () => {
    clear(body);
    draw();
  };
  const rebuild = async () => {
    const fresh = await Bridge.hooksStatus();
    if (fresh) Object.assign(status, fresh);
    redraw();
    const head = section.querySelector("h2");
    if (head) {
      clear(head);
      head.append(
        statusDot(status.installed),
        h("span", { text: "Claude Code" }),
      );
    }
  };

  function draw() {
    body.append(
      h("div", {
        class: "hint",
        text: status.installed
          ? t(
              "Coucou is hooked into your Claude Code sessions. Tool calls, questions and permission requests show up in the island, and you can answer them there.",
            )
          : t(
              "Install the hooks to see your Claude Code sessions in the island and approve permissions without leaving what you are doing.",
            ),
      }),
      h(
        "div",
        { class: "row" },
        h("label", { text: "settings.json" }),
        h("span", { class: "path", text: status.settingsPath }),
      ),
      h(
        "div",
        { class: "row" },
        h("label", { text: t("Relay") }),
        h("span", { class: "path", text: status.hookPath }),
        statusDot(status.hookReady),
      ),
    );

    if (!status.hookReady) {
      body.append(
        h("div", {
          class: "notice warn",
          text: t(
            "coucou-hook.exe is not in place yet. Restart Coucou; if it still fails, build it with `cargo build -p coucou-hook`.",
          ),
        }),
      );
    }
    if (status.relayError) {
      body.append(
        h("div", {
          class: "notice warn",
          text: t(
            "The hook relay could not start ({error}). Hooks will not reach Coucou.",
            { error: status.relayError },
          ),
        }),
      );
    }

    const actions = h("div", { class: "row" });
    const install = h("button", {
      class: "primary",
      text: status.installed ? t("Reinstall hooks…") : t("Install hooks…"),
      onclick: () =>
        void reviewChange(
          body,
          HOOKS_CHANGE,
          true,
          redraw,
          () => void rebuild(),
        ),
    });
    // Writing hook commands that point at a relay which isn't there would give
    // every Claude Code session a broken hook and nothing to show for it.
    if (!status.hookReady) {
      install.disabled = true;
      install.title = t("The relay isn't installed yet.");
    }
    actions.append(install);
    if (status.installed) {
      actions.append(
        h("button", {
          class: "danger",
          text: t("Uninstall hooks…"),
          onclick: () =>
            void reviewChange(
              body,
              HOOKS_CHANGE,
              false,
              redraw,
              () => void rebuild(),
            ),
        }),
      );
    }
    body.append(actions);
  }

  draw();
  void onEvent<string | null>("pipe-error", (err) => {
    if (!section.isConnected) return;
    status.relayError = err ?? null;
    redraw();
  });
  return section;
}

// ── Plan usage section ────────────────────────────────────────────────────────

/**
 * The 5-hour and weekly limits in the island's header. They come from Claude
 * Code's status line, so the relay has to be the status line first: turning the
 * switch on without it starts the install, and the switch only stays on once
 * that has been confirmed. A status line the user had keeps working.
 */
const PLAN_SETTINGS_TEXT = {
  get claude() {
    return t(
      "Shows your Claude plan usage (5-hour and weekly limits) in the island's header. Coucou adds a status line relay in ~/.claude/settings.json. If you already have a status line, it keeps working as before. Pro and Max plans only.",
    );
  },
  get claudeCli() {
    return t(
      "The numbers come from the Claude Code command-line tool. The Claude desktop app does not report them, so the gauge stays empty if you only use the desktop app.",
    );
  },
  get showClaude() {
    return t("Show in notch");
  },
  get showClaudeCompact() {
    return t("Show in compact island");
  },
  get codex() {
    return t(
      "Shows your Codex plan usage (weekly limit and free resets left) in the island's header. Coucou asks the Codex CLI (codex app-server) when the pill shows; nothing is installed. Codex must be signed in with ChatGPT.",
    );
  },
  get showCodex() {
    return t("Show Codex plan in the notch");
  },
  get agy() {
    return t(
      "Shows your Antigravity plan usage (5-hour and weekly limits) in the island's header. Coucou asks the Antigravity CLI (agy) when the pill shows; nothing is installed. agy must be signed in.",
    );
  },
  get showAgy() {
    return t("Show Antigravity plan in the notch");
  },
};

function planSection(status: HookStatus): HTMLElement {
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:12px",
  });
  const section = h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("Plan usage") })),
    body,
  );

  const redraw = () => {
    clear(body);
    draw();
  };
  const rebuild = async () => {
    const fresh = await Bridge.hooksStatus();
    if (fresh) Object.assign(status, fresh);
    settings.planRelayInstalled = status.planRelayInstalled;
    // Cancelled or failed: a switch that was waiting for the install falls back.
    if (!status.planRelayInstalled) {
      settings.showPlanInNotch = false;
      settings.showPlanInCompactIsland = false;
    }
    redraw();
  };

  function draw() {
    // The switch shows "on" while the install it asked for is being reviewed.
    const sw = toggle(settings.showPlanInNotch, (on) => {
      if (!on) {
        settings.showPlanInNotch = false;
        void save();
      } else if (status.planRelayInstalled) {
        settings.showPlanInNotch = true;
        void save();
      } else {
        // Turned on before the relay is in: install it first; it stays on once confirmed.
        void reviewChange(
          body,
          STATUS_LINE_CHANGE,
          true,
          () => void rebuild(),
          () => {
            settings.planRelayInstalled = true;
            settings.showPlanInNotch = true;
            void save().then(rebuild);
          },
        );
      }
    });
    const swCompact = toggle(settings.showPlanInCompactIsland, (on) => {
      if (!on) {
        settings.showPlanInCompactIsland = false;
        void save();
      } else if (status.planRelayInstalled) {
        settings.showPlanInCompactIsland = true;
        void save();
      } else {
        void reviewChange(
          body,
          STATUS_LINE_CHANGE,
          true,
          () => void rebuild(),
          () => {
            settings.planRelayInstalled = true;
            settings.showPlanInCompactIsland = true;
            void save().then(rebuild);
          },
        );
      }
    });
    body.append(
      h("div", {
        class: "hint",
        text: PLAN_SETTINGS_TEXT.claude,
      }),
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.claudeCli }),
      h(
        "div",
        { class: "row" },
        h("label", { text: PLAN_SETTINGS_TEXT.showClaude }),
        sw,
      ),
      h(
        "div",
        { class: "row" },
        h("label", { text: PLAN_SETTINGS_TEXT.showClaudeCompact }),
        swCompact,
      ),
      h(
        "div",
        { class: "row" },
        h("label", { text: t("Relay") }),
        statusDot(status.planRelayInstalled),
        h("span", {
          class: "hint",
          text: status.planRelayInstalled ? t("installed") : t("not installed"),
        }),
        status.planRelayInstalled
          ? h("button", {
              class: "danger",
              text: t("Uninstall relay…"),
              onclick: () =>
                void reviewChange(
                  body,
                  STATUS_LINE_CHANGE,
                  false,
                  redraw,
                  () => void rebuild(),
                ),
            })
          : h("button", {
              class: "primary",
              text: t("Install relay…"),
              onclick: () =>
                void reviewChange(
                  body,
                  STATUS_LINE_CHANGE,
                  true,
                  redraw,
                  () => void rebuild(),
                ),
            }),
      ),
      // Codex: nothing to install, Coucou asks the Codex CLI when the pill shows.
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.codex }),
      h(
        "div",
        { class: "row" },
        h("label", { text: PLAN_SETTINGS_TEXT.showCodex }),
        toggle(settings.showCodexPlanInNotch, (on) => {
          settings.showCodexPlanInNotch = on;
          void save();
        }),
      ),
      // Antigravity: same, Coucou asks the agy CLI when the pill shows.
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.agy }),
      h(
        "div",
        { class: "row" },
        h("label", { text: PLAN_SETTINGS_TEXT.showAgy }),
        toggle(settings.showAntigravityPlanInNotch, (on) => {
          settings.showAntigravityPlanInNotch = on;
          void save();
        }),
      ),
      h("div", {
        class: "hint",
        text: "Avisa na ilha e no Windows quando a janela de 5h ou semanal de Claude, Codex ou Antigravity chegar a 50%, 40%, 30%, 20% e 10% restantes.",
      }),
      h(
        "div",
        { class: "row" },
        h("label", {
          text: "Avisar nos limites de cota (50% a 10% restantes)",
        }),
        toggle(settings.planThresholdAlerts, (on) => {
          settings.planThresholdAlerts = on;
          void save();
        }),
      ),
    );
  }

  draw();
  return section;
}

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
  const list = h("div", {
    style: "display:flex;flex-direction:column;gap:12px",
  });
  const draw = (rows: SubscriptionStatus[]) => {
    clear(list);
    for (const row of rows) {
      const p = providerDef(row.provider);
      const sw = toggle(row.on, (on) => {
        void Bridge.subscriptionSet(row.provider, on).then((next) => {
          if (next) draw(next);
        });
      });
      const lines: HTMLElement[] = [];
      if (row.installed) {
        lines.push(
          h("div", {
            class: "hint",
            style: "color:#22c55e",
            text: t("{tool} found ✓", { tool: row.tool }),
          }),
        );

        const authRow = h("div", { class: "row", style: "margin-top:2px" });
        authRow.append(
          statusDot(row.signedIn),
          h("span", {
            class: "hint",
            style: row.signedIn ? "color:#22c55e" : "",
            text: !row.signedIn
              ? t("Not connected")
              : row.authMode
                ? t("Connected · {detail}", { detail: row.authMode })
                : t("Connected"),
          }),
          h("span", { class: "spacer" }),
          // Signing in again (e.g. `codex login`) drops the current session first: offered only when signed out.
          ...(row.signedIn
            ? []
            : [
                h("button", {
                  class: "primary",
                  text: t("Connect"),
                  onclick: () => void Bridge.subscriptionSignIn(row.provider),
                }),
              ]),
        );
        lines.push(authRow);

        if (row.provider === "google") {
          const isOAuth =
            row.signedIn ||
            (row.authMode
              ? row.authMode.toLowerCase().includes("oauth")
              : false);
          // ~/.gemini/settings.json belongs to the Gemini CLI: diff, dated backup, then a click.
          const box = h("div", {
            style: "display:flex;flex-direction:column;gap:4px",
          });
          const back = async () => {
            const fresh = await Bridge.subscriptionStatus();
            if (fresh) draw(fresh);
          };
          box.append(
            h(
              "div",
              { class: "row", style: "margin-top:2px" },
              h("span", { class: "spacer" }),
              h("button", {
                text: isOAuth ? t("Use API key") : t("Use Google OAuth"),
                onclick: async () => {
                  clear(box);
                  try {
                    const plan = await Bridge.geminiAuthPreview(!isOAuth);
                    const confirm = h("button", {
                      class: "primary",
                      text: t("Back up and write"),
                    });
                    confirm.addEventListener("click", async () => {
                      confirm.disabled = true;
                      try {
                        await Bridge.geminiAuthApply(
                          !isOAuth,
                          plan.fingerprint,
                        );
                        await back();
                      } catch (err) {
                        confirm.disabled = false;
                        box.append(
                          h("div", {
                            class: "notice err",
                            text: String(err).replace(/^Error:\s*/, ""),
                          }),
                        );
                      }
                    });
                    box.append(
                      renderDiff(plan.diff),
                      h(
                        "div",
                        { class: "row" },
                        h("span", {
                          class: "path",
                          text: plan.backup
                            ? t("Backup → {path}", { path: plan.backup })
                            : t("No existing file — nothing to back up."),
                        }),
                      ),
                      h(
                        "div",
                        { class: "row" },
                        confirm,
                        h("button", {
                          text: t("Cancel"),
                          onclick: () => void back(),
                        }),
                      ),
                    );
                  } catch (err) {
                    // An unreadable settings.json stops here; it is never treated as empty.
                    box.append(
                      h("div", {
                        class: "notice err",
                        text: String(err).replace(/^Error:\s*/, ""),
                      }),
                      h(
                        "div",
                        { class: "row" },
                        h("button", {
                          text: t("Cancel"),
                          onclick: () => void back(),
                        }),
                      ),
                    );
                  }
                },
              }),
            ),
          );
          lines.push(box);
        }

        lines.push(
          h("div", {
            class: "hint",
            text: t(
              "Not signed in yet? Run this once in a terminal: {command}",
              { command: row.signIn },
            ),
          }),
        );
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
          {},
          h(
            "div",
            { class: "row" },
            h("i", { class: "dot", style: `background:${p.accent}` }),
            h("label", { text: SUBSCRIPTION_NAMES[row.provider] ?? p.name }),
            sw,
          ),
          ...lines,
        ),
      );
    }
  };
  void Bridge.subscriptionStatus().then((rows) => draw(rows ?? []));
  return h(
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

function apiSection(hasKey: boolean, relay: boolean): HTMLElement {
  const dot = statusDot(hasKey || relay);
  const state = h("span", { class: "hint", text: apiState(hasKey, relay) });

  const field = h("input", {
    type: "password",
    placeholder: hasKey ? `••••••••••••  ${t("(stored)")}` : "sk-ant-...",
    style: "flex:1 1 auto;min-width:0",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;

  const saveBtn = h("button", { class: "primary", text: t("Save key") });
  const clearBtn = h("button", { class: "danger", text: t("Remove") });
  const feedback = h("div", {});

  async function refresh() {
    const present = (await Bridge.secretPresent("anthropic-api-key")) ?? false;
    const ready = (await Bridge.claudeReady()) ?? false;
    dot.style.background = ready ? "#22c55e" : "#f4505e";
    state.textContent = apiState(present, ready && !present);
    field.placeholder = present
      ? `••••••••••••  ${t("(stored)")}`
      : "sk-ant-...";
    clearBtn.style.display = present ? "" : "none";
    void model.reload(present);
  }

  saveBtn.addEventListener("click", async () => {
    const value = field.value.trim();
    if (!value) return;
    clear(feedback);
    try {
      await Bridge.secretSet("anthropic-api-key", value);
      field.value = "";
      feedback.append(
        h("div", {
          class: "notice ok",
          text: t("Saved. It never touches disk."),
        }),
      );
      await refresh();
    } catch (err) {
      feedback.append(
        h("div", {
          class: "notice err",
          text: t("Could not save: {error}", { error: String(err) }),
        }),
      );
    }
  });

  clearBtn.addEventListener("click", async () => {
    clear(feedback);
    try {
      await Bridge.secretClear("anthropic-api-key");
      feedback.append(
        h("div", { class: "notice ok", text: t("Key removed.") }),
      );
      await refresh();
    } catch (err) {
      feedback.append(
        h("div", {
          class: "notice err",
          text: t("Could not remove: {error}", { error: String(err) }),
        }),
      );
    }
  });

  const model = claudeModelControl(
    () => settings.model,
    async (value) => {
      await Bridge.saveSettings({ ...settings, model: value });
      settings.model = value;
    },
  );
  void model.reload(hasKey);

  clearBtn.style.display = hasKey ? "" : "none";

  return h(
    "section",
    {},
    h("h2", {}, dot, h("span", { text: "Claude" })),
    state,
    h(
      "div",
      { class: "row" },
      h("label", { text: t("API key") }),
      field,
      saveBtn,
      clearBtn,
    ),
    model.element,
    feedback,
  );
}

// ── Active pills section ──────────────────────────────────────────────────────

/**
 * The tools you use (Mac 0.1.1–0.1.2): pick the main workspace tool, which is
 * always on and takes no slot, and declare the agents and chat providers you
 * want as pills. Services are declared in Integrations below, next to their keys.
 */
function activePillsSection(connected: Record<string, boolean>): HTMLElement {
  const slots = h("div", { class: "hint" });
  const main = h("select", {}) as HTMLSelectElement;
  for (const def of mainPillChoices())
    main.append(h("option", { value: def.id, text: def.name }));
  main.addEventListener("change", () => {
    const next = chooseMainPill(settings, main.value);
    if (!next) return;
    settings.mainPill = next.mainPill;
    settings.activeIntegrations = next.activeIntegrations;
    declaredChanged();
  });
  const groups = h("div", {
    style: "display:flex;flex-direction:column;gap:12px",
  });

  /** Why a pill would show nothing yet, as on the Mac's row. */
  function hint(def: PillDefinition): string | null {
    if (isComingSoon(def.id)) return t("Coming soon");
    if (def.connect.kind === "hooks" && !connected[def.id])
      return t("Hooks not installed");
    if (def.connect.kind === "key" && !connected[def.id])
      return t("Key not configured");
    if (def.connect.kind === "server" && !settings[def.connect.field])
      return t("Not connected");
    return null;
  }

  function row(def: PillDefinition): HTMLElement {
    const isMain = def.id === settings.mainPill;
    const on = settings.activeIntegrations.includes(def.id);
    const full =
      !isMain && !on && settings.activeIntegrations.length >= MAX_ACTIVE;
    const el = h(
      "div",
      { class: full ? "pill-row full" : "pill-row" },
      colorDot(
        def,
        "width:10px;height:10px",
        () => settings.pillColors,
        pickColor,
      ),
      h("span", { class: "name", text: def.name }),
    );
    if (isMain) {
      el.append(h("span", { class: "state", text: t("Main") }));
      return el;
    }
    const why = hint(def);
    el.append(h("span", { class: "state", text: why ?? "" }));
    const sw = h("button", {
      class: on ? "switch on" : "switch",
    }) as HTMLButtonElement;
    sw.disabled = full;
    sw.addEventListener("click", () => {
      const next = toggleDeclared(settings, def.id);
      if (!next) return;
      settings.activeIntegrations = next;
      declaredChanged();
    });
    el.append(sw);
    return el;
  }

  function draw() {
    const used = settings.activeIntegrations.length;
    slots.textContent = t(
      "{used}/{max} slots in use — the main tool doesn't take one.",
      { used, max: MAX_ACTIVE },
    );
    slots.classList.toggle("full", used >= MAX_ACTIVE);
    main.value = settings.mainPill;
    clear(groups);
    for (const cat of PILL_CATEGORIES) {
      if (cat.id === "service") continue;
      const pills = availablePills().filter((p) => p.category === cat.id);
      if (pills.length === 0) continue;
      groups.append(
        h(
          "div",
          { class: "pill-group" },
          h("h3", { text: t(cat.title) }),
          ...pills.map(row),
        ),
      );
    }
  }
  declaredViews.push(draw);
  draw();

  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("Active pills") })),
    h("div", {
      class: "hint",
      text: t(
        "Choose the tools you use. Coucou only shows what you declare here.",
      ),
    }),
    slots,
    h("div", { class: "row" }, h("label", { text: t("Main tool") }), main),
    groups,
  );
}

// ── Chat providers section ────────────────────────────────────────────────────

function chatLocationSection(): HTMLElement {
  const input = h("input", {
    type: "text",
    placeholder: "Cidade, UF",
    maxLength: 120,
    spellcheck: "false",
    autocomplete: "off",
    style: "flex:1 1 auto;min-width:0",
  }) as HTMLInputElement;
  input.value = settings.chatLocation;
  const saveBtn = h("button", { class: "primary", text: "Salvar" });
  const clearBtn = h("button", { text: "Apagar" }) as HTMLButtonElement;
  const note = h("div", { class: "hint" });
  const refresh = () => {
    clearBtn.disabled = !settings.chatLocation;
  };
  async function store(value: string, done: string) {
    try {
      settings.chatLocation = value;
      await save();
      note.className = "hint";
      note.textContent = done;
    } catch (err) {
      note.className = "notice err";
      note.textContent = String(err).replace(/^Error:\s*/, "");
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
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: "Sua localização" })),
    h("div", {
      class: "hint",
      text: "Opcional. Se você preencher, a cidade é enviada ao provedor do chat junto com cada pergunta, para respostas locais como clima e lugares. Apague para parar de enviar.",
    }),
    h("div", { class: "row" }, input, saveBtn, clearBtn),
    note,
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

function chatProvidersSection(
  present: Record<string, boolean>,
  keyChanged: (key: string, on: boolean) => void,
): HTMLElement {
  const list = h("div", {
    style: "display:flex;flex-direction:column;gap:8px",
  });
  for (const def of CLOUD) {
    const p = providerDef(def.id);
    const key = p.key;
    if (!key) continue;
    const input = h("input", {
      type: "password",
      placeholder: present[key] ? CHAT_STRINGS.stored : def.placeholder,
      autocomplete: "off",
      spellcheck: "false",
      style: "flex:1 1 auto;min-width:0",
    }) as HTMLInputElement;
    const dotEl = statusDot(present[key] ?? false);
    const saveBtn = h("button", { text: CHAT_STRINGS.save });
    const removeBtn = h("button", {
      class: "danger",
      text: CHAT_STRINGS.remove,
    });
    const refresh = () => {
      input.placeholder = present[key] ? CHAT_STRINGS.stored : def.placeholder;
      dotEl.style.background = present[key] ? "#22c55e" : "#f4505e";
      removeBtn.style.display = present[key] ? "" : "none";
    };
    saveBtn.addEventListener("click", async () => {
      const value = input.value.trim();
      if (!value) return;
      try {
        await Bridge.secretSet(key, value);
        present[key] = true;
        input.value = "";
        keyChanged(key, true);
      } catch {
        dotEl.style.background = "#f5a524";
        return;
      }
      refresh();
    });
    removeBtn.addEventListener("click", async () => {
      try {
        await Bridge.secretClear(key);
        present[key] = false;
        keyChanged(key, false);
      } catch {
        dotEl.style.background = "#f5a524";
        return;
      }
      refresh();
    });
    refresh();
    list.append(
      h(
        "div",
        { class: "row" },
        h(
          "label",
          {},
          h("i", {
            class: "dot",
            style: `background:${p.accent};margin-right:8px`,
          }),
          h("span", { text: def.name }),
        ),
        input,
        saveBtn,
        removeBtn,
        dotEl,
      ),
      h("div", {
        class: "hint",
        style: "margin:-4px 0 0 144px",
        text: t("Key from {site}", { site: def.where }),
      }),
    );
  }
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: CHAT_STRINGS.providersTitle })),
    h("div", { class: "hint", text: CHAT_STRINGS.providersHint }),
    list,
  );
}

// ── Local models section ──────────────────────────────────────────────────────

type LocalId = "ollama" | "lmstudio" | "custom";

/** Redraws the local models section after a change made elsewhere (the island). */
let localRedraw: (() => void) | null = null;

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
        ? h("div", { class: "notice warn", text: CHAT_STRINGS.keyOverHttp })
        : h("div", { class: "hint", text: CHAT_STRINGS.remoteHttp });
    case "invalid":
      return url.trim()
        ? h("div", { class: "notice err", text: CHAT_STRINGS.invalid })
        : null;
  }
}

function localSection(customKey: boolean): HTMLElement {
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:14px",
  });
  const section = h(
    "section",
    {},
    h("h2", {}, h("span", { text: CHAT_STRINGS.localTitle })),
    h("div", { class: "hint", text: CHAT_STRINGS.localHint }),
    body,
  );
  const redraw = () => {
    clear(body);
    for (const id of Object.keys(LOCAL) as LocalId[])
      body.append(serverBlock(id));
  };

  function serverBlock(id: LocalId): HTMLElement {
    const def = LOCAL[id];
    const p = providerDef(id);
    const field = p.urlField;
    if (!field) throw new Error(`Missing urlField for local provider ${id}`);
    const connected = settings[field] !== "";
    const status = h("div", {});
    const exposure = h("div", {});
    const label = h(
      "label",
      {},
      h("i", {
        class: "dot",
        style: `background:${p.accent};margin-right:8px`,
      }),
      h("span", { text: t(def.name) }),
    );
    const block = h("div", {
      style: "display:flex;flex-direction:column;gap:6px",
    });

    if (connected) {
      const inUse = settings.chatProvider === id;
      const use = h("button", {
        class: inUse ? "" : "primary",
        text: inUse ? CHAT_STRINGS.inUse : CHAT_STRINGS.useInChat,
      });
      use.disabled = inUse;
      use.addEventListener("click", () => {
        settings.chatProvider = id;
        void save().then(redraw);
      });
      const disconnect = h("button", {
        class: "danger",
        text: CHAT_STRINGS.disconnect,
      });
      disconnect.addEventListener("click", async () => {
        settings[field] = "";
        if (settings.chatProvider === id) settings.chatProvider = "anthropic";
        if (id === "custom") {
          await Bridge.secretClear(CUSTOM_SERVER_KEY).catch(() => {});
          customKey = false;
        }
        await save();
        redraw();
      });
      block.append(
        h(
          "div",
          { class: "row" },
          label,
          h("span", { class: "path", text: settings[field] }),
          statusDot(true),
          use,
          disconnect,
        ),
        status,
      );
      exposure.append(
        exposureNotice(settings[field], id === "custom" && customKey) ?? "",
      );
      block.append(exposure);
      return block;
    }

    const input = h("input", {
      type: "text",
      placeholder: def.usual || "https://llm.example.com",
      style: "flex:1 1 auto;min-width:0",
      spellcheck: "false",
      autocomplete: "off",
    }) as HTMLInputElement;
    // A custom server may want a key; it goes to the keychain, never to settings.json.
    const key = h("input", {
      type: "password",
      placeholder: customKey ? CHAT_STRINGS.stored : CHAT_STRINGS.keyOptional,
      style: "flex:1 1 auto;min-width:0",
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;
    const connect = h("button", {
      class: "primary",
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
        if (id === "custom" && key.value.trim()) {
          // Stored with this address: the key is only ever sent there.
          await Bridge.localSetKey(input.value || def.usual, key.value.trim());
          key.value = "";
          customKey = true;
        }
        const server = await Bridge.localConnect(id, input.value);
        if (!server.models.length) {
          clear(status);
          status.append(
            h("div", {
              class: "notice err",
              text: CHAT_STRINGS.noModels(t(def.name)),
            }),
          );
        } else {
          settings[field] = server.url;
          if (!server.models.includes(settings.chatModels[id] ?? "")) {
            settings.chatModels = {
              ...settings.chatModels,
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
          h("div", {
            class: "notice err",
            text: String(err).replace(/^Error:\s*/, ""),
          }),
        );
      }
      connect.disabled = false;
    });

    block.append(h("div", { class: "row" }, label, input, connect));
    if (id === "custom")
      block.append(h("div", { class: "row" }, h("label", { text: "" }), key));
    block.append(status, exposure);
    showExposure();
    return block;
  }

  redraw();
  localRedraw = redraw;
  return section;
}

// ── Integrations section ──────────────────────────────────────────────────────

interface IntegrationDef {
  id: string;
  name: string;
  color: string;
  /** Credential Manager keys, in the order they are shown. */
  fields: {
    key: string;
    label: string;
    placeholder: string;
    secret: boolean;
  }[];
  /** What the key needs, shown under its field. */
  hint?: string;
}

const INTEGRATIONS: IntegrationDef[] = [
  {
    id: "integration_stripe",
    name: "Stripe",
    color: "#0570DE",
    fields: [
      {
        key: "stripe-api-key",
        label: N_("Secret key"),
        placeholder: "sk_live_…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_github",
    name: "GitHub",
    color: "#F4505E",
    fields: [
      {
        key: "github-token",
        label: N_("Token"),
        placeholder: "ghp_…",
        secret: true,
      },
      {
        key: "github-pr-token",
        label: N_("Optional token for draft PRs"),
        placeholder: "github_pat_…",
        secret: true,
      },
    ],
    hint: N_(
      "Classic token with the repo scope, or fine-grained with read access to Pull requests, Commit statuses and Actions.",
    ),
  },
  {
    id: "integration_gitlab",
    name: "GitLab",
    color: "#FC6D26",
    fields: [
      {
        key: "gitlab-url",
        label: N_("Instance URL"),
        placeholder: "https://gitlab.com",
        secret: false,
      },
      {
        key: "gitlab-token",
        label: N_("Token"),
        placeholder: "glpat-…",
        secret: true,
      },
    ],
    hint: N_("Personal access token with read_api and read_user scopes."),
  },
  {
    id: "integration_gitea",
    name: "Gitea",
    color: "#609926",
    fields: [
      {
        key: "gitea-url",
        label: N_("Instance URL"),
        placeholder: "https://gitea.example.com",
        secret: false,
      },
      {
        key: "gitea-token",
        label: N_("Token"),
        placeholder: "…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_vercel",
    name: "Vercel",
    color: "#7C5CFF",
    fields: [
      {
        key: "vercel-token",
        label: N_("Token"),
        placeholder: "…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_n8n",
    name: "n8n",
    color: "#F29B38",
    fields: [
      {
        key: "n8n-url",
        label: N_("Instance URL"),
        placeholder: "https://n8n.example.com",
        secret: false,
      },
      {
        key: "n8n-api-key",
        label: N_("API key"),
        placeholder: "…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_resend",
    name: "Resend",
    color: "#22C55E",
    fields: [
      {
        key: "resend-api-key",
        label: N_("API key"),
        placeholder: "re_…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_notion",
    name: "Notion",
    color: "#8C8C8C",
    fields: [
      {
        key: "notion-api-key",
        label: N_("Integration token"),
        placeholder: "ntn_…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_calcom",
    name: "Cal.com",
    color: "#C9956A",
    fields: [
      {
        key: "calcom-api-key",
        label: N_("API key"),
        placeholder: "cal_…",
        secret: true,
      },
    ],
  },
  // Nothing to enter: Spotify is read from the OS (src-tauri/src/spotify.rs).
  { id: "integration_spotify", name: "Spotify", color: "#1DB954", fields: [] },
  // Nothing to enter either: read from the web app's or the client's media session.
  {
    id: "integration_youtubemusic",
    name: "YouTube Music",
    color: "#FF0033",
    fields: [],
  },
  // Qualquer player: segue a sessão de mídia atual do Windows (src-tauri/src/music.rs).
  {
    id: "integration_player",
    name: "Player de música",
    color: "#8B5CF6",
    fields: [],
  },
];

const MAX_ACTIVE = MAX_DECLARED;

/** Everything that shows the declared pills, redrawn when any of them changes. */
const declaredViews: (() => void)[] = [];

function declaredChanged() {
  for (const redraw of declaredViews) redraw();
  void save();
}

function formatGoogleTimestamp(iso: string | null): string {
  if (!iso) return "Nunca";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("pt-BR");
}

function googleSection(
  initial: GoogleStatus | null,
  initialError: string | null,
): HTMLElement {
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const section = h(
    "section",
    {},
    h("h2", {}, h("span", { text: "Google (Drive e Calendar)" })),
    h("div", {
      class: "hint",
      text: "Credenciais próprias do seu projeto no Google Cloud (uso pessoal) guardadas apenas no cofre do sistema. O backup do PC usa a subpasta isolada Segunda Mente/Lumen-PC e eventos no Calendar nunca convidam terceiros.",
    }),
    body,
  );

  let status = initial;
  let error = initialError;
  let notice = "";
  let busy = false;
  let confirmRestore = false;
  let wizardOpen = false;
  const wizard = googleWizard(
    (text, onclick, kind = "") => {
      const b = h("button", {
        class: kind === "primary" ? "primary" : "",
        text,
      });
      b.addEventListener("click", onclick);
      return b as HTMLButtonElement;
    },
    (next) => {
      if (next.connected) {
        status = next;
        draw();
      }
    },
  );

  async function runAction(fn: () => Promise<void>) {
    busy = true;
    error = null;
    notice = "";
    draw();
    try {
      await fn();
      status = await GoogleBridge.status();
    } catch (err) {
      error = String(err).replace(/^Error:\s*/, "");
    } finally {
      busy = false;
      draw();
    }
  }

  const draw = () => {
    clear(body);

    if (!status) {
      const retry = h("button", { text: "Recarregar status Google" });
      retry.disabled = busy;
      retry.addEventListener(
        "click",
        () =>
          void runAction(async () => {
            status = await GoogleBridge.status();
          }),
      );
      body.append(retry);
      if (error) body.append(h("div", { class: "notice err", text: error }));
      return;
    }

    // 0) O assistente passo a passo (só cliques), o mesmo da página Agenda do Hub
    if (!status.connected) {
      const toggleWizard = h("button", {
        class: status.configured ? "" : "primary",
        text: wizardOpen ? "Fechar o assistente" : "Conectar com passo a passo",
      });
      toggleWizard.disabled = busy;
      toggleWizard.addEventListener("click", () => {
        wizardOpen = !wizardOpen;
        if (wizardOpen) void wizard.start();
        draw();
      });
      body.append(toggleWizard);
      if (wizardOpen) body.append(wizard.el);
    }

    // 1) Client ID / JSON OAuth do projeto Google Cloud próprio
    const clientInput = h("textarea", {
      rows: "2",
      placeholder: status.configured
        ? `Client ID salvo (${status.clientIdPreview ?? ""}) — cole outro Client ID ou JSON para substituir`
        : "Cole seu Client ID (.apps.googleusercontent.com) ou o JSON OAuth baixado do Google Cloud Console",
      spellcheck: "false",
      style: "width:100%;resize:vertical",
    }) as HTMLTextAreaElement;
    const secretInput = h("input", {
      type: "password",
      placeholder: status.hasClientSecret
        ? CHAT_STRINGS.stored
        : "Client Secret (opcional se já vier no JSON)",
      autocomplete: "off",
      spellcheck: "false",
      style: "flex:1 1 auto;min-width:0",
    }) as HTMLInputElement;

    const saveCfgBtn = h("button", {
      class: status.configured ? "" : "primary",
      text: "Salvar credencial",
    });
    saveCfgBtn.disabled = busy;
    saveCfgBtn.addEventListener("click", () => {
      const raw = clientInput.value.trim();
      if (!raw) {
        error = "Informe o Client ID ou cole o JSON OAuth do Google Cloud.";
        draw();
        return;
      }
      void runAction(async () => {
        status = await GoogleBridge.saveClientConfig(
          raw,
          secretInput.value.trim() || null,
        );
        notice = "Credencial Google salva no Credential Manager.";
      });
    });

    const clearCfgBtn = status.configured
      ? h("button", { text: "Limpar credencial" })
      : null;
    if (clearCfgBtn) {
      clearCfgBtn.disabled = busy;
      clearCfgBtn.addEventListener(
        "click",
        () =>
          void runAction(async () => {
            confirmRestore = false;
            status = await GoogleBridge.clearClientConfig();
            notice = "Credencial e sessão Google removidas do cofre.";
          }),
      );
    }

    body.append(
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
        statusDot(status.configured),
        h("strong", {
          text: status.configured
            ? "Projeto OAuth configurado"
            : "Projeto OAuth ainda não configurado",
        }),
        status.clientIdPreview
          ? h("span", { class: "hint", text: status.clientIdPreview })
          : null,
      ),
      clientInput,
      h("div", { class: "row" }, secretInput, saveCfgBtn, clearCfgBtn),
    );

    // 2) Autenticação PKCE
    const authRow = h("div", {
      style:
        "display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--line, #333)",
    });
    authRow.append(
      statusDot(status.connected),
      h("strong", {
        text: status.connected
          ? `Conectada${status.email ? `: ${status.email}` : ""}`
          : "Desconectada",
      }),
    );
    if (status.displayName) {
      authRow.append(
        h("span", { class: "hint", text: `(${status.displayName})` }),
      );
    }
    if (!status.connected) {
      const signInBtn = h("button", {
        class: "primary",
        text: busy ? "Aguardando login no navegador…" : "Entrar com Google",
      });
      signInBtn.disabled = busy || !status.configured;
      signInBtn.addEventListener(
        "click",
        () =>
          void runAction(async () => {
            confirmRestore = false;
            status = await GoogleBridge.signIn();
            notice = "Conta Google conectada via OAuth PKCE.";
          }),
      );
      authRow.append(signInBtn);
    } else {
      const signOutBtn = h("button", { text: "Sair da conta Google" });
      signOutBtn.disabled = busy;
      signOutBtn.addEventListener(
        "click",
        () =>
          void runAction(async () => {
            confirmRestore = false;
            status = await GoogleBridge.signOut();
            notice = "Sessão Google encerrada.";
          }),
      );
      authRow.append(signOutBtn);
    }
    body.append(authRow);

    // 3) Backup semanal e restauração no Google Drive (`Segunda Mente/Lumen-PC`)
    const driveBox = h("div", {
      style:
        "display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid var(--line, #333)",
    });
    driveBox.append(
      h(
        "div",
        { class: "row" },
        h("label", { text: "Backup semanal automático" }),
        toggle(status.weeklyBackupEnabled, (enabled) => {
          void runAction(async () => {
            status = await GoogleBridge.setWeeklyBackup(enabled);
            notice = enabled
              ? "Backup semanal no Google Drive ativado."
              : "Backup semanal automático desativado.";
          });
        }),
      ),
      h("div", {
        class: "hint",
        text: `Destino no Drive: ${status.driveFolder} · Último backup: ${formatGoogleTimestamp(status.lastBackupAt)} · Última restauração: ${formatGoogleTimestamp(status.lastRestoreAt)}`,
      }),
    );

    if (status.lastBackupError) {
      driveBox.append(
        h("div", {
          class: "notice err",
          text: `Último erro de backup: ${status.lastBackupError}`,
        }),
      );
    }

    if (status.connected) {
      const backupBtn = h("button", {
        text: busy ? "Processando…" : "Fazer backup agora",
      });
      backupBtn.disabled = busy;
      backupBtn.addEventListener(
        "click",
        () =>
          void runAction(async () => {
            confirmRestore = false;
            const summary = await GoogleBridge.backupNow();
            notice = `Backup enviado para ${summary.driveFolder} (${summary.notesCount} notas).`;
          }),
      );

      const restoreBtn = h("button", { text: "Restaurar backup" });
      restoreBtn.disabled = busy;
      restoreBtn.addEventListener("click", () => {
        confirmRestore = true;
        draw();
      });

      driveBox.append(h("div", { class: "row" }, backupBtn, restoreBtn));

      if (confirmRestore) {
        const confirmBtn = h("button", {
          class: "primary",
          text: "Confirmar restauração",
        });
        confirmBtn.disabled = busy;
        confirmBtn.addEventListener(
          "click",
          () =>
            void runAction(async () => {
              confirmRestore = false;
              const res = await GoogleBridge.restoreBackup();
              notice = `Backup de ${formatGoogleTimestamp(res.backupCreatedAt)} restaurado (${res.notesRestored} notas). Snapshot pré-restauração salvo.`;
            }),
        );
        const cancelBtn = h("button", { text: "Cancelar" });
        cancelBtn.disabled = busy;
        cancelBtn.addEventListener("click", () => {
          confirmRestore = false;
          draw();
        });
        driveBox.append(
          h("div", {
            class: "notice warn",
            text: "Atenção: isso substituirá tarefas, notas (.json), personas e preferências pelos dados do Drive (um backup local de segurança será gravado antes).",
          }),
          h("div", { class: "row" }, confirmBtn, cancelBtn),
        );
      }
    }

    body.append(driveBox);
    if (error) body.append(h("div", { class: "notice err", text: error }));
    if (notice) body.append(h("div", { class: "hint", text: notice }));
  };

  draw();
  return section;
}

function integrationsSection(present: Record<string, boolean>): HTMLElement {
  const note = h("div", { class: "hint" });
  const list = h("div", {
    style: "display:flex;flex-direction:column;gap:14px",
  });

  function updateNote() {
    const used = settings.activeIntegrations.length;
    note.textContent = t(
      "Pick up to {max} pills to show next to Mochi — {used}/{max} in use. Keys are stored in the {store}, never on disk.",
      { max: MAX_ACTIVE, used, store: KEY_STORE },
    );
  }
  declaredViews.push(updateNote);

  const offered = new Set(availablePills().map((p) => p.id));
  for (const def of INTEGRATIONS.filter((d) => offered.has(d.id))) {
    const active = settings.activeIntegrations.includes(def.id);
    const sw = h("button", { class: active ? "switch on" : "switch" });
    sw.addEventListener("click", () => {
      const on = settings.activeIntegrations.includes(def.id);
      if (on) {
        settings.activeIntegrations = settings.activeIntegrations.filter(
          (x) => x !== def.id,
        );
      } else {
        if (settings.activeIntegrations.length >= MAX_ACTIVE) return;
        settings.activeIntegrations = [...settings.activeIntegrations, def.id];
      }
      sw.classList.toggle("on", !on);
      declaredChanged();
    });

    const rows = h("div", {
      style:
        "display:flex;flex-direction:column;gap:6px;flex:1 1 auto;min-width:0",
    });
    for (const field of def.fields) {
      const input = h("input", {
        type: field.secret ? "password" : "text",
        placeholder: present[field.key]
          ? CHAT_STRINGS.stored
          : field.placeholder,
        autocomplete: "off",
        spellcheck: "false",
        style: "flex:1 1 auto;min-width:0",
      }) as HTMLInputElement;
      const saveBtn = h("button", { text: t("Save") });
      const dotEl = statusDot(present[field.key] ?? false);
      saveBtn.addEventListener("click", async () => {
        const value = input.value.trim();
        try {
          await Bridge.secretSet(field.key, value);
          present[field.key] = value.length > 0;
          input.value = "";
          input.placeholder = value ? CHAT_STRINGS.stored : field.placeholder;
          dotEl.style.background = value ? "#22c55e" : "#f4505e";
        } catch {
          dotEl.style.background = "#f5a524";
        }
      });
      rows.append(
        h(
          "div",
          { class: "row" },
          h("label", { style: "min-width:104px", text: t(field.label) }),
          input,
          saveBtn,
          dotEl,
        ),
      );
    }

    if (def.hint) rows.append(h("div", { class: "hint", text: t(def.hint) }));
    if (def.id === "integration_player") {
      rows.append(
        h("div", {
          class: "hint",
          style: "padding-top:5px",
          text: "Segue o que está tocando no Windows, em qualquer player: navegador, YouTube Music, Apple Music, VLC…",
        }),
        h(
          "div",
          { class: "row" },
          h("label", { style: "min-width:104px", text: "Mostrar letra" }),
          toggle(settings.showLyrics, (v) => {
            settings.showLyrics = v;
            void save();
          }),
        ),
        h("div", {
          class: "hint",
          text: "Letra sincronizada do LRCLIB (lrclib.net), sem conta. Só com isto ligado o Lumen consulta a internet: envia o artista, o título e a duração da faixa. As letras ficam guardadas neste computador.",
        }),
      );
    }
    if (def.id === "integration_spotify") {
      // As on the Mac's row: said only when there is no Spotify to launch.
      const hint = h("div", { class: "hint", style: "padding-top:5px" });
      rows.append(hint);
      void Bridge.spotifyInstalled().then((ok) => {
        hint.textContent = ok === false ? t("Not installed") : "";
      });
    }

    list.append(
      h(
        "div",
        { style: "display:flex;gap:12px;align-items:flex-start" },
        h(
          "div",
          {
            style:
              "display:flex;align-items:center;gap:8px;min-width:132px;padding-top:4px",
          },
          sw,
          colorDot(def, "", () => settings.pillColors, pickColor),
          h("span", { style: "font-size:12.5px", text: def.name }),
        ),
        rows,
      ),
    );
  }

  updateNote();
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("Integrations") })),
    note,
    list,
  );
}

// Ponte do Orbit com a placa pelo relay (src-tauri/src/orbit/ponte.rs). Só pt-BR (D-053.7).
const PONTE_ORBIT_FIELDS: IntegrationDef["fields"] = [
  {
    key: "orbit-ponte-relay-url",
    label: "Relay (URL)",
    placeholder: "https://…/v1/orbit/sua-sala",
    secret: false,
  },
  {
    key: "orbit-ponte-relay-key",
    label: "Chave do relay",
    placeholder: "…",
    secret: true,
  },
  {
    key: "orbit-ponte-orbit-url",
    label: "Orbit (URL)",
    placeholder: "http://127.0.0.1:8090",
    secret: false,
  },
  {
    key: "orbit-ponte-orbit-key",
    label: "Chave do Orbit",
    placeholder: "orbd_…",
    secret: true,
  },
];

function ponteOrbitSection(present: Record<string, boolean>): HTMLElement {
  const rows = h("div", {
    style: "display:flex;flex-direction:column;gap:6px",
  });
  for (const field of PONTE_ORBIT_FIELDS) {
    const input = h("input", {
      type: field.secret ? "password" : "text",
      placeholder: present[field.key] ? CHAT_STRINGS.stored : field.placeholder,
      autocomplete: "off",
      spellcheck: "false",
      style: "flex:1 1 auto;min-width:0",
    }) as HTMLInputElement;
    const saveBtn = h("button", { text: "Salvar" });
    const dotEl = statusDot(present[field.key] ?? false);
    saveBtn.addEventListener("click", async () => {
      const value = input.value.trim();
      try {
        await Bridge.secretSet(field.key, value);
        present[field.key] = value.length > 0;
        input.value = "";
        input.placeholder = value ? CHAT_STRINGS.stored : field.placeholder;
        dotEl.style.background = value ? "#22c55e" : "#f4505e";
      } catch {
        dotEl.style.background = "#f5a524";
      }
    });
    rows.append(
      h(
        "div",
        { class: "row" },
        h("label", { style: "min-width:104px", text: field.label }),
        input,
        saveBtn,
        dotEl,
      ),
    );
  }
  const hint = h("div", {
    class: "hint",
    text: "Leva o Orbit à placa em qualquer rede, pela Cloudflare. Com os quatro campos salvos, o Lumen envia os dados do Orbit ao relay a cada 15 s e repassa as ações da placa. Os dados vão sem cifra para a sua conta da Cloudflare. Salvar um campo vazio desliga a ponte.",
  });
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: "Ponte do Orbit com a placa" })),
    hint,
    rows,
  );
}

/** WhatsApp (experimental), under the other integrations: its pill is turned on from its own switch. */
function whatsappSections(): HTMLElement[] {
  if (!availablePills().some((p) => p.id === WHATSAPP_ID))
    return [whatsappPessoalSection({ toggle })];
  return [
    whatsappSection({
      toggle,
      maxPills: MAX_ACTIVE,
      pillActive: () => settings.activeIntegrations.includes(WHATSAPP_ID),
      setPill: (on) => {
        const has = settings.activeIntegrations.includes(WHATSAPP_ID);
        if (on && !has && settings.activeIntegrations.length < MAX_ACTIVE) {
          settings.activeIntegrations = [
            ...settings.activeIntegrations,
            WHATSAPP_ID,
          ];
        } else if (!on && has) {
          settings.activeIntegrations = settings.activeIntegrations.filter(
            (x) => x !== WHATSAPP_ID,
          );
        } else {
          return;
        }
        declaredChanged();
      },
    }),
    whatsappPessoalSection({ toggle }),
  ];
}

/** Avisos do Windows: a pílula liga com a leitura, como a do WhatsApp. */
function avisosWindowsSections(): HTMLElement[] {
  if (!availablePills().some((p) => p.id === AVISOS_WINDOWS_ID)) return [];
  return [
    avisosWindowsSection({
      toggle,
      pillActive: () => settings.activeIntegrations.includes(AVISOS_WINDOWS_ID),
      setPill: (on) => {
        const has = settings.activeIntegrations.includes(AVISOS_WINDOWS_ID);
        if (on && !has && settings.activeIntegrations.length < MAX_ACTIVE) {
          settings.activeIntegrations = [
            ...settings.activeIntegrations,
            AVISOS_WINDOWS_ID,
          ];
        } else if (!on && has) {
          settings.activeIntegrations = settings.activeIntegrations.filter(
            (x) => x !== AVISOS_WINDOWS_ID,
          );
        } else {
          return;
        }
        declaredChanged();
      },
    }),
  ];
}

// ── General section ───────────────────────────────────────────────────────────

/**
 * Puts the General fields back in line with the settings after a change made
 * elsewhere (the island's own settings change sound, volume and auto-close).
 */
let generalSync: (() => void) | null = null;

export function generalSection(): HTMLElement {
  const volume = h("input", {
    type: "range",
    min: "0",
    max: "0.2",
    step: "0.005",
    value: String(settings.soundVolume),
  }) as HTMLInputElement;
  volume.addEventListener("input", () => {
    settings.soundVolume = Number(volume.value);
    void save();
  });

  // Your own sounds: the folder, a reload, and how many are replaced.
  const customCount = h("span", { class: "hint" });
  const countCustom = () =>
    void Bridge.customSounds(SOUND_NAMES).then((own) => {
      const n = own?.length ?? 0;
      customCount.textContent = n > 0 ? t("{0} custom", { 0: n }) : "";
    });
  countCustom();
  const soundsFolder = h("button", {
    text: t("Open sounds folder"),
    onclick: () => void Bridge.revealSoundsFolder(),
  });
  const reloadSounds = h("button", {
    text: t("Reload sounds"),
    onclick: () =>
      void Bridge.reloadSounds().then(() =>
        window.setTimeout(countCustom, 300),
      ),
  });

  const autoClose = h("input", {
    type: "number",
    min: "5",
    max: "120",
    step: "1",
    value: String(Math.round(settings.autoCloseInterval)),
    style: "width:72px",
  }) as HTMLInputElement;
  autoClose.addEventListener("change", () => {
    settings.autoCloseInterval = Math.max(
      5,
      Math.min(120, Number(autoClose.value) || 15),
    );
    autoClose.value = String(settings.autoCloseInterval);
    void save();
  });

  // The closed island (core/closed.ts): what stays at the top of the screen.
  const closed = h("select", {}) as HTMLSelectElement;
  closed.append(
    h("option", {
      value: "mochi",
      text: t("Mochi, as on a Mac without a notch"),
    }),
    h("option", { value: "time", text: t("The time") }),
    h("option", { value: "datetime", text: t("The date and the time") }),
    h("option", { value: "claude", text: t("Claude usage") }),
    h("option", { value: "music", text: t("What's playing") }),
    h("option", { value: "empty", text: t("Nothing, just the island") }),
    h("option", { value: "hidden", text: t("Hide the island") }),
  );
  closed.value = closedIsland(settings.closedIsland);
  closed.addEventListener("change", () => {
    settings.closedIsland = closed.value;
    void save();
  });

  const corner = h("select", {}) as HTMLSelectElement;
  for (const [value, label] of [
    ["top", N_("Notch (top centre)")],
    ["topLeft", N_("Top left")],
    ["topRight", N_("Top right")],
    ["bottomLeft", N_("Bottom left")],
    ["bottomRight", N_("Bottom right")],
  ])
    corner.append(h("option", { value, text: t(label) }));
  // Dragged to a spot of its own ("top@0.3"): shown as such, until a fixed place is picked.
  if (settings.islandCorner.includes("@")) {
    corner.append(
      h("option", { value: settings.islandCorner, text: "Onde você arrastou" }),
    );
  }
  corner.value = settings.islandCorner;
  if (!corner.value) corner.value = "top";
  corner.addEventListener("change", () => {
    settings.islandCorner = corner.value;
    void save();
  });

  const screen = h("select", {}) as HTMLSelectElement;
  screen.append(
    h("option", { value: "primary", text: t("Main display") }),
    h("option", { value: "cursor", text: t("Display under the cursor") }),
  );
  screen.value = settings.screen;
  void Bridge.listMonitors().then((list) => {
    for (const m of list ?? [])
      screen.append(h("option", { value: m.key, text: m.label }));
    // Set again now the option exists. A display saved under an older key (moved,
    // resized, or saved before names were kept) is shown by its place or its
    // name; one that is gone shows as the main one.
    const saved = settings.screen;
    const [place, name] = saved.split("|");
    const keys = (list ?? []).map((m) => m.key);
    screen.value =
      keys.find((k) => k === saved) ??
      (saved.startsWith("at:")
        ? keys.find((k) => k.split("|")[0] === place)
        : undefined) ??
      (name ? keys.find((k) => k.split("|")[1] === name) : undefined) ??
      saved;
    if (!screen.value) screen.value = "primary";
  });
  screen.addEventListener("change", () => {
    settings.screen = screen.value;
    void save();
  });

  const sound = toggle(settings.soundEnabled, (v) => {
    settings.soundEnabled = v;
    void save();
  });
  const openOnHover = toggle(settings.openOnHover, (v) => {
    settings.openOnHover = v;
    void save();
  });
  const pcVitals =
    HOST_OS === "windows"
      ? toggle(settings.mochiReactsToPc, (v) => {
          settings.mochiReactsToPc = v;
          void save();
        })
      : null;
  const autostart = toggle(settings.autostart, (v) => {
    settings.autostart = v;
    void save();
  });
  generalSync = () => {
    setSwitch(sound, settings.soundEnabled);
    setSwitch(openOnHover, settings.openOnHover);
    if (pcVitals) setSwitch(pcVitals, settings.mochiReactsToPc);
    setSwitch(autostart, settings.autostart);
    // A field being edited keeps what is in it; it catches up when it is left.
    if (document.activeElement !== volume)
      volume.value = String(settings.soundVolume);
    if (document.activeElement !== autoClose) {
      autoClose.value = String(Math.round(settings.autoCloseInterval));
    }
  };
  volume.addEventListener("blur", () => generalSync?.());
  autoClose.addEventListener("blur", () => generalSync?.());

  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("General") })),
    h("div", { class: "row" }, h("label", { text: t("Sound") }), sound, volume),
    h("div", { class: "row" }, soundsFolder, reloadSounds, customCount),
    h("div", {
      class: "hint",
      text: t(
        "Drop a file named like one of Mochi's sounds (finish.wav, approval.mp3, greet.m4a…) in the sounds folder to replace it, then Reload.",
      ),
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Open on hover") }),
      openOnHover,
    ),
    h("div", {
      class: "hint",
      text: t(
        "Hovering the island opens it; it folds again shortly after the pointer leaves. Click inside to keep it open.",
      ),
    }),
    ...(pcVitals
      ? [
          h(
            "div",
            { class: "row" },
            h("label", { text: t("Mochi reacts to your PC") }),
            pcVitals,
          ),
          h("div", {
            class: "hint",
            text: t(
              "Mochi reacts to your CPU, memory, temperature and battery while he is visible.",
            ),
          }),
        ]
      : []),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Open for every pill’s alerts") }),
      toggle(settings.alertsFromAllPills, (v) => {
        settings.alertsFromAllPills = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: t(
        "When a pill other than the one shown finishes or hits an error, the notch shows it for a moment, then the pill you had comes back.",
      ),
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Clicking an agent opens its window") }),
      toggle(settings.clickOpensWindow, (v) => {
        settings.clickOpensWindow = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: t(
        "A click on a session's pill brings its terminal or editor forward, as Open terminal does.",
      ),
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Show clock in the island") }),
      toggle(settings.showClock, (v) => {
        settings.showClock = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: t(
        "The date and the time in the middle of the island when it is compact.",
      ),
    }),
    h("div", { class: "row" }, h("label", { text: t("Position") }), corner),
    h("div", {
      class: "hint",
      text: "Ou segure a ilha (fora da Bússola e dos botões) e arraste: ao soltar, ela gruda na borda mais próxima.",
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Closed island shows") }),
      closed,
    ),
    h("div", {
      class: "hint",
      text: t(
        "A PC has no notch: once closed, a small island stays at the top of the screen. Hover it to bring Coucou back. Hidden, move the pointer to the very top of the screen.",
      ),
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Auto-close") }),
      autoClose,
      h("span", {
        class: "hint",
        text: t("seconds after you leave the island"),
      }),
    ),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Island lives on") }),
      screen,
    ),
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Launch at startup") }),
      autostart,
    ),
    ...(LUMEN_WINDOWS ? falasRows() : []),
    ...(LUMEN_WINDOWS ? appProfilesRows() : []),
    ...recapRows(),
    ...mochiAuditRows(),
    ...mochiPermissionsRows(),
    ...updateRows(toggle, version),
    ...(LUMEN_WINDOWS ? backupRows() : []),
    languageRow(),
  );
}

/**
 * Settings → General → Language, as on the Mac: "System" follows the
 * system's language when Coucou has it (else English), or one of the ten.
 * Both windows and the tray switch in place, without a restart.
 */
function languageRow(): HTMLElement {
  const select = h("select", {}) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("System") }));
  for (const { code, name } of LANGUAGES)
    select.append(h("option", { value: code, text: name, lang: code }));
  select.value = LANGUAGES.some((l) => l.code === settings.language)
    ? settings.language
    : "";
  select.addEventListener("change", () => {
    settings.language = select.value;
    void save();
    applyLanguage();
  });
  return h(
    "div",
    { class: "row" },
    h("label", { text: t("Language") }),
    select,
  );
}

// ── Shortcuts section ─────────────────────────────────────────────────────────

const SHORTCUTS_UI = {
  get title() {
    return t("Shortcuts");
  },
  get hint() {
    return t(
      "Work from any app. Click a shortcut to change it, then press the new keys — Esc cancels, Backspace removes it.",
    );
  },
  get global() {
    return t("From anywhere");
  },
  get island() {
    return t("In the open island");
  },
  get recording() {
    return t("Press keys…");
  },
  get none() {
    return t("None");
  },
  get reset() {
    return t("Reset to defaults");
  },
  get inUse() {
    return t("In use by another app");
  },
  get duplicate() {
    return t("Used twice");
  },
  get invalid() {
    return t("Not a valid shortcut");
  },
  get unavailable() {
    return t("Not available");
  },
  types: (ch: string) => t("Types “{char}”", { char: ch }),
  typesNote: (keys: string, ch: string) =>
    t(
      "{keys} types “{char}” on your keyboard, so it can't be a shortcut. Pick another key.",
      { keys, char: ch },
    ),
  get needsModifier() {
    return t("Hold Ctrl, Alt or the Windows key with it.");
  },
  get unsupportedKey() {
    return t("That key can't be used in a shortcut.");
  },
  get wayland() {
    return t(
      "Your Wayland desktop doesn't let apps listen for keys outside their own windows. Add the shortcuts in your system's keyboard settings instead, with these commands:",
    );
  },
  get noDisplay() {
    return t("No display server was found, so global shortcuts are off.");
  },
  get portalPending() {
    return t(
      "Asking your desktop to register the shortcuts. It may show its own window to confirm them.",
    );
  },
  get portalActive() {
    return t(
      "These shortcuts are registered with your desktop. It may ask you to confirm them or to pick other keys; when it says which keys it uses, they show next to each shortcut.",
    );
  },
  get portalFallback() {
    return t(
      "If one doesn't work, you can also add it in your system's keyboard settings with these commands:",
    );
  },
  desktopKeys: (keys: string) => t("Desktop: {keys}", { keys }),
  get refused() {
    return t("Not set by your desktop");
  },
};

function shortcutsSection(initial: ShortcutsReport | null): HTMLElement {
  let report = initial;
  const list = h("div", { class: "shortcut-list" });
  const feedback = h("div", {});
  const blockedNote = h("div", {});

  let stopRecording: (() => void) | null = null;

  function store(id: string, binding: Binding) {
    settings.shortcuts = { ...settings.shortcuts, [id]: binding };
    void save();
  }

  function tagFor(id: string, dups: Set<string>): HTMLElement | null {
    if (dups.has(id))
      return h("span", { class: "tag err", text: SHORTCUTS_UI.duplicate });
    const st = report?.actions.find((a) => a.id === id);
    switch (st?.status) {
      case "inUse":
        return h("span", { class: "tag warn", text: SHORTCUTS_UI.inUse });
      case "duplicate":
        return h("span", { class: "tag err", text: SHORTCUTS_UI.duplicate });
      case "invalid":
        return h("span", { class: "tag err", text: SHORTCUTS_UI.invalid });
      case "typesCharacter":
        return h("span", {
          class: "tag warn",
          text: SHORTCUTS_UI.types(st.typed ?? "?"),
        });
      case "unsupported":
        return h("span", { class: "tag", text: SHORTCUTS_UI.unavailable });
      case "refused":
        return h("span", { class: "tag warn", text: SHORTCUTS_UI.refused });
      // Wayland: the desktop may run it on other keys than the ones asked for.
      case "active":
        return st.trigger
          ? h("span", {
              class: "tag",
              text: SHORTCUTS_UI.desktopKeys(st.trigger),
            })
          : null;
      default:
        return null;
    }
  }

  function record(id: string, binding: Binding, button: HTMLButtonElement) {
    stopRecording?.();
    clear(feedback);
    button.classList.add("recording");
    button.textContent = SHORTCUTS_UI.recording;
    void Bridge.shortcutsSuspend(true);

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const result = recordPress(e);
      switch (result.kind) {
        case "pending":
          return;
        case "keys":
          finish();
          store(id, { keys: result.keys, enabled: true });
          return;
        case "clear":
          finish();
          store(id, { keys: "", enabled: binding.enabled });
          return;
        case "typesCharacter":
          finish();
          feedback.append(
            h("div", {
              class: "notice warn",
              text: SHORTCUTS_UI.typesNote(
                displayKeys(result.keys),
                result.typed,
              ),
            }),
          );
          return;
        case "needsModifier":
          feedback.replaceChildren(
            h("div", {
              class: "notice warn",
              text: SHORTCUTS_UI.needsModifier,
            }),
          );
          return;
        case "unsupported":
          feedback.replaceChildren(
            h("div", {
              class: "notice warn",
              text: SHORTCUTS_UI.unsupportedKey,
            }),
          );
          return;
        case "cancel":
          finish();
          return;
      }
    };
    const onBlur = () => finish();

    function finish() {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      stopRecording = null;
      // Takes the global shortcuts back, from what is saved by now.
      void Bridge.shortcutsSuspend(false);
      draw();
    }
    stopRecording = finish;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
  }

  function draw() {
    clear(list);
    const dups = duplicates(activeKeys(settings.shortcuts));
    for (const d of SHORTCUTS) {
      if (!d.ported) continue;
      const binding = effective(d, settings.shortcuts);
      const keycap = h("button", {
        class: "keycap",
        text: binding.keys ? displayKeys(binding.keys) : SHORTCUTS_UI.none,
      }) as HTMLButtonElement;
      keycap.disabled = !binding.enabled;
      keycap.addEventListener("click", () => record(d.id, binding, keycap));
      const sw = toggle(binding.enabled, (on) =>
        store(d.id, { keys: binding.keys, enabled: on }),
      );
      const tag = binding.enabled ? tagFor(d.id, dups) : null;
      list.append(
        h(
          "div",
          { class: binding.enabled ? "row shortcut" : "row shortcut off" },
          sw,
          h("span", { class: "shortcut-name", text: t(SHORTCUT_TEXT[d.id]) }),
          ...(tag ? [tag] : []),
          keycap,
        ),
      );
    }

    clear(blockedNote);
    const commands = (command: string) => {
      const list = h("div", { class: "diff" });
      for (const d of SHORTCUTS) {
        if (d.ported)
          list.append(h("div", { class: "ctx", text: `${command} ${d.id}` }));
      }
      return list;
    };
    if (report?.portal) {
      // Wayland, through the desktop's GlobalShortcuts portal; the commands
      // stay as a way around a shortcut the desktop didn't take.
      const active = report.portal === "active";
      blockedNote.append(
        h("div", {
          class: active ? "notice ok" : "notice",
          text: active ? SHORTCUTS_UI.portalActive : SHORTCUTS_UI.portalPending,
        }),
        h("div", { class: "hint", text: SHORTCUTS_UI.portalFallback }),
        commands(report.command),
      );
    } else if (report?.blocked === "wayland") {
      blockedNote.append(
        h("div", { class: "notice warn", text: SHORTCUTS_UI.wayland }),
        commands(report.command),
      );
    } else if (report?.blocked) {
      blockedNote.append(
        h("div", { class: "notice warn", text: SHORTCUTS_UI.noDisplay }),
      );
    }
  }

  const islandList = h("div", { class: "shortcut-list" });
  for (const row of ISLAND_SHORTCUTS) {
    islandList.append(
      h(
        "div",
        { class: "row shortcut" },
        h("span", { class: "shortcut-name", text: t(row.description) }),
        h("span", { class: "keycap static", text: row.keys }),
      ),
    );
  }

  const reset = h("button", {
    text: SHORTCUTS_UI.reset,
    onclick: () => {
      stopRecording?.();
      settings.shortcuts = {};
      clear(feedback);
      void save();
      draw();
    },
  });

  // The events are listened to once (see main); only the section on screen redraws.
  shortcutsListener = {
    report(fresh) {
      report = fresh;
      if (!stopRecording) draw();
    },
    settingsChanged() {
      if (!stopRecording) draw();
    },
  };

  draw();
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: SHORTCUTS_UI.title })),
    h("div", { class: "hint", text: SHORTCUTS_UI.hint }),
    h("div", { class: "subhead", text: SHORTCUTS_UI.global }),
    list,
    blockedNote,
    feedback,
    h("div", { class: "row" }, reset),
    h("div", { class: "subhead", text: SHORTCUTS_UI.island }),
    islandList,
  );
}

/** Settings → General → Weekly recap. The prefs live with the history in Rust. */
/** `jogo.exe` → "Jogo". */
function appLabel(exe: string): string {
  const stem = exe.replace(/\.exe$/i, "");
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : exe;
}

/**
 * Configurações → Geral → Perfis por app (src-tauri/src/app_profiles.rs): o que a ilha faz enquanto um programa
 * está na frente. A pessoa escolhe o app numa lista de programas abertos e recentes, sem digitar nada.
 */
function appProfilesRows(): HTMLElement[] {
  const MODES: [string, string][] = [
    ["alerts", "Só avisos importantes"],
    ["hide", "Esconder a ilha"],
  ];
  const list = h("div", {
    style: "display:flex;flex-direction:column;gap:6px",
  });
  const picker = h("div", { style: "display:flex;flex-wrap:wrap;gap:6px" });
  const feedback = h("span", { class: "hint" });

  const draw = () => {
    clear(list);
    const entries = Object.entries(settings.appProfiles ?? {});
    if (entries.length === 0) {
      list.append(
        h("div", { class: "hint", text: "Nenhum app com perfil ainda." }),
      );
    }
    for (const [exe, mode] of entries) {
      const select = h("select", {}) as HTMLSelectElement;
      for (const [value, label] of MODES)
        select.append(h("option", { value, text: label }));
      select.value = mode === "hide" ? "hide" : "alerts";
      select.addEventListener("change", () => {
        settings.appProfiles = { ...settings.appProfiles, [exe]: select.value };
        void save();
      });
      const remove = h("button", {
        text: "Tirar",
        onclick: () => {
          const next = { ...settings.appProfiles };
          delete next[exe];
          settings.appProfiles = next;
          void save();
          draw();
        },
      });
      list.append(
        h(
          "div",
          { class: "row" },
          h("label", { style: "min-width:150px", text: appLabel(exe) }),
          select,
          remove,
        ),
      );
    }
  };

  const add = h("button", {
    text: "Escolher um app",
    onclick: async () => {
      clear(picker);
      feedback.textContent = "";
      const apps = ((await Bridge.appProfilesCandidates()) ?? []).filter(
        (a) => !(a.exe in (settings.appProfiles ?? {})),
      );
      if (apps.length === 0) {
        feedback.textContent =
          "Nenhum outro app aberto. Abra o programa e clique de novo.";
        return;
      }
      for (const app of apps) {
        picker.append(
          h("button", {
            text: app.name,
            title: app.exe,
            onclick: () => {
              settings.appProfiles = {
                ...settings.appProfiles,
                [app.exe]: "alerts",
              };
              void save();
              clear(picker);
              draw();
            },
          }),
        );
      }
    },
  });

  draw();
  return [
    h(
      "div",
      { class: "row" },
      h("label", { text: "Perfis por app" }),
      add,
      feedback,
    ),
    picker,
    list,
    h("div", {
      class: "hint",
      text: "Para cada app, a ilha esconde ou só mostra avisos importantes (pedidos de permissão) enquanto ele está na frente. Um pedido de permissão sempre aparece.",
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: "Segurar Ctrl+Alt para clicar através da ilha" }),
      toggle(settings.clickThroughHold ?? false, (v) => {
        settings.clickThroughHold = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: "Com Ctrl e Alt (os da esquerda) apertados, o clique passa pela ilha para o que está atrás dela. Soltou, volta ao normal.",
    }),
  ];
}

/** Falas do Lumen (spec 2026-12-12-lumen-proativo): o bom dia na ilha e se as falas dizem nomes. */
function falasRows(): HTMLElement[] {
  const hora = h("select", {}) as HTMLSelectElement;
  for (let hh = 5; hh <= 11; hh++) {
    hora.append(
      h("option", {
        value: String(hh),
        text: `${String(hh).padStart(2, "0")}:00`,
      }),
    );
  }
  hora.value = String(horaDoBomDia(settings.falaBomDiaHora));
  hora.disabled = !(settings.falaBomDia ?? true);
  hora.addEventListener("change", () => {
    settings.falaBomDiaHora = horaDoBomDia(Number(hora.value));
    void save();
  });
  return [
    h(
      "div",
      { class: "row" },
      h("label", { text: "Bom dia na ilha" }),
      toggle(settings.falaBomDia ?? true, (v) => {
        settings.falaBomDia = v;
        hora.disabled = !v;
        void save();
      }),
      h("span", { class: "hint", text: "a partir de" }),
      hora,
    ),
    h("div", {
      class: "hint",
      text: "Uma vez por dia, na primeira vez que você volta ao computador depois do horário (até o meio-dia), o Lumen abre a ilha com o próximo compromisso, as tarefas de hoje e quem espera resposta. Não usa IA.",
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: "Mostrar nomes nas falas" }),
      toggle(settings.falaNomes ?? false, (v) => {
        settings.falaNomes = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: "Desligado, a fala diz só quantas conversas esperam (bom para quando a tela está compartilhada).",
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: "Ler as falas em voz alta" }),
      toggle(settings.falaVoz ?? false, (v) => {
        settings.falaVoz = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: "Com a voz escolhida em Voz e ditado → OK Lumen. Só das 7h às 22h, e nunca com o microfone em uso ou o Anotador gravando.",
    }),
    h(
      "div",
      { class: "row" },
      h("label", { text: "Cutucadas" }),
      toggle(settings.falaCutucadas ?? true, (v) => {
        settings.falaCutucadas = v;
        void save();
      }),
    ),
    h("div", {
      class: "hint",
      text: "Compromisso em 10 minutos e conversa esperando resposta abrem a ilha com um botão para agir, até 3 vezes por dia. Depois disso, ou desligado, volta o aviso curto de sempre.",
    }),
    caladasRow(),
    ...fecharDiaRows(),
    ...instrucoesRows(),
  ];
}

/**
 * Checagens com instrução (L-LB3): "todo dia útil às 8h, me avise só se houver algo do banco". Cada uma com o
 * texto, a hora, só dias úteis, ligada e Apagar. Salvar aqui é a aprovação do dono: o modelo nunca cria nem muda.
 */
function instrucoesRows(): HTMLElement[] {
  const list = h("div", { class: "fala-instrucoes" });
  const add = h("button", { text: "Adicionar checagem" }) as HTMLButtonElement;
  const lista = () => [...(settings.falaInstrucoes ?? [])];
  const guardar = (next: typeof settings.falaInstrucoes) => {
    settings.falaInstrucoes = next;
    void save();
  };
  const draw = () => {
    clear(list);
    const atuais = lista();
    add.disabled = atuais.length >= MAX_INSTRUCOES;
    for (const item of atuais) {
      const texto = h("input", {
        type: "text",
        maxlength: String(MAX_TEXTO_INSTRUCAO),
        placeholder: "Ex.: me avise só se houver algo de cliente ou do banco",
        style: "flex:1 1 auto;min-width:0",
      }) as HTMLInputElement;
      texto.value = item.texto;
      texto.addEventListener("change", () =>
        guardar(
          lista().map((i) =>
            i.id === item.id
              ? {
                  ...i,
                  texto: texto.value.trim().slice(0, MAX_TEXTO_INSTRUCAO),
                }
              : i,
          ),
        ),
      );
      const hora = h("input", { type: "time" }) as HTMLInputElement;
      hora.value = `${String(item.hora).padStart(2, "0")}:${String(item.minuto).padStart(2, "0")}`;
      hora.addEventListener("change", () => {
        const [hh, mm] = hora.value.split(":").map(Number);
        if (!Number.isInteger(hh) || !Number.isInteger(mm)) return;
        guardar(
          lista().map((i) =>
            i.id === item.id ? { ...i, hora: hh, minuto: mm } : i,
          ),
        );
      });
      const uteis = h("input", {
        type: "checkbox",
        title: "Só de segunda a sexta",
      }) as HTMLInputElement;
      uteis.checked = item.diasUteis;
      uteis.addEventListener("change", () =>
        guardar(
          lista().map((i) =>
            i.id === item.id ? { ...i, diasUteis: uteis.checked } : i,
          ),
        ),
      );
      list.append(
        h(
          "div",
          { class: "row" },
          texto,
          hora,
          h("label", { class: "hint" }, uteis, " dias úteis"),
          toggle(item.ligada, (v) =>
            guardar(
              lista().map((i) => (i.id === item.id ? { ...i, ligada: v } : i)),
            ),
          ),
          h("button", {
            text: "Apagar",
            onclick: () => {
              guardar(lista().filter((i) => i.id !== item.id));
              draw();
            },
          }),
        ),
      );
    }
  };
  add.addEventListener("click", () => {
    if (lista().length >= MAX_INSTRUCOES) return;
    const id = `i${Date.now().toString(36)}`;
    guardar([
      ...lista(),
      { id, texto: "", hora: 8, minuto: 0, diasUteis: true, ligada: true },
    ]);
    draw();
  });
  draw();
  return [
    h("div", { class: "row" }, h("label", { text: "Checagens com IA" }), add),
    list,
    h("div", {
      class: "hint",
      text: "No horário (até 1 hora depois), o Lumen manda a sua instrução e o retrato do dia (agenda, tarefas, quem espera e e-mails não lidos) ao Claude ou ao ChatGPT, e só abre a ilha se houver algo. No máximo 6 chamadas por dia, e nenhuma com as duas assinaturas abaixo de 10 %.",
    }),
  ];
}

/** Fechar o dia (fala 3): ligar e a hora, de 15:00 a 21:00. */
function fecharDiaRows(): HTMLElement[] {
  const hora = h("select", {}) as HTMLSelectElement;
  for (let hh = 15; hh <= 21; hh++)
    hora.append(h("option", { value: String(hh), text: `${hh}:00` }));
  hora.value = String(horaDoFecharDia(settings.falaFecharDiaHora));
  hora.disabled = !(settings.falaFecharDia ?? true);
  hora.addEventListener("change", () => {
    settings.falaFecharDiaHora = horaDoFecharDia(Number(hora.value));
    void save();
  });
  return [
    h(
      "div",
      { class: "row" },
      h("label", { text: "Fechar o dia" }),
      toggle(settings.falaFecharDia ?? true, (v) => {
        settings.falaFecharDia = v;
        hora.disabled = !v;
        void save();
      }),
      h("span", { class: "hint", text: "a partir de" }),
      hora,
    ),
    h("div", {
      class: "hint",
      text: "Em dia útil, se ficou tarefa de hoje ou atrasada, o Lumen pergunta se você quer adiar tudo para amanhã (com Desfazer). Tarefas que se repetem ficam como estão.",
    }),
  ];
}

/** Os tipos de cutucada calados com "Menos disso", cada um com "Reativar". Nada calado: a linha some. */
function caladasRow(): HTMLElement {
  const box = h("div", { class: "row" });
  const NOMES: Record<string, string> = {
    compromisso: "Compromisso daqui a pouco",
    conversa: "Conversa esperando",
  };
  const draw = () => {
    clear(box);
    const now = Date.now();
    const vivas = Object.entries(settings.falaCaladas ?? {}).filter(
      ([, ate]) => typeof ate === "number" && ate > now,
    );
    box.style.display = vivas.length > 0 ? "" : "none";
    if (vivas.length === 0) return;
    box.append(h("label", { text: "Calados por 7 dias" }));
    for (const [kind, ate] of vivas) {
      const dia = new Date(ate).toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
      });
      box.append(
        h("span", {
          class: "hint",
          text: `${NOMES[kind] ?? kind} (até ${dia})`,
        }),
        h("button", {
          text: "Reativar",
          onclick: () => {
            const next = { ...(settings.falaCaladas ?? {}) };
            delete next[kind];
            settings.falaCaladas = next;
            void save();
            draw();
          },
        }),
      );
    }
  };
  draw();
  return box;
}

function recapRows(): HTMLElement[] {
  const T = {
    label: t("Weekly recap"),
    keep: t("Keep a history of my coding sessions"),
    clear: t("Clear history"),
    cleared: t("History cleared."),
    about: t(
      "Counts and project names only — never commands, files or prompts. Kept on this computer for 12 weeks.",
    ),
  };
  const feedback = h("span", { class: "hint" });
  const sw = toggle(true, (v) => {
    void Bridge.recapSetEnabled(v);
  });
  void Bridge.recapPrefs().then((prefs) => {
    if (prefs) sw.classList.toggle("on", prefs.enabled);
  });
  const clearBtn = h("button", {
    class: "danger",
    text: T.clear,
    onclick: async () => {
      clearBtn.disabled = true;
      await Bridge.recapClear();
      feedback.textContent = T.cleared;
      window.setTimeout(() => {
        clearBtn.disabled = false;
        feedback.textContent = "";
      }, 2400);
    },
  }) as HTMLButtonElement;
  return [
    h(
      "div",
      { class: "row" },
      h("label", { text: T.label }),
      sw,
      h("span", { class: "hint", text: T.keep }),
    ),
    h("div", { class: "row" }, h("label", {}), clearBtn, feedback),
    h(
      "div",
      { class: "row" },
      h("label", {}),
      h("span", {
        class: "hint",
        style: "flex:1 1 0;min-width:0",
        text: T.about,
      }),
    ),
  ];
}

/** Settings → General → Assistant tool log (local, redacted). */
export function mochiAuditRows(): HTMLElement[] {
  const T = {
    label: t("Tool log"),
    clear: t("Clear tool log"),
    cleared: t("Tool log cleared."),
    about: t(
      "Stored only on this computer and redacted — never raw arguments, secrets or personal paths.",
    ),
  };
  const countHint = h("span", { class: "hint" });
  const feedback = h("span", { class: "hint" });
  let clearTimer: number | null = null;
  let clearedActive = false;

  const setCount = (entries: MochiAuditEntry[] | null | undefined) => {
    const count = Array.isArray(entries) ? entries.length : 0;
    countHint.textContent = tn(
      "{count} local entry",
      "{count} local entries",
      count,
    );
  };
  setCount([]);
  void MochiBridge.auditList()
    .then((entries) => {
      setCount(clearedActive ? [] : entries);
    })
    .catch(() => {});

  const clearBtn = h("button", {
    class: "danger",
    text: T.clear,
    onclick: async () => {
      clearBtn.disabled = true;
      if (clearTimer !== null) {
        window.clearTimeout(clearTimer);
        clearTimer = null;
      }
      try {
        await MochiBridge.auditClear();
        clearedActive = true;
        setCount([]);
        feedback.className = "hint";
        feedback.textContent = T.cleared;
        clearTimer = window.setTimeout(() => {
          clearTimer = null;
          clearedActive = false;
          clearBtn.disabled = false;
          feedback.textContent = "";
        }, 2400);
      } catch (err) {
        clearBtn.disabled = false;
        feedback.className = "notice err";
        feedback.textContent = t("Could not clear tool log: {error}", {
          error: String(err).replace(/^Error:\s*/, ""),
        });
      }
    },
  }) as HTMLButtonElement;

  return [
    h("div", { class: "row" }, h("label", { text: T.label }), countHint),
    h("div", { class: "row" }, h("label", {}), clearBtn, feedback),
    h(
      "div",
      { class: "row" },
      h("label", {}),
      h("span", {
        class: "hint",
        style: "flex:1 1 0;min-width:0",
        text: T.about,
      }),
    ),
  ];
}

/** Settings → General → Assistant permanent tool permissions & fail-closed recovery. */
export function mochiPermissionsRows(): HTMLElement[] {
  const T = {
    label: t("Tool permissions"),
    none: t("No permanent tool permissions."),
    invalidReason: t("Invalid or missing permissions file."),
    reset: t("Restore default permissions"),
    revoke: t("Revoke"),
  };
  const box = h("div", { class: "mochi-permissions" });
  const errorBox = h("div", { class: "notice err", style: "display:none" });

  const showError = (err: unknown) => {
    errorBox.textContent = t("Could not update tool permissions: {error}", {
      error: String(err).replace(/^Error:\s*/, ""),
    });
    errorBox.style.display = "block";
  };

  const render = (
    status: Awaited<ReturnType<typeof MochiBridge.permissionsStatus>>,
  ) => {
    clear(box);
    errorBox.style.display = "none";

    if (!status || (status.healthy && status.alwaysAllow.length === 0)) {
      box.append(
        h(
          "div",
          { class: "row" },
          h("label", { text: T.label }),
          h("span", { class: "hint", text: T.none }),
        ),
      );
      return;
    }

    if (!status.healthy) {
      const reason = status.failClosedReason || T.invalidReason;
      const resetBtn = h("button", {
        class: "danger",
        text: T.reset,
        onclick: async () => {
          resetBtn.disabled = true;
          try {
            await MochiBridge.permissionsResetDefault();
            await refresh();
          } catch (err) {
            resetBtn.disabled = false;
            showError(err);
          }
        },
      }) as HTMLButtonElement;

      box.append(
        h(
          "div",
          { class: "row" },
          h("label", { text: T.label }),
          h("div", {
            class: "notice err",
            style: "flex:1 1 0;min-width:0",
            text: t("Permissions locked (fail-closed): {reason}", { reason }),
          }),
        ),
        h("div", { class: "row" }, h("label", {}), resetBtn),
        errorBox,
      );
      return;
    }

    status.alwaysAllow.forEach((toolId, index) => {
      const revokeBtn = h("button", {
        text: T.revoke,
        onclick: async () => {
          revokeBtn.disabled = true;
          try {
            await MochiBridge.permissionsRevoke(toolId);
            await refresh();
          } catch (err) {
            revokeBtn.disabled = false;
            showError(err);
          }
        },
      }) as HTMLButtonElement;

      box.append(
        h(
          "div",
          { class: "row" },
          h("label", { text: index === 0 ? T.label : "" }),
          h("code", { text: toolId }),
          revokeBtn,
        ),
      );
    });
    box.append(errorBox);
  };

  const refresh = async () => {
    const status = await MochiBridge.permissionsStatus().catch(() => null);
    render(status);
  };

  render(null);
  void refresh();

  return [box];
}

// ── Language ──────────────────────────────────────────────────────────────────

/** The shortcuts section on screen, told about the events listened to once in main. */
let shortcutsListener: {
  report(fresh: ShortcutsReport): void;
  settingsChanged(): void;
} | null = null;

/**
 * Shows the language Settings asks for. A change redraws the window in place,
 * where it was scrolled to: nothing reloads, nothing is written.
 */
function applyLanguage() {
  setLanguage(resolveLanguage(settings.language, systemLanguages()));
}

function applyDirection() {
  document.documentElement.dir = isRtl() ? "rtl" : "ltr";
  document.title = PRODUCT_NAME;
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function main() {
  if (!windowRoot) return;
  const boot = await Bridge.boot();
  if (boot) {
    settings = { ...settings, ...boot.settings };
    version = boot.version;
  }
  setLanguage(resolveLanguage(settings.language, systemLanguages()));
  applyDirection();
  hub = await startHub(windowRoot, {
    version,
    flowPages: FLOW_PAGE_RENDERERS,
    renderNotch: async (page, container) => {
      notchPage = page;
      root = container;
      await render();
    },
  });
  onLanguageChange(() => {
    applyDirection();
    hub?.redraw();
  });

  void onEvent<ShortcutsReport>("shortcuts-status", (fresh) =>
    shortcutsListener?.report(fresh),
  );
  void onEvent<UpdateStatus>("update-status", (fresh) =>
    updatesListener?.(fresh),
  );
  void onEvent<Settings>("settings-changed", (s) => {
    const before = `${settings.chatProvider}|${settings.ollamaUrl}|${settings.lmstudioUrl}|${settings.customUrl}`;
    settings = { ...settings, ...s };
    shortcutsListener?.settingsChanged();
    generalSync?.();
    for (const redraw of declaredViews) redraw();
    const after = `${settings.chatProvider}|${settings.ollamaUrl}|${settings.lmstudioUrl}|${settings.customUrl}`;
    if (before !== after) localRedraw?.();
    applyLanguage();
  });
}

/** The Notch page being shown. */
let notchPage: PageId = "general";

/**
 * Orca answers through its command line, which takes seconds: the page is drawn
 * with `placeholder` in place, and the answer takes its place when it arrives.
 */
function whenOrcaAnswers(
  asked: Promise<OrcaState | null>,
  placeholder: HTMLElement,
  sections: (state: OrcaState | null) => HTMLElement[],
): HTMLElement {
  void asked.then((state) => placeholder.replaceWith(...sections(state)));
  return placeholder;
}

/** Reads what the sections of the Notch page show and draws them. */
async function render() {
  const container = root;
  const status = (await Bridge.hooksStatus()) ?? {
    installed: false,
    planRelayInstalled: false,
    settingsPath: "",
    hookPath: "",
    hookReady: false,
  };
  const [agents, mcpAgents] = await Promise.all([
    Bridge.agentHooksList(),
    MochiBridge.mcpStatus().catch(() => []),
  ]);

  const hasKey = (await Bridge.secretPresent("anthropic-api-key")) ?? false;
  const claudeRelay = !hasKey && ((await Bridge.claudeReady()) ?? false);
  const shortcutReport = await Bridge.shortcutsStatus();

  const keys = [
    "stripe-api-key",
    "github-token",
    "github-pr-token",
    "gitlab-url",
    "gitlab-token",
    "gitea-url",
    "gitea-token",
    "vercel-token",
    "n8n-url",
    "n8n-api-key",
    "resend-api-key",
    "notion-api-key",
    "calcom-api-key",
    ...PONTE_ORBIT_FIELDS.map((f) => f.key),
  ];
  const present: Record<string, boolean> = {};
  for (const k of keys) present[k] = (await Bridge.secretPresent(k)) ?? false;

  // A main pill this build can run, and no pill declared twice.
  settings = { ...settings, ...sanitizeDeclared(settings) };
  const connected: Record<string, boolean> = {
    ...((await Bridge.agentHooksStatus()) ?? {}),
  };
  for (const def of availablePills()) {
    if (def.connect.kind === "key") {
      connected[def.id] =
        present[def.connect.key] ??
        (await Bridge.keyReady(def.connect.key)) ??
        false;
    }
  }
  /** A chat provider's key was saved or removed: its pill's row says so at once. */
  const keyChanged = (key: string, on: boolean) => {
    for (const def of availablePills()) {
      if (def.connect.kind === "key" && def.connect.key === key)
        connected[def.id] = on;
    }
    for (const redraw of declaredViews) redraw();
  };
  const chatKeys: Record<string, boolean> = {};
  for (const def of CLOUD) {
    const key = providerDef(def.id).key;
    if (!key) continue;
    chatKeys[key] = (await Bridge.secretPresent(key)) ?? false;
  }
  const customKey = (await Bridge.secretPresent(CUSTOM_SERVER_KEY)) ?? false;
  let chatGptStatus: ChatGptAccountStatus | null = null;
  let chatGptError: string | null = null;
  if (LUMEN_WINDOWS && notchPage === "chat") {
    try {
      chatGptStatus = await Bridge.chatGptStatus();
    } catch (err) {
      chatGptError = String(err).replace(/^Error:\s*/, "");
    }
  }
  let googleStatus: GoogleStatus | null = null;
  let googleError: string | null = null;
  if (LUMEN_WINDOWS && notchPage === "integrations") {
    try {
      googleStatus = await GoogleBridge.status();
    } catch (err) {
      googleError = String(err).replace(/^Error:\s*/, "");
    }
  }

  // Another page was asked for while this one was reading: that one draws.
  if (root !== container) return;

  // Only the two pages that show Orca ask for it.
  const orca =
    notchPage === "pills" || notchPage === "agents"
      ? Bridge.orcaState()
      : Promise.resolve(null);

  declaredViews.length = 0;
  localRedraw = null;
  shortcutsListener = null;
  generalSync = null;
  clear(root);
  const sections: Partial<Record<PageId, () => HTMLElement[]>> = {
    general: () => [generalSection()],
    pills: () => [
      activePillsSection(connected),
      whenOrcaAnswers(orca, h("div"), orcaTabsSections),
    ],
    agents: () => [
      claudeSection(status),
      agentsSection(agents),
      whenOrcaAnswers(
        orca,
        h(
          "section",
          {},
          h("h2", {}, h("span", { text: "Orca" })),
          h("div", { class: "hint", text: "Verificando…" }),
        ),
        (state) => [orcaAgentSection(state)],
      ),
      mcpSection(mcpAgents, status.hookReady),
      planSection(status),
    ],
    chat: () => [
      subscriptionsSection(),
      apiSection(hasKey, claudeRelay),
      ...(LUMEN_WINDOWS
        ? [
            chatGptAccountSection(chatGptStatus, chatGptError, {
              settings,
              save,
              onUpdated: () => localRedraw?.(),
              registerView: (draw) => declaredViews.push(draw),
            }),
            chatLocationSection(),
          ]
        : []),
      chatProvidersSection(chatKeys, keyChanged),
      localSection(customKey),
    ],
    integrations: () => [
      ...(LUMEN_WINDOWS ? [googleSection(googleStatus, googleError)] : []),
      ...(LUMEN_WINDOWS ? [githubContaSection()] : []),
      integrationsSection(present),
      ponteOrbitSection(present),
      ...whatsappSections(),
      ...avisosWindowsSections(),
    ],
    phone: () => [phoneSection(settings.phoneLink ?? false, toggle, settings)],
    shortcuts: () => [shortcutsSection(shortcutReport)],
  };
  root.append(...(sections[notchPage]?.() ?? []));
  if (notchPage === "general") {
    root.append(
      h("div", {
        class: "hint",
        text: t(
          "No telemetry. Network requests only go to the services you configure yourself.",
        ),
      }),
    );
  }
}

if (windowRoot) void main();
