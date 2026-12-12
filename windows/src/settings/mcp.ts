// Settings -> Agents: registro seguro do servidor MCP local do Lumen nas
// CLIs externas (Claude Code, Codex, Gemini CLI, Antigravity). Sempre mostra
// o diff exato e o caminho do backup antes de qualquer gravação por clique.

import { MochiBridge, type McpAgentStatus } from "../core/bridge";
import { clear, h } from "../views/dom";
import { reviewDiffChange, statusDot } from "./parts";
import { t } from "../i18n/i18n";

const TEXT = {
  get title() {
    return t("Local MCP tools (Lumen)");
  },
  get intro() {
    return t(
      "Expose Lumen tools to your local CLIs over an authenticated loopback MCP bridge. Preview the exact diff and backup path before anything is written.",
    );
  },
  get none() {
    return t("Coucou could not check local MCP registrations.");
  },
  get registered() {
    return t("Registered");
  },
  get outdated() {
    return t("Registered with another path");
  },
  get cliFound() {
    return t("CLI found — ready to register");
  },
  get cliNotFound() {
    return t("CLI not detected — config will be prepared anyway");
  },
  get install() {
    return t("Install…");
  },
  get update() {
    return t("Update…");
  },
  get reinstall() {
    return t("Reinstall…");
  },
  get remove() {
    return t("Remove…");
  },
  get relayMissing() {
    return t("The relay isn't installed yet. Restart Coucou.");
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
  done: (backups: string) =>
    backups
      ? t("Done. Previous version saved as {paths}.", {
          paths: backups.split("\n").join(", "),
        })
      : t("Done."),
};

export function mcpSection(
  list: McpAgentStatus[] | null,
  hookReady = true,
): HTMLElement {
  const blocks = h("div", {
    style: "display:flex;flex-direction:column;gap:14px",
  });
  if (!list || list.length === 0) {
    blocks.append(h("div", { class: "hint", text: TEXT.none }));
  }
  for (const status of list ?? [])
    blocks.append(mcpAgentBlock(status, hookReady));
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: TEXT.title })),
    h("div", { class: "hint", text: TEXT.intro }),
    blocks,
  );
}

function mcpAgentBlock(
  initial: McpAgentStatus,
  hookReady: boolean,
): HTMLElement {
  let status = initial;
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
    const fresh = (await MochiBridge.mcpStatus().catch(() => null))?.find(
      (a) => a.id === status.id,
    );
    if (fresh) status = fresh;
    draw();
  }

  function statusHint(): string {
    if (status.registered) {
      return status.commandMatches ? TEXT.registered : TEXT.outdated;
    }
    return status.cliFound ? TEXT.cliFound : TEXT.cliNotFound;
  }

  function primaryLabel(): string {
    if (!status.registered) return TEXT.install;
    return status.commandMatches ? TEXT.reinstall : TEXT.update;
  }

  function draw() {
    clear(head);
    clear(body);
    const install = h("button", {
      class: "primary",
      text: primaryLabel(),
      onclick: () => void review(true),
    });
    if (!hookReady) {
      install.disabled = true;
      install.title = TEXT.relayMissing;
    }
    head.append(
      h(
        "div",
        { style: "display:flex;align-items:center;gap:8px;min-width:132px" },
        statusDot(status.registered && status.commandMatches),
        h("span", { style: "font-size:12.5px", text: status.name }),
      ),
      h("span", { class: "hint", text: statusHint() }),
      h("span", { class: "spacer" }),
      install,
    );
    if (status.registered) {
      head.append(
        h("button", {
          class: "danger",
          text: TEXT.remove,
          onclick: () => void review(false),
        }),
      );
    }
    body.append(h("span", { class: "path", text: status.path }));
  }

  function review(install: boolean) {
    return reviewDiffChange({
      container: body,
      preview: () => MochiBridge.mcpPreview(status.id, install),
      apply: (fingerprint) =>
        MochiBridge.mcpApply(status.id, install, fingerprint),
      onCancel: draw,
      onApplied: () => void refresh(),
      hint: install ? TEXT.previewInstall(status.name) : TEXT.previewRemove,
      backupText: TEXT.backup,
      confirmLabel: install ? TEXT.confirmInstall : TEXT.confirmRemove,
      confirmClass: install ? "primary" : "danger",
      doneText: TEXT.done,
    });
  }

  draw();
  return block;
}
