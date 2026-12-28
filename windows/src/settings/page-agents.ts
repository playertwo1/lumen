// Notch Settings -> Agents page (lazy-loaded).

import {
  Bridge,
  type HookPreview,
  type HookStatus,
  MochiBridge,
  onEvent,
} from "../core/bridge";
import { statusBanner } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { contasAgentesSecao } from "../hub/pages/contas-agentes";
import { anchor } from "../hub/ui";
import { t } from "../i18n/runtime";
import { clear, h } from "../views/dom";
import { save, settingsState, toggle, whenOrcaAnswers } from "./context";
import {
  labeledRow,
  redrawSection,
  reviewDiffChange,
  statusDot,
} from "./parts";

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

/** Shared options for a `~/.claude/settings.json` diff review. */
function claudeDiffOptions(change: Change, install: boolean) {
  return {
    preview: () => change.preview(install),
    apply: (fingerprint: string) => change.apply(install, fingerprint),
    hint: install ? change.installText : change.removeText,
    backupText: (backup: string) =>
      backup
        ? t("Backup → {path}", { path: backup })
        : t("No settings.json yet — nothing to back up."),
    confirmLabel: install ? change.installButton : change.removeButton,
    confirmClass: (install ? "primary" : "danger") as "primary" | "danger",
    doneText: (backup: string) => change.done(backup),
    formatApplyError: (err: unknown) =>
      userErrorText(
        err,
        "Não foi possível gravar a configuração do Claude Code.",
        {
          context: "settings.agents.claudeWrite",
        },
      ),
  };
}

// ── Claude Code section ───────────────────────────────────────────────────────

