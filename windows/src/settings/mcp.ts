// Settings -> Agents: registro seguro do servidor MCP local do Lumen nas
// CLIs externas (Claude Code, Codex, Gemini CLI, Antigravity). Sempre mostra
// o diff exato e o caminho do backup antes de qualquer gravação por clique.

import { MochiBridge, type McpAgentStatus } from "../core/bridge";
import { DIFF_REVIEW_TEXT, diffItemSection, diffManagedBlock } from "./parts";
import { t } from "../i18n/runtime";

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
  get update() {
    return t("Update…");
  },
  get remove() {
    return t("Remove…");
  },
};

export function mcpSection(
  list: McpAgentStatus[] | null,
  hookReady = true,
): HTMLElement {
  return diffItemSection({
    title: TEXT.title,
    intro: TEXT.intro,
    emptyText: TEXT.none,
    items: list,
    renderItem: (status) => mcpAgentBlock(status, hookReady),
  });
}

function mcpAgentBlock(
  initial: McpAgentStatus,
  hookReady: boolean,
): HTMLElement {
  return diffManagedBlock({
    initial,
    name: (status) => status.name,
    path: (status) => status.path,
    statusOk: (status) => status.registered && status.commandMatches,
    statusHint: (status) => {
      if (status.registered) {
        return status.commandMatches ? TEXT.registered : TEXT.outdated;
      }
      return status.cliFound ? TEXT.cliFound : TEXT.cliNotFound;
    },
    primaryLabel: (status) => {
      if (!status.registered) return DIFF_REVIEW_TEXT.install;
      return status.commandMatches ? DIFF_REVIEW_TEXT.reinstall : TEXT.update;
    },
    primaryDisabled: () => !hookReady,
    canRemove: (status) => status.registered,
    removeLabel: () => TEXT.remove,
    preview: (status, install) => MochiBridge.mcpPreview(status.id, install),
    apply: (status, install, fingerprint) =>
      MochiBridge.mcpApply(status.id, install, fingerprint),
    refresh: async (status) =>
      (await MochiBridge.mcpStatus().catch(() => null))?.find(
        (a) => a.id === status.id,
      ),
  });
}
