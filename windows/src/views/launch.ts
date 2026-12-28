// The island's "New Claude Code session" card — port of LaunchView in
// SessionLauncher.swift: Mochi on the left, the project, what Claude should do.
// Rust opens the terminal (src-tauri/src/launch.rs); the session then shows in
// the island through the hooks like any other.
//
// The folder pill opens the system's folder picker, started in the last folder
// chosen (kept in the webview's storage by core/launch.ts). The recent projects
// open from the small arrow beside it, in the card itself, in place of the text
// field, the way the chat's model picker opens in the chat.
//
// `variant: "big"` is the same card in the big panel's Agents tab: one builder,
// so both stay the same.

import { h, svg, clear, labeledField } from "./dom";
import { wireListbox } from "./a11y";
import { dictateButton } from "./dictate";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import {
  Launch,
  projectName,
  supportsPlanOnly,
  type LaunchAgent,
  type LaunchError,
} from "../core/launch";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import { washRGBA } from "../core/layout";
import type { ViewActions, ViewHost } from "./views";
import { t, tl } from "../i18n/runtime";

export interface LaunchOptions {
  /** "big": the panel's Agents tab (no Mochi gap, the recent projects always in view). */
  variant?: "island" | "big";
  /** Optional close callback for collapsible hosts (e.g. the Big Panel Agents tab). */
  onClose?: () => void;
}

export interface LaunchHost extends ViewHost {
  /** Closes an open agent or project picker menu; returns true if a menu was open. */
  closeMenu(): boolean;
}

/** What the card needs from its host: the island, or the big panel. */
export type LaunchActions = Pick<
  ViewActions,
  "blip" | "keyboard" | "holdOpen" | "launched"
>;

