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
import {
  DIFF_REVIEW_TEXT,
  diffItemSection,
  diffManagedBlock,
  statusDot,
} from "./parts";
import { userErrorText } from "../core/user-error";
import { t } from "../i18n/runtime";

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
  get uninstall() {
    return t("Uninstall…");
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

/** O nome da pasta que o agente cria sozinho ("2026-12-22-minha-tarefa-652e9c39") vira texto; o resto fica igual. */
export function projectTitle(project: string): string {
  const auto = /^\d{4}-\d{2}-\d{2}-(.+?)(?:-[0-9a-f]{8})?$/.exec(project);
  if (!auto) return project;
  const words = auto[1].replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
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
        text: "Nenhuma sessão ainda. Quando um agente começar a trabalhar, ela aparece aqui.",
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
        class: "agents-session-resume",
        text: t("Resume session"),
        onclick: () => {
          void (async () => {
            feedback.clear();
            resumeBtn.disabled = true;
            try {
              const res = await KanbanBridge.openSession(card);
              if (!res.ok) {
                feedback.show(
                  userErrorText(
                    res.error,
                    "Não foi possível abrir o terminal desta sessão.",
                    { context: "settings.agents.openDelegated" },
                  ),
                  { politeness: "assertive" },
                );
              } else {
                data.onResumed?.();
              }
            } catch (err) {
              feedback.show(
                userErrorText(
                  err,
                  "Não foi possível abrir o terminal desta sessão.",
                  { context: "settings.agents.openDelegated" },
                ),
                { politeness: "assertive" },
              );
            } finally {
              resumeBtn.disabled = false;
            }
          })();
        },
      }) as HTMLButtonElement;

      const meta = h(
        "div",
        { class: "agents-session-head" },
        statusDot(card.column !== "feito" && card.column !== "nao", stateText),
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
      const title = `${agentName(session.agent)} · ${projectTitle(project)}`;
      const detail = historyStateLabel(session.state);
      const when = formatSessionTime(session.lastActiveAt);
      const resumeBtn = h("button", {
        type: "button",
        class: "agents-session-resume",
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
              feedback.show(
                userErrorText(
                  err,
                  "Não foi possível reabrir o terminal desta sessão.",
                  { context: "settings.agents.openRecent" },
                ),
                { politeness: "assertive" },
              );
            } finally {
              resumeBtn.disabled = false;
            }
          })();
        },
      }) as HTMLButtonElement;

      const meta = h(
        "div",
        { class: "agents-session-head" },
        statusDot(
          session.state === "error" ? "error" : session.state === "active",
          detail,
        ),
        h("span", {
          class: "agents-session-title",
          text: title,
          title: project,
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
  return diffItemSection({
    title: TEXT.title,
    intro: TEXT.intro,
    emptyText: TEXT.none,
    items: list,
    renderItem: agentBlock,
  });
}

function agentBlock(initial: AgentHookStatus): HTMLElement {
  /** Antigravity only: Approve commands from the notch. */
  let agy: AgyApprovalsStatus | null = null;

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
          note.show(
            userErrorText(
              err,
              "Não foi possível alterar as aprovações do agente.",
              { context: "settings.agents.agyApprovals" },
            ),
            { politeness: "assertive" },
          );
        }
      })();
    });
    show(current);
    return h(
      "div",
      { class: "stack-4" },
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

  const block = diffManagedBlock({
    initial,
    name: (status) => status.name,
    path: (status) => status.path,
    statusOk: (status) => status.installed,
    statusHint: (status) =>
      status.approvals || agy?.enabled ? TEXT.approvals : TEXT.displayOnly,
    primaryLabel: (status) =>
      status.installed ? DIFF_REVIEW_TEXT.reinstall : DIFF_REVIEW_TEXT.install,
    // A hook pointing at a relay that isn't there would break the agent's hooks.
    primaryDisabled: (status) => !status.hookReady,
    canRemove: (status) => status.installed,
    removeLabel: () => TEXT.uninstall,
    preview: (status, install) => Bridge.agentHooksPreview(status.id, install),
    apply: (status, install, fingerprint) =>
      Bridge.agentHooksApply(status.id, install, fingerprint),
    refresh: async (status) => {
      const fresh = (await Bridge.agentHooksList())?.find(
        (a) => a.id === status.id,
      );
      const current = fresh ?? status;
      if (current.id === "antigravity") agy = await Bridge.agyApprovalsStatus();
      return fresh;
    },
    doneNote: (status, install) => (install ? status.note : ""),
    extraBody: (status) => [
      status.id === "antigravity" && status.installed && agy
        ? agyApprovalsRow(agy)
        : null,
    ],
    refreshOnMount: initial.id === "antigravity",
    anchorId: `agents.${initial.id}`,
  });

  if (initial.id === "antigravity") {
    // Looked up once, when the page opens: no timer.
    const t3 = h("div", { class: "stack-8" });
    block.append(t3);
    void t3AccountsInto(t3, initial.hookReady);
  }
  return block;
}

/** Settings → Agents → Antigravity → T3 accounts (agy_t3.rs): the same diff dialog as every agent, per account. */
async function t3AccountsInto(box: HTMLElement, hookReady: boolean) {
  const accounts = await Bridge.agyT3Accounts();
  if (accounts.length === 0) return;
  box.append(
    h("div", { class: "hint", text: TEXT.t3Title }),
    h("div", { class: "hint", text: TEXT.t3Intro }),
  );
  for (const account of accounts)
    box.append(t3AccountBlock(account, hookReady));
}

function t3AccountBlock(
  initial: AgyT3Account,
  hookReady: boolean,
): HTMLElement {
  return diffManagedBlock({
    initial,
    name: (account) => account.name,
    path: (account) => account.path,
    statusOk: (account) => account.installed,
    statusHint: (account) =>
      account.installed ? TEXT.t3Installed : TEXT.t3NotInstalled,
    primaryLabel: (account) =>
      account.installed ? DIFF_REVIEW_TEXT.reinstall : TEXT.t3Install,
    primaryDisabled: () => !hookReady,
    canRemove: (account) => account.installed,
    removeLabel: () => TEXT.t3Remove,
    preview: (account, install) => Bridge.agyT3Preview(account.folder, install),
    apply: (account, install, fingerprint) =>
      Bridge.agyT3Apply(account.folder, install, fingerprint),
    refresh: async (account) =>
      (await Bridge.agyT3Accounts()).find((a) => a.folder === account.folder),
    doneNote: (_account, install) =>
      install
        ? t("Start a new Antigravity conversation to pick the hooks up.")
        : "",
  });
}
