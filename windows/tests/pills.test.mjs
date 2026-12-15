// The pill catalog (src/core/pills.ts) and the declared pills in the app state.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MAIN_PILL,
  MAX_DECLARED,
  PILL_CATALOG,
  PILL_CATEGORIES,
  availablePills,
  chooseMainPill,
  isComingSoon,
  isHookPill,
  mainPillChoices,
  orderPills,
  pillDefinition,
  requiredKeys,
  sanitizeDeclared,
  sessionSubtitle,
  toggleDeclared,
} from "../src/core/pills.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";
import { installFakeDom } from "./fakedom.mjs";
import { renderIntegrationCard } from "../src/views/integrations.ts";

installFakeDom();

// ── The catalog itself ────────────────────────────────────────────────────────

test("the catalog holds the Mac's pills with the Claude Code label for Windows and Linux", () => {
  // Copied from NotchBuddy/Sources/CoucouKit/PillCatalog.swift: an ID is a
  // contract value, and a colour or subtitle that drifts is a visible bug.
  // Windows and Linux name the Claude Code integration after the agent.
  const mac = [
    [
      "integration_claude",
      "Claude Code",
      "#F5F6F8",
      "workspace",
      "Integration",
    ],
    ["agent_cursor", "Cursor", "#C0C4CC", "workspace", "Integration"],
    ["agent_antigravity", "Antigravity", "#E879F9", "workspace", "Integration"],
    ["agent_codex", "Codex", "#2DD4BF", "workspace", "Integration"],
    ["agent_gemini", "Gemini CLI", "#8AB4F8", "agent", "Agent"],
    ["agent_copilot", "Copilot CLI", "#818CF8", "agent", "Agent"],
    ["agent_muse", "Muse Code", "#38BDF8", "agent", "Agent"],
    ["agent_opencode", "OpenCode", "#4ADE80", "agent", "Agent"],
    ["agent_amp", "Amp", "#F59E0B", "agent", "Agent"],
    ["agent_hermes", "Hermes", "#C084FC", "agent", "Agent"],
    ["agent_claude-desktop", "Claude Desktop", "#D97757", "agent", "Agent"],
    ["ai_anthropic", "Anthropic", "#E07950", "ai", "Chat"],
    ["ai_google", "Google AI", "#4285F4", "ai", "Chat"],
    ["ai_openai", "OpenAI", "#10A37F", "ai", "Chat"],
    ["ai_ollama", "Ollama", "#FACC15", "ai", "Chat"],
    ["ai_lmstudio", "LM Studio", "#A3E635", "ai", "Chat"],
    ["integration_resend", "Resend", "#22C55E", "service", "Integration"],
    ["integration_n8n", "n8n", "#F29B38", "service", "Integration"],
    ["integration_vercel", "Vercel", "#7C5CFF", "service", "Integration"],
    ["integration_github", "GitHub", "#F4505E", "service", "Integration"],
    ["integration_notion", "Notion", "#8C8C8C", "service", "Integration"],
    ["integration_calcom", "Cal.com", "#C9956A", "service", "Integration"],
    ["integration_stripe", "Stripe", "#0570DE", "service", "Integration"],
    ["integration_music", "Apple Music", "#FA2D48", "service", "Integration"],
    ["integration_spotify", "Spotify", "#1DB954", "service", "Integration"],
    [
      "integration_youtubemusic",
      "YouTube Music",
      "#FF0033",
      "service",
      "Integration",
    ],
    ["integration_mail", "Mail", "#2F8CFF", "service", "Integration"],
    ["integration_whatsapp", "WhatsApp", "#25D366", "service", "Integration"],
    [
      "integration_coucoudoro",
      "Coucoudoro",
      "#0EA5E9",
      "service",
      "Integration",
    ],
  ];
  assert.deepEqual(
    PILL_CATALOG.filter(
      (p) =>
        ![
          "integration_git",
          "integration_gitlab",
          "integration_gitea",
          "agent_orca",
          "integration_player",
          "integration_avisos_windows",
        ].includes(p.id),
    ).map((p) => [p.id, p.name, p.color, p.category, p.subtitle]),
    mac,
  );
  assert.deepEqual(
    PILL_CATEGORIES.map((c) => c.title),
    ["Where you code", "Agents", "AI for the chat", "Services"],
  );
});