export function claudeSection(status: HookStatus): HTMLElement {
  const body = h("div", { class: "stack-12" });
  const section = anchor(
    "agents.claude",
    h(
      "section",
      {},
      h(
        "h2",
        {},
        statusDot(status.installed),
        h("span", { text: "Claude Code" }),
      ),
      body,
    ),
  );

  let checking = false;

  const redraw = () => {
    redrawSection(body, draw);
  };
  const rebuild = async () => {
    if (checking) return;
    checking = true;
    redraw();
    try {
      const fresh = await Bridge.hooksStatus();
      if (fresh) Object.assign(status, fresh);
    } finally {
      checking = false;
      redraw();
      const head = section.querySelector("h2");
      if (head) {
        clear(head);
        head.append(
          statusDot(status.installed),
          h("span", { text: "Claude Code" }),
        );
      }
    }
  };

  function draw() {
    body.append(
      h("div", {
        class: "hint",
        text: status.installed
          ? "O Lumen está conectado às suas sessões do Claude Code. Chamadas de ferramenta, perguntas e pedidos de permissão aparecem na ilha, e você pode responder por lá."
          : t(
              "Install the hooks to see your Claude Code sessions in the island and approve permissions without leaving what you are doing.",
            ),
      }),
      h(
        "details",
        {},
        h("summary", { class: "hint", text: "Onde ficam os arquivos" }),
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
      ),
    );

    if (!status.hookReady) {
      body.append(
        statusBanner({
          class: "notice warn",
          text: "O relay de hooks ainda não está pronto. Reinicie o Lumen e clique em Verificar novamente.",
        }),
      );
    }
    if (status.relayError) {
      body.append(
        statusBanner({
          class: "notice warn",
          text: `O relay de hooks não conseguiu iniciar (${status.relayError}). Os hooks não chegam ao Lumen.`,
        }),
      );
    }

    const actions = h("div", { class: "row" });
    const install = h("button", {
      class: status.installed ? "" : "primary",
      "data-focus-key": "claude-hooks-install",
      text: status.installed ? t("Reinstall hooks…") : t("Install hooks…"),
      onclick: () =>
        void reviewDiffChange({
          container: body,
          ...claudeDiffOptions(HOOKS_CHANGE, true),
          onCancel: redraw,
          onApplied: () => void rebuild(),
        }),
    });
    // Writing hook commands that point at a relay which isn't there would give
    // every Claude Code session a broken hook and nothing to show for it.
    if (!status.hookReady) {
      install.disabled = true;
      install.title = t("The relay isn't installed yet.");
    }
    actions.append(install);
    if (!status.hookReady || status.relayError) {
      const recheck = h("button", {
        "data-focus-key": "claude-hooks-recheck",
        text: "Verificar novamente",
        onclick: () => void rebuild(),
      });
      recheck.disabled = checking;
      actions.append(recheck);
    }
    if (status.installed) {
      actions.append(
        h("button", {
          class: "danger",
          "data-focus-key": "claude-hooks-uninstall",
          text: t("Uninstall hooks…"),
          onclick: () =>
            void reviewDiffChange({
              container: body,
              ...claudeDiffOptions(HOOKS_CHANGE, false),
              onCancel: redraw,
              onApplied: () => void rebuild(),
            }),
        }),
      );
    }
    body.append(actions);
  }

  draw();
  let disposed = false;
  let unlisten: (() => void) | null = null;
  const safeUnlisten = (off: (() => void) | null) => {
    if (!off) return;
    try {
      void Promise.resolve(off()).catch(() => {});
    } catch {
      // Ignore unlisten failures if the event plugin was already torn down.
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const off = unlisten;
    unlisten = null;
    safeUnlisten(off);
  };
  settingsState.pageCleanups.push(dispose);
  void onEvent<string | null>("pipe-error", (err) => {
    if (disposed) return;
    if (section.isConnected === false) {
      dispose();
      return;
    }
    status.relayError = err ?? null;
    redraw();
  }).then((off) => {
    if (disposed) {
      safeUnlisten(off);
    } else {
      unlisten = off;
    }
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

export function planSection(status: HookStatus): HTMLElement {
  const body = h("div", { class: "stack-12" });
  const section = anchor(
    "agents.plan",
    h("section", {}, h("h2", {}, h("span", { text: t("Plan usage") })), body),
  );

  const redraw = () => {
    redrawSection(body, draw);
  };
  const rebuild = async () => {
    const fresh = await Bridge.hooksStatus();
    if (fresh) Object.assign(status, fresh);
    settingsState.settings.planRelayInstalled = status.planRelayInstalled;
    // Cancelled or failed: a switch that was waiting for the install falls back.
    if (!status.planRelayInstalled) {
      settingsState.settings.showPlanInNotch = false;
      settingsState.settings.showPlanInCompactIsland = false;
    }
    redraw();
  };

  function draw() {
    const relayMissing = !status.planRelayInstalled && !status.hookReady;
    // The switch shows "on" while the install it asked for is being reviewed.
    const sw = toggle(settingsState.settings.showPlanInNotch, (on) => {
      if (!on) {
        settingsState.settings.showPlanInNotch = false;
        void save();
      } else if (status.planRelayInstalled) {
        settingsState.settings.showPlanInNotch = true;
        void save();
      } else {
        if (!status.hookReady) return;
        // Turned on before the relay is in: install it first; it stays on once confirmed.
        void reviewDiffChange({
          container: body,
          ...claudeDiffOptions(STATUS_LINE_CHANGE, true),
          onCancel: () => void rebuild(),
          onApplied: () => {
            settingsState.settings.planRelayInstalled = true;
            settingsState.settings.showPlanInNotch = true;
            void save().then(rebuild);
          },
        });
      }
    });
    sw.setAttribute("data-focus-key", "plan-show-notch");
    if (relayMissing) {
      (sw as HTMLButtonElement).disabled = true;
      sw.title = t("The relay isn't installed yet.");
    }
    const swCompact = toggle(
      settingsState.settings.showPlanInCompactIsland,
      (on) => {
        if (!on) {
          settingsState.settings.showPlanInCompactIsland = false;
          void save();
        } else if (status.planRelayInstalled) {
          settingsState.settings.showPlanInCompactIsland = true;
          void save();
        } else {
          if (!status.hookReady) return;
          void reviewDiffChange({
            container: body,
            ...claudeDiffOptions(STATUS_LINE_CHANGE, true),
            onCancel: () => void rebuild(),
            onApplied: () => {
              settingsState.settings.planRelayInstalled = true;
              settingsState.settings.showPlanInCompactIsland = true;
              void save().then(rebuild);
            },
          });
        }
      },
    );
    swCompact.setAttribute("data-focus-key", "plan-show-compact");
    if (relayMissing) {
      (swCompact as HTMLButtonElement).disabled = true;
      swCompact.title = t("The relay isn't installed yet.");
    }
    const swCodex = toggle(
      settingsState.settings.showCodexPlanInNotch,
      (on) => {
        settingsState.settings.showCodexPlanInNotch = on;
        void save();
      },
    );
    swCodex.setAttribute("data-focus-key", "plan-show-codex");
    const swAgy = toggle(
      settingsState.settings.showAntigravityPlanInNotch,
      (on) => {
        settingsState.settings.showAntigravityPlanInNotch = on;
        void save();
      },
    );
    swAgy.setAttribute("data-focus-key", "plan-show-agy");
    const swAlerts = toggle(
      settingsState.settings.planThresholdAlerts,
      (on) => {
        settingsState.settings.planThresholdAlerts = on;
        void save();
      },
    );
    swAlerts.setAttribute("data-focus-key", "plan-threshold-alerts");
    const relayButton = status.planRelayInstalled
      ? h("button", {
          class: "danger",
          "data-focus-key": "plan-relay-toggle",
          text: t("Uninstall relay…"),
          onclick: () =>
            void reviewDiffChange({
              container: body,
              ...claudeDiffOptions(STATUS_LINE_CHANGE, false),
              onCancel: redraw,
              onApplied: () => void rebuild(),
            }),
        })
      : h("button", {
          class: "primary",
          "data-focus-key": "plan-relay-toggle",
          text: t("Install relay…"),
          onclick: () => {
            if (!status.hookReady) return;
            void reviewDiffChange({
              container: body,
              ...claudeDiffOptions(STATUS_LINE_CHANGE, true),
              onCancel: redraw,
              onApplied: () => void rebuild(),
            });
          },
        });
    if (relayMissing) {
      relayButton.disabled = true;
      relayButton.title = t("The relay isn't installed yet.");
    }
    body.append(
      h("div", {
        class: "hint",
        text: PLAN_SETTINGS_TEXT.claude,
      }),
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.claudeCli }),
      labeledRow(PLAN_SETTINGS_TEXT.showClaude, sw),
      labeledRow(PLAN_SETTINGS_TEXT.showClaudeCompact, swCompact),
      h(
        "div",
        { class: "row" },
        h("label", { text: t("Relay") }),
        statusDot(status.planRelayInstalled),
        h("span", {
          class: "hint",
          text: status.planRelayInstalled ? t("installed") : t("not installed"),
        }),
        relayButton,
      ),
      // Codex: nothing to install, Coucou asks the Codex CLI when the pill shows.
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.codex }),
      labeledRow(PLAN_SETTINGS_TEXT.showCodex, swCodex),
      // Antigravity: same, Coucou asks the agy CLI when the pill shows.
      h("div", { class: "hint", text: PLAN_SETTINGS_TEXT.agy }),
      labeledRow(PLAN_SETTINGS_TEXT.showAgy, swAgy),
      h("div", {
        class: "hint",
        text: "Avisa na ilha e no Windows quando a janela de 5h ou semanal de Claude, Codex ou Antigravity chegar a 50%, 40%, 30%, 20% e 10% restantes.",
      }),
      labeledRow("Avisar nos limites de cota (50% a 10% restantes)", swAlerts),
    );
  }

  draw();
  return section;
}

export async function buildAgentsPage(
  container: HTMLElement,
): Promise<(() => HTMLElement[]) | null> {
  const [
    rawStatus,
    agents,
    mcpAgents,
    { liveAgentSessionsSection, agentsSection },
    { orcaAgentSection },
    { mcpSection },
  ] = await Promise.all([
    Bridge.hooksStatus(),
    Bridge.agentHooksList(),
    MochiBridge.mcpStatus().catch(() => []),
    import("./agents"),
    import("./orca"),
    import("./mcp"),
  ]);
  if (settingsState.root !== container) return null;
  const status = rawStatus ?? {
    installed: false,
    planRelayInstalled: false,
    settingsPath: "",
    hookPath: "",
    hookReady: false,
  };
  const orca = Bridge.orcaState();
  return () => {
    let accountsActive = true;
    settingsState.pageCleanups.push(() => {
      accountsActive = false;
    });
    const contas = contasAgentesSecao(() => accountsActive);
    void contas.reload();
    return [
      liveAgentSessionsSection(),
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
      h("section", { "data-kind": "agent-accounts" }, contas.el),
    ];
  };
}