export function buildLaunch(
  actions: LaunchActions,
  options: LaunchOptions = {},
): LaunchHost {
  const big = options.variant === "big";
  const title = h("div", {
    class: "launch-title",
    text: tl("New agent session"),
  });
  const agentLabel = h("span", { class: "launch-agent-name" });
  const agentBtn = h(
    "button",
    {
      class: "launch-project launch-agent",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
    },
    agentLabel,
    svg(ICONS.chevronDown, 8, { stroke: 2.4 }),
  ) as HTMLButtonElement;
  const projectLabel = h("span", { class: "launch-project-name" });
  const projectBtn = h(
    "button",
    {
      class: "launch-project launch-folder-btn",
      "aria-label": t("Choose a folder…"),
    },
    svg(ICONS.folder, 10),
    projectLabel,
  );
  const recentBtn = h(
    "button",
    {
      class: "launch-recent",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-label": "Projetos recentes",
      title: "Projetos recentes",
    },
    svg(ICONS.chevronDown, 8, { stroke: 2.4 }),
  ) as HTMLButtonElement;
  const folderGroup = h(
    "span",
    { class: "launch-folder" },
    projectBtn,
    recentBtn,
  );
  const planOnlyBtn = h("button", {
    type: "button",
    class: "launch-plan-only",
    "aria-pressed": "false",
    text: "Só planejar",
  }) as HTMLButtonElement;
  const promptField = labeledField({
    label: tl("What should the agent do?"),
    visuallyHiddenLabel: true,
    idPrefix: "launch-prompt",
    attrs: {
      type: "text",
      class: "chat-input",
      placeholder: tl("What should the agent do?"),
      spellcheck: "false",
    },
  });
  const input = promptField.control;
  const send = h(
    "button",
    { class: "send-btn launch-send", "aria-label": t("Send") },
    svg(ICONS.arrowUp, 11),
  ) as HTMLButtonElement;
  const bar = h(
    "div",
    { class: "chat-bar launch-bar" },
    promptField.label,
    input,
    dictateButton(input),
    send,
  );
  const hint = h("div", { class: "launch-hint" });
  const configureBtn = h("button", {
    type: "button",
    class: "launch-configure",
    text: tl("Configure agents"),
  }) as HTMLButtonElement;
  configureBtn.hidden = true;
  const hintRow = h("div", { class: "launch-hint-row" }, hint, configureBtn);
  const menuId = big ? "launch-menu-big" : "launch-menu";
  const menu = h("div", {
    id: menuId,
    class: "launch-menu picker-list",
    role: "listbox",
    "aria-label": t("Select an agent"),
  });
  // Big: the recent projects stay in view as chips under the field (one click picks one).
  const recents = big
    ? h("div", {
        class: "launch-recents",
        role: "group",
        "aria-label": "Projetos recentes",
      })
    : null;
  const closeBtn =
    big && options.onClose
      ? h(
          "button",
          {
            type: "button",
            class: "launch-close",
            "aria-label": t("Close"),
            title: t("Close"),
            onclick: () => options.onClose?.(),
          },
          svg(ICONS.xmark, 12),
        )
      : null;
  const head = big
    ? h(
        "div",
        { class: "launch-head" },
        h("div", { class: "launch-head-top" }, title, closeBtn),
        h(
          "div",
          { class: "launch-controls" },
          agentBtn,
          folderGroup,
          planOnlyBtn,
        ),
      )
    : h(
        "div",
        { class: "launch-head" },
        title,
        agentBtn,
        folderGroup,
        planOnlyBtn,
      );
  const body = h(
    "div",
    { class: "stack launch-body" },
    head,
    bar,
    hintRow,
    recents,
    menu,
  );
  const card = h(
    "div",
    {
      class: big ? "card wash launch-card launch-big" : "card wash launch-card",
    },
    body,
  );
  card.style.setProperty("--wash", washRGBA("indigo"));
  const el = big ? card : h("div", { class: "view" }, card);

  let failed: LaunchError | "noAgents" | null = null;
  let menuKind: "projects" | "agents" | null = null;
  let availableAgents: LaunchAgent[] = [];
  let agentsLoaded = false;
  let agentsLoading = false;
  let busy = false;

  function activeAgent(): LaunchAgent | null {
    return availableAgents.includes(Launch.agent)
      ? Launch.agent
      : (availableAgents[0] ?? null);
  }

  const listbox = wireListbox({
    listbox: menu,
    triggers: [agentBtn, recentBtn],
    id: menuId,
    label: t("Select an agent"),
    onClose: () => {
      menuKind = null;
      body.classList.remove("choosing");
      sync();
    },
  });

  function setMenu(
    kind: "projects" | "agents" | null,
    opts: { focusInput?: boolean; restoreFocus?: boolean } = {},
  ) {
    if (kind) {
      menuKind = kind;
      body.classList.add("choosing");
      drawMenu();
      listbox.open({
        trigger: kind === "agents" ? agentBtn : recentBtn,
        label: kind === "agents" ? t("Select an agent") : "Projetos recentes",
      });
      sync();
      return;
    }
    menuKind = null;
    body.classList.remove("choosing");
    listbox.close(opts.restoreFocus ?? false);
    if (opts.focusInput && !big) window.setTimeout(() => input.focus(), 0);
    sync();
  }

  function drawMenu() {
    clear(menu);
    if (menuKind === "agents") {
      const selected = activeAgent();
      for (const agent of availableAgents) {
        const row = h(
          "button",
          {
            type: "button",
            class: agent === selected ? "picker-model on" : "picker-model",
            role: "option",
            "aria-selected": String(agent === selected),
          },
          h("span", { class: "picker-model-name", text: agentName(agent) }),
          agent === selected ? svg(ICONS.check, 11, { stroke: 2.2 }) : null,
        );
        row.addEventListener("click", () => {
          Launch.chooseAgent(agent);
          failed = null;
          Sound.play("blip");
          setMenu(null, { focusInput: true });
        });
        menu.append(row);
      }
      return;
    }
    for (const path of Launch.projects) {
      const on = path === Launch.folder;
      const row = h(
        "button",
        {
          type: "button",
          class: on ? "picker-model on" : "picker-model",
          role: "option",
          "aria-selected": String(on),
          title: path,
        },
        h("span", { class: "picker-model-name", text: projectName(path) }),
        on ? svg(ICONS.check, 11, { stroke: 2.2 }) : null,
      );
      row.addEventListener("click", () => {
        Launch.choose(path);
        failed = null;
        Sound.play("blip");
        setMenu(null, { focusInput: true });
      });
      menu.append(row);
    }
    if (Launch.projects.length > 0)
      menu.append(h("div", { class: "picker-rule", role: "presentation" }));
    const other = h(
      "button",
      {
        type: "button",
        class: "picker-model",
        role: "option",
        "aria-selected": "false",
      },
      h("span", { class: "picker-model-name", text: t("Choose a folder…") }),
    );
    other.addEventListener("click", () => void chooseFolder());
    menu.append(other);
  }

  /**
   * The system's folder picker, opened in the last folder chosen (Rust falls back to the nearest
   * folder that still exists, or the system's default). The island stays open meanwhile.
   */
  async function chooseFolder() {
    if (menuKind) setMenu(null);
    actions.holdOpen(true);
    const picked = await Bridge.pickFolder(Launch.folder);
    actions.holdOpen(input.value.trim().length > 0);
    if (picked) Launch.choose(picked);
    failed = null;
    sync();
    if (State.view === "launch" || big) {
      actions.keyboard(true);
      window.setTimeout(() => input.focus(), 80);
    }
  }

  async function start() {
    if (busy) return;
    const agent = activeAgent();
    if (!agentsLoaded || !agent) {
      failed = "noAgents";
      sync();
      return;
    }
    const folder = Launch.folder;
    if (!folder) {
      void chooseFolder();
      return;
    }
    const planOnly = supportsPlanOnly(agent) && Launch.planOnly;
    busy = true;
    const result = await Bridge.launchSession(
      folder,
      input.value,
      agent,
      planOnly,
    );
    busy = false;
    if (!result.ok) {
      failed = result.error ?? "terminalStartFailed";
      Sound.play("error");
      sync();
      return;
    }
    input.value = "";
    failed = null;
    actions.holdOpen(false);
    actions.launched();
  }

  agentBtn.addEventListener("click", () => {
    actions.blip();
    setMenu(menuKind === "agents" ? null : "agents");
  });
  projectBtn.addEventListener("click", () => {
    actions.blip();
    void chooseFolder();
  });
  recentBtn.addEventListener("click", () => {
    actions.blip();
    setMenu(menuKind === "projects" ? null : "projects");
  });
  planOnlyBtn.addEventListener("click", () => {
    const agent = activeAgent();
    if (!agent || !supportsPlanOnly(agent)) return;
    actions.blip();
    Launch.setPlanOnly(!Launch.planOnly);
    failed = null;
    sync();
  });
  send.addEventListener("click", () => void start());
  configureBtn.addEventListener("click", () => {
    actions.blip();
    void Bridge.openSettingsWindow("agents");
  });
  card.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Escape" && menuKind) {
      e.preventDefault();
      setMenu(null, { restoreFocus: true });
      e.stopPropagation();
    }
  });
  input.addEventListener("input", () =>
    actions.holdOpen(input.value.trim().length > 0),
  );
  input.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Escape" && menuKind) {
      e.preventDefault();
      setMenu(null, { restoreFocus: true });
      e.stopPropagation();
      return;
    }
    if (key === "Escape" || key === "Tab") {
      return;
    }
    if (key === "Enter") {
      e.preventDefault();
      void start();
    }
    e.stopPropagation(); // Escape closes the island, not the card
  });

  function sync() {
    const folder = Launch.folder;
    const agent = activeAgent();
    const planSupported = agent != null && supportsPlanOnly(agent);
    if (agent != null && !planSupported && Launch.planOnly) {
      Launch.setPlanOnly(false);
    }
    const planActive = planSupported && Launch.planOnly;
    projectLabel.textContent = folder
      ? projectName(folder)
      : t("Choose a project");
    projectBtn.title = folder ?? "";
    recentBtn.classList.toggle("open", menuKind === "projects");
    agentLabel.textContent = agent ? agentName(agent) : t("Select an agent");
    agentBtn.disabled = !agentsLoaded || availableAgents.length === 0;
    agentBtn.classList.toggle("open", menuKind === "agents");
    planOnlyBtn.disabled = !agentsLoaded || !planSupported;
    planOnlyBtn.setAttribute("aria-pressed", String(planActive));
    planOnlyBtn.classList.toggle("on", planActive);
    planOnlyBtn.title =
      agent === "hermes"
        ? "O Hermes não tem modo só planejar."
        : "Inicia o agente em modo somente leitura para revisar o plano antes de editar arquivos.";
    send.disabled = folder == null || !agentsLoaded || agent == null || busy;
    const message =
      failed === "noAgents"
        ? t("No supported agent CLI is installed.")
        : failed === "agentUnavailable"
          ? t("This agent CLI is no longer available.")
          : failed === "planOnlyUnsupported"
            ? "Este agente não suporta o modo só planejar."
            : failed === "synthetic"
              ? t("Synthetic mode: no agent process will run.")
              : failed
                ? t("Couldn't open the terminal in this folder.")
                : agentsLoaded && availableAgents.length === 0
                  ? t("No supported agent CLI is installed.")
                  : agentsLoaded
                    ? planActive
                      ? "Modo só planejar: o agente propõe o plano antes de alterar arquivos."
                      : t(
                          "Opens your terminal in the project with the selected agent.",
                        )
                    : "";
    hint.textContent = message;
    hint.classList.toggle("is-failed", failed !== null);
    const missingCli =
      failed === "noAgents" || (agentsLoaded && availableAgents.length === 0);
    configureBtn.hidden = !missingCli;
    if (recents) drawRecents();
  }

  function drawRecents() {
    if (!recents) return;
    clear(recents);
    const list = Launch.projects.slice(0, 8);
    if (list.length === 0) return;
    recents.append(
      h("span", { class: "launch-recents-label", text: "Recentes" }),
    );
    for (const path of list) {
      const on = path === Launch.folder;
      const chip = h(
        "button",
        {
          class: on ? "launch-chip on" : "launch-chip",
          title: path,
          "aria-pressed": String(on),
        },
        svg(ICONS.folder, 10),
        h("span", { text: projectName(path) }),
      );
      chip.addEventListener("click", () => {
        Launch.choose(path);
        failed = null;
        Sound.play("blip");
        sync();
      });
      recents.append(chip);
    }
  }

  function agentName(agent: LaunchAgent): string {
    return {
      claude: "Claude Code",
      codex: "Codex",
      antigravity: "Antigravity",
      hermes: "Hermes",
    }[agent];
  }

  async function refreshAgents() {
    if (agentsLoading) return;
    agentsLoading = true;
    const statuses = await Bridge.launchAgents();
    availableAgents = statuses
      .filter((status) => status.available)
      .map((status) => status.agent);
    agentsLoaded = true;
    agentsLoading = false;
    failed = availableAgents.length === 0 ? "noAgents" : null;
    sync();
  }

  void refreshAgents();

  return {
    el,
    sync,
    closeMenu() {
      if (!menuKind) return false;
      setMenu(null);
      return true;
    },
    // The island calls it each time the card comes up: a fresh hint, the
    // field and not the menu.
    focus() {
      failed = null;
      if (menuKind) {
        setMenu(null);
      }
      void refreshAgents();
      sync();
      input.focus();
    },
  };
}
