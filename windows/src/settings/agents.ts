// Settings → Agents: one section for every agent other than Claude Code, all
// going through the same steps — preview the exact diff, click to confirm, and
// only then does agents.rs back the file up and write it.

import {
  Bridge,
  type AgentHookStatus,
  type AgyApprovalsStatus,
  type AgyT3Account,
} from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import { h } from "../views/dom";
import {
  DIFF_REVIEW_TEXT,
  diffItemSection,
  diffManagedBlock,
  errorText,
} from "./parts";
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
  });

  if (initial.id === "antigravity") {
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
  return diffManagedBlock({
    initial,
    name: (account) => account.name,
    path: (account) => account.path,
    statusOk: (account) => account.installed,
    statusHint: (account) =>
      account.installed ? TEXT.t3Installed : TEXT.t3NotInstalled,
    primaryLabel: () => TEXT.t3Install,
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
