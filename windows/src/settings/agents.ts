// Settings → Agents: one section for every agent other than Claude Code, all
// going through the same steps — preview the exact diff, click to confirm, and
// only then does agents.rs back the file up and write it.

import {
  Bridge,
  type AgentHookStatus,
  type AgyApprovalsStatus,
  type AgyT3Account,
} from "../core/bridge";
import { historyStateLabel, recentSessions } from "../core/aba-agentes-hoje";
import type { HistorySession } from "../core/agent-usage";
import { isSessionCard, KanbanBridge, type KanbanCard } from "../core/kanban";
import { liveBannerSlot } from "../core/live-region";
import { agentName } from "../island/agents";
import { clear, h } from "../views/dom";
import { errorText, reviewDiffChange, statusDot } from "./parts";
import { t } from "../i18n/i18n";

/** In the current language (src/i18n); the settings window redraws on a change. */
const TEXT = {
  get title() {
    return t("Agents");
  },
  get intro() {
    return t(
      "Show other coding agents in the island. Coucou adds its entries to each agent's own config: you see the exact change and where the backup goes before anything is written, and uninstalling removes only what Coucou added.",
    );
  },
  get none() {
    return t("Coucou could not list the agents.");
  },
  get approvals() {
    return t("Sessions, and Allow / Deny from the island");
  },
  get displayOnly() {
    return t("Sessions — approvals stay in the agent");
  },
  get install() {
    return t("Install…");
  },
  get reinstall() {
    return t("Reinstall…");
  },
  get uninstall() {
    return t("Uninstall…");
  },
  get relayMissing() {
    return t("The relay isn't installed yet. Restart Coucou.");
  },
  // Antigravity: the Mac's own strings (hooks.antigravity.approvals*, Settings → Antigravity).
  get agyApprovals() {
    return t("Approve commands from the notch");
  },
  get agyApprovalsOn() {
    return t(
      "Before Antigravity runs a shell command that none of its rules covers, the notch asks you first: Allow, Deny or Reply in terminal. Antigravity waits up to 2 min, then asks in its terminal. Coucou can't see Antigravity's mode, so in Auto mode the notch also asks about commands Antigravity would have run on its own.",
    );
  },
  get agyApprovalsOff() {
    return t("Antigravity asks for permission in its terminal, as usual.");
  },
  get agyApprovalsUpdate() {
    return t(
      "Click Install hooks once more, then restart Antigravity: hooks from an older Coucou don't let it wait for your answer.",
    );
  },
  // Antigravity rodado pelo T3 Code: uma conta por pasta do T3, cada uma com o próprio hooks.json.
  get t3Title() {
    return t("T3 accounts");
  },
  get t3Intro() {
    return t(
      "T3 Code runs each Antigravity account from its own folder, so the hooks above don't reach it. Install them per account: sessions show up as Antigravity · account name, and approvals stay in T3.",
    );
  },
  get t3Installed() {
    return t("Installed");
  },
  get t3NotInstalled() {
    return t("Not installed");
  },
  get t3Install() {
    return t("Install the account's hooks");
  },
  get t3Remove() {
    return t("Remove");
  },
  previewInstall: (name: string) =>
    t("This is exactly what changes for {name}. Nothing else is touched.", {
      name,
    }),
  get previewRemove() {
    return t("This removes Coucou's entries only. Everything else stays.");
  },
  backup: (to: string) =>
    to
      ? t("Backup → {path}", { path: to })
      : t("No existing file — nothing to back up."),
  get confirmInstall() {
    return t("Back up and write");
  },
  get confirmRemove() {
    return t("Back up and remove");
  },
  done: (backups: string, note: string) => {
    const saved = backups
      ? t("Done. Previous version saved as {paths}.", {
          paths: backups.split("\n").join(", "),
        })
      : t("Done.");
    return `${saved} ${note}`;
  },
};

export interface AgentSessionsData {
  delegated?: readonly KanbanCard[] | null;
  history?: readonly HistorySession[] | null;
  onResumed?: () => void;
}

function formatSessionTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCardTime(ts: number): string {
  if (!ts) return "";
  const parsed = new Date(ts);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function sessionColumnOrder(column: KanbanCard["column"]): number {
  if (column === "precisa") return 0;
  if (column === "afazer") return 1;
  if (column === "esperando") return 2;
  if (column === "feito") return 3;
  return 4;
}

export function agentSessionsSection(
  data: AgentSessionsData = {},
): HTMLElement {
  const feedback = liveBannerSlot({
    class: "notice warn",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  const list = h("div", { class: "agents-sessions-list" });

  const delegated = [...(data.delegated ?? [])]
    .filter((card) => isSessionCard(card))
    .sort((a, b) => {
      const colDiff =
        sessionColumnOrder(a.column) - sessionColumnOrder(b.column);
      if (colDiff !== 0) return colDiff;
      return (b.lastTs ?? 0) - (a.lastTs ?? 0);
    });
  const recent = recentSessions(data.history ?? [], 6);

  if (delegated.length === 0 && recent.length === 0) {
    list.append(
      h("div", {
        class: "agents-sessions-empty hint",
        text: "Nenhuma sessão ativa ou recente no momento.",
      }),
    );
  } else {
    for (const card of delegated) {
      const stateText =
        card.column === "feito"
          ? t("Session completed")
          : card.column === "nao"
            ? "Encerrada"
            : t("Session in progress");
      const detail = [stateText, card.summary?.trim() || ""]
        .filter(Boolean)
        .join(" · ");
      const when = formatCardTime(card.lastTs);
      const resumeBtn = h("button", {
        type: "button",
        class: "primary agents-session-resume",
        text: t("Resume session"),
        onclick: () => {
          void (async () => {
            feedback.clear();
            resumeBtn.disabled = true;
            try {
              const res = await KanbanBridge.openSession(card);
              if (!res.ok) {
                feedback.show(res.error, { politeness: "assertive" });
              } else {
                data.onResumed?.();
              }
            } catch (err) {
              feedback.show(errorText(err), { politeness: "assertive" });
            } finally {
              resumeBtn.disabled = false;
            }
          })();
        },
      }) as HTMLButtonElement;

      const meta = h(
        "div",
        { class: "agents-session-head" },
        statusDot(card.column !== "feito" && card.column !== "nao"),
        h("span", { class: "agents-session-title", text: card.title }),
        h("span", {
          class: "agents-session-tag",
          text: t("Delegated session"),
        }),
      );
      if (when) {
        meta.append(h("span", { class: "agents-session-time", text: when }));
      }
      list.append(
        h(
          "div",
          {
            class: "agents-session-row",
            "data-session-kind": "delegated",
            "data-session-id": card.id,
          },
          h(
            "div",
            { class: "agents-session-copy" },
            meta,
            h("div", { class: "hint agents-session-detail", text: detail }),
          ),
          resumeBtn,
        ),
      );
    }

    for (const session of recent) {
      const project = session.project?.trim() || t("Project not identified");
      const title = `${agentName(session.agent)} · ${project}`;
      const detail = historyStateLabel(session.state);
      const when = formatSessionTime(session.lastActiveAt);
      const resumeBtn = h("button", {
        type: "button",
        class: "primary agents-session-resume",
        text: t("Resume session"),
        onclick: () => {
          void (async () => {
            feedback.clear();
            resumeBtn.disabled = true;
            try {
              const opened = await Bridge.openSession(
                session.sessionId,
                session.project,
              );
              if (opened === false) {
                feedback.show(
                  "Não foi possível reabrir o terminal desta sessão.",
                  {
                    politeness: "assertive",
                  },
                );
              } else {
                data.onResumed?.();
              }
            } catch (err) {
              feedback.show(errorText(err), { politeness: "assertive" });
            } finally {
              resumeBtn.disabled = false;
            }
          })();
        },
      }) as HTMLButtonElement;

      const meta = h(
        "div",
        { class: "agents-session-head" },
        statusDot(session.state === "active"),
        h("span", { class: "agents-session-title", text: title }),
      );
      if (when) {
        meta.append(h("span", { class: "agents-session-time", text: when }));
      }
      list.append(
        h(
          "div",
          {
            class: "agents-session-row",
            "data-session-kind": "history",
            "data-session-id": session.sessionId,
          },
          h(
            "div",
            { class: "agents-session-copy" },
            meta,
            h("div", { class: "hint agents-session-detail", text: detail }),
          ),
          resumeBtn,
        ),
      );
    }
  }

  return h(
    "section",
    { class: "agents-sessions-section" },
    h("h2", {}, h("span", { text: "Sessões ativas e recentes" })),
    h("div", {
      class: "hint",
      text: "Retome o terminal de uma sessão delegada ou recente sem sair do Hub.",
    }),
    feedback.el,
    list,
  );
}

/** Versão não bloqueante para a aba Agentes: renderiza de imediato e preenche quando as bridges respondem. */
export function liveAgentSessionsSection(): HTMLElement {
  const slot = h("div", { class: "agents-sessions-slot" });
  slot.append(
    h(
      "section",
      { class: "agents-sessions-section" },
      h("h2", {}, h("span", { text: "Sessões ativas e recentes" })),
      h("div", { class: "hint", text: "Carregando sessões…" }),
    ),
  );
  void Promise.all([
    KanbanBridge.board().catch(() => null),
    Bridge.agentUsageRead().catch(() => null),
  ]).then(([boardRes, agentUsage]) => {
    const delegated =
      boardRes?.ok && Array.isArray(boardRes.value?.cards)
        ? boardRes.value.cards
        : [];
    const history =
      agentUsage?.sourceAvailable && Array.isArray(agentUsage.history)
        ? agentUsage.history
        : [];
    clear(slot);
    slot.append(agentSessionsSection({ delegated, history }));
  });
  return slot;
}

export function agentsSection(list: AgentHookStatus[] | null): HTMLElement {
  const blocks = h("div", {
    style: "display:flex;flex-direction:column;gap:14px",
  });
  if (!list || list.length === 0) {
    blocks.append(h("div", { class: "hint", text: TEXT.none }));
  }
  for (const status of list ?? []) blocks.append(agentBlock(status));
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: TEXT.title })),
    h("div", { class: "hint", text: TEXT.intro }),
    blocks,
  );
}