test("Avisos do Windows is a Windows-only service pill with nothing to set up in the catalog", () => {
  const def = pillDefinition("integration_avisos_windows");
  assert.deepEqual(
    [def.name, def.category, def.support, def.connect.kind],
    ["Avisos do Windows", "service", "windows", "none"],
  );
  assert.ok(
    availablePills("windows").some(
      (p) => p.id === "integration_avisos_windows",
    ),
  );
});

test("GitLab is a supported service integration", () => {
  const def = pillDefinition("integration_gitlab");
  assert.deepEqual(
    [def.name, def.color, def.category, def.support],
    ["GitLab", "#FC6D26", "service", "yes"],
  );
  assert.ok(!isComingSoon("integration_gitlab"));
});

test("Gitea is an available service pill", () => {
  assert.deepEqual(pillDefinition("integration_gitea"), {
    id: "integration_gitea",
    name: "Gitea",
    color: "#609926",
    category: "service",
    subtitle: "Integration",
    source: "n8n",
    support: "yes",
    connect: { kind: "keys", keys: ["gitea-token", "gitea-url"] },
  });
});

test("n8n and Gitea require both API credential and instance URL", () => {
  assert.deepEqual(pillDefinition("integration_n8n").connect, {
    kind: "keys",
    keys: ["n8n-api-key", "n8n-url"],
  });
  assert.deepEqual(requiredKeys(pillDefinition("integration_n8n").connect), [
    "n8n-api-key",
    "n8n-url",
  ]);
  assert.deepEqual(requiredKeys(pillDefinition("integration_gitea").connect), [
    "gitea-token",
    "gitea-url",
  ]);
  assert.deepEqual(requiredKeys(pillDefinition("integration_stripe").connect), [
    "stripe-api-key",
  ]);
  assert.deepEqual(
    requiredKeys(pillDefinition("integration_spotify").connect),
    [],
  );
});

test("the local Git pill has a stable Windows-only service ID", () => {
  const def = pillDefinition("integration_git");
  assert.deepEqual(
    [def.name, def.category, def.support, def.source, def.connect.kind],
    ["Git", "service", "windows", "n8n", "none"],
  );
  assert.ok(availablePills("windows").some((p) => p.id === "integration_git"));
});

test("the shipped pills keep their IDs, colours and sources with current display names", () => {
  const shipped = [
    ["integration_claude", "Claude Code", "#F5F6F8", "claudeCode", "yes"],
    ["integration_resend", "Resend", "#22C55E", "n8n", "yes"],
    ["integration_n8n", "n8n", "#F29B38", "n8n", "no"],
    ["integration_vercel", "Vercel", "#7C5CFF", "n8n", "yes"],
    ["integration_github", "GitHub", "#F4505E", "n8n", "yes"],
    ["integration_notion", "Notion", "#8C8C8C", "n8n", "yes"],
    ["integration_calcom", "Cal.com", "#C9956A", "n8n", "yes"],
    ["integration_stripe", "Stripe", "#0570DE", "n8n", "yes"],
  ];
  for (const [id, name, color, source, support] of shipped) {
    const def = pillDefinition(id);
    assert.deepEqual(
      [def.id, def.name, def.color, def.source],
      [id, name, color, source],
    );
    assert.equal(def.support, support);
  }
});