function agentBlock(initial: AgentHookStatus): HTMLElement {
  let status = initial;
  /** Antigravity only: Approve commands from the notch. */
  let agy: AgyApprovalsStatus | null = null;
  const head = h("div", { class: "row" });
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const block = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:8px" },
    head,
    body,
  );

  async function refresh() {
    const fresh = (await Bridge.agentHooksList())?.find(
      (a) => a.id === status.id,
    );
    if (fresh) status = fresh;
    if (status.id === "antigravity") agy = await Bridge.agyApprovalsStatus();
    draw();
  }

  function draw() {
    clear(head);
    clear(body);
    const install = h("button", {
      class: "primary",
      text: status.installed ? TEXT.reinstall : TEXT.install,
      onclick: () => void review(true),
    });
    // A hook pointing at a relay that isn't there would break the agent's hooks.
    if (!status.hookReady) {
      install.disabled = true;
      install.title = TEXT.relayMissing;
    }
    head.append(
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;min-width:132px" },
        statusDot(status.installed),
        h("span", { style: "font-size:12.5px", text: status.name }),
      ),
      h("span", {
        class: "hint",
        text:
          status.approvals || agy?.enabled ? TEXT.approvals : TEXT.displayOnly,
      }),
      h("span", { class: "spacer" }),
      install,
    );
    if (status.installed) {
      head.append(
        h("button", {
          class: "danger",
          text: TEXT.uninstall,
          onclick: () => void review(false),
        }),
      );
    }
    body.append(h("span", { class: "path", text: status.path }));
    if (status.id === "antigravity" && status.installed && agy)
      body.append(agyApprovalsRow(agy));
  }

  /**
   * Antigravity's commands waiting for Allow / Deny on the island, as on the Mac: off by
   * default, shown once the hooks are installed. Hooks written by an older Coucou give
   * Antigravity 10 s, too short to wait for a click: they must be installed again.
   */
  function agyApprovalsRow(current: AgyApprovalsStatus): HTMLElement {
    const hint = h("div", { class: "hint" });
    const update = liveBannerSlot({
      class: "notice warn",
      hideWhenEmpty: true,
    });
    const note = liveBannerSlot({ class: "hint", politeness: "assertive" });
    const show = (s: AgyApprovalsStatus) => {
      hint.textContent = s.enabled ? TEXT.agyApprovalsOn : TEXT.agyApprovalsOff;
      if (s.enabled && !s.hooksReady) {
        update.show(TEXT.agyApprovalsUpdate);
      } else {
        update.clear();
      }
    };
    const box = h("input", { type: "checkbox" }) as HTMLInputElement;
    box.checked = current.enabled;
    box.addEventListener("change", () => {
      void (async () => {
        note.clear();
        try {
          agy = await Bridge.agyApprovalsSetEnabled(box.checked);
          show(agy);
        } catch (err) {
          box.checked = !box.checked;
          note.show(errorText(err), { politeness: "assertive" });
        }
      })();
    });
    show(current);
    return h(
      "div",
      { style: "display:flex;flex-direction:column;gap:4px" },
      h(
        "div",
        { class: "row" },
        h("label", {}, box, h("span", { text: ` ${TEXT.agyApprovals}` })),
      ),
      hint,
      update.el,
      note.el,
    );
  }

  function review(install: boolean) {
    return reviewDiffChange({
      container: body,
      preview: () => Bridge.agentHooksPreview(status.id, install),
      apply: (fingerprint) =>
        Bridge.agentHooksApply(status.id, install, fingerprint),
      onCancel: draw,
      onApplied: () => void refresh(),
      hint: install ? TEXT.previewInstall(status.name) : TEXT.previewRemove,
      backupText: TEXT.backup,
      confirmLabel: install ? TEXT.confirmInstall : TEXT.confirmRemove,
      confirmClass: install ? "primary" : "danger",
      doneText: (backups) => TEXT.done(backups, install ? status.note : ""),
    });
  }

  draw();
  if (status.id === "antigravity") {
    void refresh();
    // Looked up once, when the page opens: no timer.
    const t3 = h("div", {
      style: "display:flex;flex-direction:column;gap:8px",
    });
    block.append(t3);
    void t3AccountsInto(t3);
  }
  return block;
}

/** Settings → Agents → Antigravity → T3 accounts (agy_t3.rs): the same diff dialog as every agent, per account. */
async function t3AccountsInto(box: HTMLElement) {
  const accounts = await Bridge.agyT3Accounts();
  if (accounts.length === 0) return;
  box.append(
    h("div", { class: "hint", text: TEXT.t3Title }),
    h("div", { class: "hint", text: TEXT.t3Intro }),
  );
  for (const account of accounts) box.append(t3AccountBlock(account));
}

function t3AccountBlock(initial: AgyT3Account): HTMLElement {
  let account = initial;
  const head = h("div", { class: "row" });
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const block = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:8px" },
    head,
    body,
  );

  async function refresh() {
    const fresh = (await Bridge.agyT3Accounts()).find(
      (a) => a.folder === account.folder,
    );
    if (fresh) account = fresh;
    draw();
  }

  function draw() {
    clear(head);
    clear(body);
    head.append(
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;min-width:132px" },
        statusDot(account.installed),
        h("span", { style: "font-size:12.5px", text: account.name }),
      ),
      h("span", {
        class: "hint",
        text: account.installed ? TEXT.t3Installed : TEXT.t3NotInstalled,
      }),
      h("span", { class: "spacer" }),
      h("button", {
        class: "primary",
        text: TEXT.t3Install,
        onclick: () => void review(true),
      }),
    );
    if (account.installed) {
      head.append(
        h("button", {
          class: "danger",
          text: TEXT.t3Remove,
          onclick: () => void review(false),
        }),
      );
    }
    body.append(h("span", { class: "path", text: account.path }));
  }

  function review(install: boolean) {
    return reviewDiffChange({
      container: body,
      preview: () => Bridge.agyT3Preview(account.folder, install),
      apply: (fingerprint) =>
        Bridge.agyT3Apply(account.folder, install, fingerprint),
      onCancel: draw,
      onApplied: () => void refresh(),
      hint: install ? TEXT.previewInstall(account.name) : TEXT.previewRemove,
      backupText: TEXT.backup,
      confirmLabel: install ? TEXT.confirmInstall : TEXT.confirmRemove,
      confirmClass: install ? "primary" : "danger",
      doneText: (backups) =>
        TEXT.done(
          backups,
          install
            ? t("Start a new Antigravity conversation to pick the hooks up.")
            : "",
        ),
    });
  }

  draw();
  return block;
}