test("IDs are unique", () => {
  const ids = PILL_CATALOG.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("this build leaves out what only macOS has", () => {
  const windows = availablePills("windows").map((p) => p.id);
  for (const id of ["integration_music", "integration_n8n"]) {
    assert.ok(!windows.includes(id), id);
  }
  // Their plugins are written from Settings → Agents, and the chat talks to
  // every provider (port/chat-providers).
  for (const id of [
    "agent_opencode",
    "agent_amp",
    "agent_hermes",
    "ai_google",
    "ai_openai",
    "ai_ollama",
    "ai_lmstudio",
  ]) {
    assert.ok(windows.includes(id), id);
  }
  assert.ok(windows.includes("agent_claude-desktop"));
  assert.ok(windows.includes("integration_mail"));
  assert.ok(windows.includes("integration_youtubemusic"));
  assert.ok(windows.includes("integration_player"));
  assert.ok(windows.includes("integration_spotify"));
});

test("Spotify: a service with nothing to set up", () => {
  const def = pillDefinition("integration_spotify");
  assert.equal(def.support, "yes");
  assert.deepEqual(def.connect, { kind: "none" });
  assert.equal(def.category, "service");
  assert.ok(!isComingSoon("integration_spotify"));
  assert.ok(!isHookPill("integration_spotify"));
  assert.ok(
    !mainPillChoices("windows").some((p) => p.id === "integration_spotify"),
  );
});

test("Spotify and Claude Desktop can be declared", () => {
  const d = {
    mainPill: "integration_claude",
    activeIntegrations: [
      "integration_spotify",
      "integration_vercel",
      "integration_n8n",
    ],
  };
  assert.deepEqual(sanitizeDeclared(d, "windows").activeIntegrations, [
    "integration_spotify",
    "integration_vercel",
  ]);
  const empty = { mainPill: "integration_claude", activeIntegrations: [] };
  assert.deepEqual(toggleDeclared(empty, "integration_spotify", "windows"), [
    "integration_spotify",
  ]);
  assert.deepEqual(toggleDeclared(empty, "agent_claude-desktop", "windows"), [
    "agent_claude-desktop",
  ]);
});

test("no chat provider that works here says Coming soon", () => {
  for (const id of [
    "ai_anthropic",
    "ai_google",
    "ai_openai",
    "ai_ollama",
    "ai_lmstudio",
  ]) {
    assert.ok(!isComingSoon(id), id);
  }
  // The local servers are connected through Settings → Local models, not a key.
  assert.deepEqual(pillDefinition("ai_ollama").connect, {
    kind: "server",
    field: "ollamaUrl",
  });
  assert.deepEqual(pillDefinition("ai_lmstudio").connect, {
    kind: "server",
    field: "lmstudioUrl",
  });
  assert.equal(pillDefinition("ai_google").connect.key, "google-api-key");
});

test("the main pill is a workspace tool that works here", () => {
  assert.deepEqual(
    mainPillChoices("windows").map((p) => p.id),
    ["agent_claude-desktop", "agent_orca", "agent_antigravity", "agent_codex"],
  );
  assert.equal(DEFAULT_MAIN_PILL, "agent_claude-desktop");
});

test("hook-driven pills are the workspace tools and the agents with hooks", () => {
  for (const id of [
    "integration_claude",
    "agent_cursor",
    "agent_codex",
    "agent_gemini",
    "agent_copilot",
    "agent_muse",
    "agent_antigravity",
    "agent_opencode",
    "agent_amp",
    "agent_hermes",
  ]) {
    assert.ok(isHookPill(id), id);
  }
  for (const id of [
    "agent_claude-desktop",
    "ai_anthropic",
    "integration_stripe",
    "agent_unknown",
  ]) {
    assert.ok(!isHookPill(id), id);
  }
});

test("a live session names its tool next to the project", () => {
  assert.equal(sessionSubtitle("integration_claude"), "Claude Code");
  assert.equal(sessionSubtitle("agent_cursor"), "Cursor");
  assert.equal(sessionSubtitle("agent_claude-desktop"), "Claude Desktop");
  assert.equal(sessionSubtitle("agent_gemini"), "Agent");
  assert.equal(sessionSubtitle("agent_whatever"), "Agent");
});

// ── Declaring pills ──────────────────────────────────────────────────────────

test("a declaration from an older or edited settings file is made usable", () => {
  assert.deepEqual(
    sanitizeDeclared(
      {
        mainPill: "integration_stripe",
        activeIntegrations: ["integration_claude", "x"],
      },
      "windows",
    ),
    {
      mainPill: "agent_claude-desktop",
      activeIntegrations: ["integration_claude"],
    },
  );
  assert.deepEqual(
    sanitizeDeclared(
      {
        mainPill: "agent_orca",
        activeIntegrations: [
          "agent_orca",
          "integration_vercel",
          "integration_vercel",
          "integration_n8n",
          "integration_music",
        ],
      },
      "windows",
    ),
    { mainPill: "agent_orca", activeIntegrations: ["integration_vercel"] },
  );
  // No mainPill at all: a settings.json from before this version.
  assert.deepEqual(
    sanitizeDeclared({ activeIntegrations: ["integration_github"] }, "windows"),
    {
      mainPill: "agent_claude-desktop",
      activeIntegrations: ["integration_github"],
    },
  );
  // Claude Code and Cursor are no longer main-tool choices: an old setting falls back to the default.
  for (const old of ["integration_claude", "agent_cursor"]) {
    assert.equal(
      sanitizeDeclared({ mainPill: old, activeIntegrations: [] }, "windows")
        .mainPill,
      "agent_claude-desktop",
    );
  }
});

test("up to six pills next to the main one, never the main one itself", () => {
  const d = {
    mainPill: "agent_claude-desktop",
    activeIntegrations: [
      "integration_resend",
      "integration_github",
      "integration_stripe",
    ],
  };
  assert.equal(MAX_DECLARED, 6);
  const full = [
    "agent_gemini",
    "integration_notion",
    "integration_vercel",
  ].reduce(
    (list, id) =>
      toggleDeclared({ ...d, activeIntegrations: list }, id, "windows"),
    d.activeIntegrations,
  );
  assert.equal(full.length, MAX_DECLARED);
  assert.equal(
    toggleDeclared(
      { ...d, activeIntegrations: full },
      "ai_anthropic",
      "windows",
    ),
    null,
  );
  assert.equal(toggleDeclared(d, "agent_claude-desktop", "windows"), null);
  assert.equal(toggleDeclared(d, "integration_music", "windows"), null);
  assert.equal(toggleDeclared(d, "integration_n8n", "windows"), null);
  assert.ok(
    toggleDeclared(d, "integration_claude", "windows").includes(
      "integration_claude",
    ),
  );
  assert.deepEqual(toggleDeclared(d, "integration_github", "windows"), [
    "integration_resend",
    "integration_stripe",
  ]);
  // Every chat provider can be declared now that the chat talks to it.
  assert.ok(toggleDeclared(d, "ai_google", "windows").includes("ai_google"));
  assert.ok(toggleDeclared(d, "ai_ollama", "windows").includes("ai_ollama"));
});

test("picking a main pill takes it out of the declared ones, and only workspace tools qualify", () => {
  const d = {
    mainPill: "agent_claude-desktop",
    activeIntegrations: ["agent_orca", "integration_vercel"],
  };
  assert.deepEqual(chooseMainPill(d, "agent_orca", "windows"), {
    mainPill: "agent_orca",
    activeIntegrations: ["integration_vercel"],
  });
  assert.equal(chooseMainPill(d, "agent_cursor", "windows"), null);
  assert.equal(chooseMainPill(d, "integration_claude", "windows"), null);
  assert.equal(chooseMainPill(d, "integration_n8n", "windows"), null);
  assert.equal(chooseMainPill(d, "agent_gemini", "windows"), null);
});

test("pills are ordered main first, then other agents, then the catalog's order", () => {
  const ids = (list) => list.map((t) => t.id);
  const tasks = [
    "integration_stripe",
    "agent_mine",
    "integration_n8n",
    "agent_cursor",
    "integration_claude",
    "agent_gemini",
  ].map((id) => ({ id }));
  assert.deepEqual(ids(orderPills(tasks, "integration_claude")), [
    "integration_claude",
    "agent_mine",
    "agent_cursor",
    "agent_gemini",
    "integration_n8n",
    "integration_stripe",
  ]);
  assert.deepEqual(ids(orderPills(tasks, "agent_cursor")).slice(0, 3), [
    "agent_cursor",
    "agent_mine",
    "integration_claude",
  ]);
});

// ── In the app state ─────────────────────────────────────────────────────────

beforeEach(() => {
  State.tasks = [];
  State.focusId = null;
  State.lastWorkspaceSessionCwd = null;
  State.os = "windows";
  State.settings = { ...DEFAULT_SETTINGS };
});

const ids = () => State.tasks.map((t) => t.id);

test("the main pill always loads, the declared ones join it, and focus starts on it", () => {
  State.settings.mainPill = "agent_orca";
  State.settings.activeIntegrations = ["integration_github", "agent_gemini"];
  State.loadIntegrationTasks();
  assert.deepEqual(ids(), ["agent_orca", "agent_gemini", "integration_github"]);
  assert.equal(State.focusId, "agent_orca");
  assert.equal(State.tasks[1].name, "Gemini CLI");
  assert.equal(State.tasks[1].color, "#8AB4F8");
});

test("an old settings file gets Claude Desktop as its main pill and keeps its integrations", () => {
  State.settings = { ...DEFAULT_SETTINGS, mainPill: undefined };
  State.loadIntegrationTasks();
  assert.deepEqual(ids(), [
    "agent_claude-desktop",
    "integration_resend",
    "integration_vercel",
    "integration_github",
  ]);
  assert.equal(State.settings.mainPill, "agent_claude-desktop");
  assert.equal(State.tasks[0].name, "Claude Desktop");
});

test("switching the main pill frees its slot and the old main pill goes when idle", () => {
  State.loadIntegrationTasks();
  State.settings.mainPill = "agent_codex";
  State.loadIntegrationTasks();
  assert.equal(ids()[0], "agent_codex");
  assert.ok(!ids().includes("agent_claude-desktop"));
  assert.equal(State.focusId, "agent_codex");
});

test("a pill in the middle of a session stays until the session ends", () => {
  State.loadIntegrationTasks();
  State.tasks[0].state = "working";
  State.settings.mainPill = "agent_orca";
  State.loadIntegrationTasks();
  assert.ok(ids().includes("agent_claude-desktop"));
  State.removeTask("agent_claude-desktop");
  assert.ok(!ids().includes("agent_claude-desktop"));
});

test("the end of a session puts a kept pill back as it was, and removes any other", () => {
  State.settings.activeIntegrations = ["agent_gemini"];
  State.loadIntegrationTasks();
  const gemini = State.tasks.find((t) => t.id === "agent_gemini");
  Object.assign(gemini, {
    name: "proj",
    state: "finished",
    steps: ["a"],
    pillBadge: "finished",
  });
  State.removeTask("agent_gemini");
  assert.deepEqual(
    [gemini.name, gemini.state, gemini.steps, gemini.pillBadge],
    ["Gemini CLI", "idle", [], null],
  );
  State.upsertExternalAgent("agent_mine", "mine", "#22C55E");
  State.setFocus("agent_mine");
  State.removeTask("agent_mine");
  assert.ok(!ids().includes("agent_mine"));
  assert.equal(State.focusId, "agent_claude-desktop");
});

test("a declared Claude Code pill takes the session's name and folder", () => {
  State.settings.mainPill = "agent_codex";
  State.settings.activeIntegrations = ["integration_claude"];
  State.loadIntegrationTasks();
  const t = State.upsertWorkspacePill("integration_claude", "proj", "/p");
  assert.equal(ids()[1], "integration_claude");
  assert.equal(t.name, "proj");
  assert.equal(t.sessionCwd, "/p");
  assert.equal(State.upsertWorkspacePill("not_a_pill", "x", ""), null);
});

test("the Git pill follows the last focused workspace project across service focus", () => {
  State.settings.activeIntegrations = [
    "integration_git",
    "integration_github",
    "integration_claude",
  ];
  State.loadIntegrationTasks();

  State.upsertWorkspacePill(
    "integration_claude",
    "project one",
    "C:/projects/one",
  );
  State.setFocus("integration_claude");
  State.setFocus("integration_git");
  assert.equal(State.lastWorkspaceSessionCwd, "C:/projects/one");

  State.upsertWorkspacePill("agent_codex", "project two", "C:/projects/two");
  State.setFocus("agent_codex");
  State.setFocus("integration_github");
  assert.equal(State.lastWorkspaceSessionCwd, "C:/projects/two");
  State.setFocus("integration_git");
  assert.equal(State.lastWorkspaceSessionCwd, "C:/projects/two");
});

test("toggling declares up to six pills and never the main one", () => {
  State.settings.activeIntegrations = [];
  State.loadIntegrationTasks();
  for (const id of [
    "integration_resend",
    "agent_gemini",
    "ai_anthropic",
    "integration_stripe",
    "integration_github",
    "integration_notion",
    "integration_vercel",
  ]) {
    State.toggleIntegration(id);
  }
  assert.deepEqual(State.settings.activeIntegrations, [
    "integration_resend",
    "agent_gemini",
    "ai_anthropic",
    "integration_stripe",
    "integration_github",
    "integration_notion",
  ]);
  State.toggleIntegration("agent_claude-desktop");
  assert.ok(ids().includes("agent_claude-desktop"));
  State.setFocus("agent_gemini");
  State.toggleIntegration("agent_gemini");
  assert.ok(!ids().includes("agent_gemini"));
  assert.equal(State.focusId, "agent_claude-desktop");
});

test("Claude Desktop and Orca are main-tool choices; Claude Code and Cursor are not", () => {
  const names = mainPillChoices("windows").map((p) => p.name);
  assert.deepEqual(names, ["Claude Desktop", "Orca", "Antigravity", "Codex"]);
});

test("the Claude Code idle card keeps the agent title when the task has a project name", () => {
  State.settings.activeIntegrations = ["integration_claude"];
  State.loadIntegrationTasks();
  const task = State.upsertWorkspacePill(
    "integration_claude",
    "my-project",
    "/p",
  );
  const card = renderIntegrationCard(task, { openSettings() {} });
  assert.ok(card.textContent.includes("Claude Code"));
  assert.ok(!card.textContent.includes("my-project"));
  assert.ok(card.textContent.includes("Open Visual Studio Code"));
});
