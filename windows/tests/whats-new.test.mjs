// What's new after an update and the blue Mochi while one waits
// (src/whats-new/whats-new.ts): which entry, when the card shows, what it
// counts, and when Mochi is blue.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NO_UPDATE } from "../src/core/update.ts";
import { BotEngine } from "../src/lumen/compass-engine.ts";
import { WHATS_NEW_ICONS } from "../src/whats-new/icons.ts";
import {
  COFFEE_URL,
  ICON_NAMES,
  LATER_MS,
  compareVersions,
  decideOnLaunch,
  iconName,
  localized,
  releaseFor,
  releasePage,
  showsUpdateHint,
  soFar,
  updateWaiting,
  usedBefore,
} from "../src/whats-new/whats-new.ts";

const LUMEN_FILE = JSON.parse(
  readFileSync(
    new URL("../src/whats-new/lumen-whats-new.json", import.meta.url),
    "utf8",
  ),
);
const PKG = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

test("versions compare as numbers", () => {
  assert.equal(compareVersions("0.10.0", "0.9.3"), 1);
  assert.equal(compareVersions("0.5.1", "0.5"), 1);
  assert.equal(compareVersions("0.5", "0.5.0"), 0);
  assert.equal(compareVersions("0.5.0", "0.5.1"), -1);
  assert.equal(compareVersions("1.0.0", "0.99.99"), 1);
});

test("the entry of exactly the running version", () => {
  const file = {
    releases: [
      {
        version: "0.6.0",
        items: [{ icon: "bell", title: { en: "A" }, detail: { en: "a" } }],
      },
      { version: "0.5.9", items: [] },
    ],
  };
  assert.equal(releaseFor(file, "0.6.0")?.version, "0.6.0");
  assert.equal(releaseFor(file, "0.6"), file.releases[0], "0.6 is 0.6.0");
  assert.equal(
    releaseFor(file, "0.5.9"),
    null,
    "an entry without items is no card",
  );
  assert.equal(releaseFor(file, "0.7.0"), null);
  assert.equal(releaseFor(null, "0.6.0"), null);
  assert.equal(releaseFor({}, "0.6.0"), null);
});

test("Lumen's version has a pt-BR release entry", () => {
  const release = releaseFor(LUMEN_FILE, PKG.version);
  assert.ok(release, `lumen-whats-new.json has no entry for ${PKG.version}`);
  for (const item of release.items) {
    assert.ok(ICON_NAMES.includes(item.icon), item.icon);
    assert.ok(item.title["pt-BR"]?.trim(), `${item.icon} title pt-BR`);
    assert.ok(item.detail["pt-BR"]?.trim(), `${item.icon} detail pt-BR`);
    assert.deepEqual(Object.keys(item.title), ["pt-BR"]);
    assert.deepEqual(Object.keys(item.detail), ["pt-BR"]);
  }
});

test("every icon name has its drawing", () => {
  for (const name of ICON_NAMES) assert.ok(WHATS_NEW_ICONS[name], name);
  assert.equal(iconName("bell"), "bell");
  assert.equal(
    iconName("rocket"),
    "sparkles",
    "an unknown icon draws the sparkles",
  );
});

test("the user's language, else English, else pt-BR, else first non-empty locale", () => {
  assert.equal(localized({ en: "Hello", fr: "Bonjour" }, "fr"), "Bonjour");
  assert.equal(localized({ en: "Hello", fr: " " }, "fr"), "Hello");
  assert.equal(localized({ en: "Hello" }, "tr"), "Hello");
  assert.equal(localized({ "pt-BR": "Olá" }, "en"), "Olá");
  assert.equal(localized({ en: "   ", "pt-BR": "Olá" }, "fr"), "Olá");
  assert.equal(
    localized({ en: "  ", "pt-BR": "\t\n", es: "Hola", de: "Hallo" }, "ja"),
    "Hola",
  );
  assert.equal(localized({ de: "   ", ja: "こんにちは" }, "en"), "こんにちは");
  assert.equal(localized({ en: "   ", "pt-BR": "\n" }, "fr"), "");
  assert.equal(localized({}, "fr"), "");
  assert.equal(localized(null, "fr"), "");
});

test("lumen-whats-new.json entries resolve to readable pt-BR text for non-Portuguese locales", () => {
  assert.ok(LUMEN_FILE.releases.length > 0);
  for (const release of LUMEN_FILE.releases) {
    for (const item of release.items) {
      assert.equal(localized(item.title, "en"), item.title["pt-BR"]);
      assert.equal(localized(item.detail, "en"), item.detail["pt-BR"]);
      assert.equal(localized(item.title, "ja"), item.title["pt-BR"]);
      assert.equal(localized(item.detail, "ja"), item.detail["pt-BR"]);
      assert.ok(localized(item.title, "en").trim().length > 0);
      assert.ok(localized(item.detail, "en").trim().length > 0);
    }
  }
});

test("at launch: an update shows the card once, a first install never", () => {
  const base = { current: "0.5.2", usedBefore: true, hasEntry: true };
  assert.deepEqual(decideOnLaunch({ ...base, lastSeen: "0.5.1" }), {
    show: true,
    record: true,
  });
  assert.deepEqual(
    decideOnLaunch({ ...base, lastSeen: "0.5.2" }),
    { show: false, record: false },
    "same version: nothing",
  );
  assert.deepEqual(
    decideOnLaunch({ ...base, lastSeen: "0.6.0" }),
    { show: false, record: true },
    "an older build: remember, say nothing",
  );
  assert.deepEqual(
    decideOnLaunch({ ...base, lastSeen: "0.5.1", hasEntry: false }),
    { show: false, record: true },
    "no entry: no card",
  );
  // Coming from 0.5.1, which stored no version.
  assert.deepEqual(decideOnLaunch({ ...base, lastSeen: null }), {
    show: true,
    record: true,
  });
  assert.deepEqual(
    decideOnLaunch({ ...base, lastSeen: null, usedBefore: false }),
    { show: false, record: true },
    "a first install",
  );
  assert.deepEqual(decideOnLaunch({ ...base, current: "", lastSeen: null }), {
    show: false,
    record: false,
  });
});

test("signs of an earlier install", () => {
  const empty = { turns: [], decisions: [], prefs: {} };
  assert.equal(
    usedBefore({ consent: null, history: empty, dictations: 0, notes: 0 }),
    false,
  );
  assert.equal(
    usedBefore({ consent: null, history: null, dictations: 0, notes: 0 }),
    false,
  );
  assert.equal(
    usedBefore({ consent: false, history: empty, dictations: 0, notes: 0 }),
    true,
    "the update question was answered",
  );
  assert.equal(
    usedBefore({
      consent: null,
      history: {
        ...empty,
        decisions: [{ agent: "a", date: 1, decision: "allow" }],
      },
      dictations: 0,
      notes: 0,
    }),
    true,
  );
  assert.equal(
    usedBefore({ consent: null, history: empty, dictations: 2, notes: 0 }),
    true,
  );
  assert.equal(
    usedBefore({ consent: null, history: empty, dictations: 0, notes: 1 }),
    true,
  );
});

test("your Coucou so far: every kept number, zeros left out", () => {
  const turn = (start, end, linesAdded) => ({
    agent: "claude-code",
    project: "p",
    start,
    end,
    filesChanged: 1,
    linesAdded,
    linesRemoved: 3,
    commandsRun: 0,
    questions: 0,
  });
  const history = {
    // Two turns overlap: their time counts once (10 min + 20 min - 5 min overlap = 25 min).
    turns: [turn(0, 600, 40), turn(300, 1500, 60)],
    decisions: [
      { agent: "claude-code", date: 1, decision: "allow" },
      { agent: "claude-code", date: 2, decision: "always" },
      { agent: "claude-code", date: 3, decision: "deny" },
      { agent: "claude-code", date: 4, decision: "ask" },
    ],
    prefs: {},
  };
  const stats = soFar({
    history,
    flow: { words: 1234.7, minutesSaved: 18.2, dictations: 9 },
    calls: 2,
  });
  assert.deepEqual(stats, [
    { kind: "agentSessions", value: 2 },
    { kind: "agentTime", value: 25 },
    { kind: "linesAdded", value: 100 },
    { kind: "approvals", value: 3 },
    { kind: "words", value: 1234 },
    { kind: "saved", value: 18 },
    { kind: "calls", value: 2 },
  ]);
  assert.deepEqual(
    soFar({ history: null, flow: null, calls: 0 }),
    [],
    "a quiet install: nothing to count",
  );
  assert.deepEqual(
    soFar({
      history: null,
      flow: { words: 50, minutesSaved: 0, dictations: 3 },
      calls: Number.NaN,
    }),
    [{ kind: "words", value: 50 }],
  );
});

const out = (version = "0.6.0") => ({
  ...NO_UPDATE,
  consent: true,
  current: "0.5.2",
  latest: {
    version,
    headline: null,
    pageUrl: "https://github.com/Louis-CFM/coucou/releases/tag/windows-v0.6.0",
  },
});

test("Mochi is blue while a version waits", () => {
  const now = 1_800_000_000_000;
  assert.equal(updateWaiting(out(), null, now), true);
  assert.equal(
    updateWaiting({ ...out(), consent: null }, null, now),
    false,
    "never before the user said yes",
  );
  assert.equal(updateWaiting({ ...out(), consent: false }, null, now), false);
  assert.equal(
    updateWaiting({ ...out(), latest: null }, null, now),
    false,
    "up to date",
  );
  for (const phase of [
    { kind: "downloading", fraction: 0.3 },
    { kind: "verifying" },
    { kind: "installing" },
    { kind: "error", message: "x" },
  ]) {
    assert.equal(
      updateWaiting({ ...out(), phase }, null, now),
      false,
      phase.kind,
    );
  }
  assert.equal(
    updateWaiting(out(), { version: "0.6.0", at: now - 3600_000 }, now),
    false,
    "Later an hour ago",
  );
  assert.equal(
    updateWaiting(out(), { version: "0.6.0", at: now - LATER_MS - 1 }, now),
    true,
    "Later yesterday: blue again",
  );
  assert.equal(
    updateWaiting(out(), { version: "0.5.9", at: now - 60_000 }, now),
    true,
    "Later on another version",
  );
  assert.equal(
    updateWaiting(out(), { version: "0.6.0", at: now + 3600_000 }, now),
    true,
    "a clock that went back",
  );
});

test("the engine wears the arrow badge only over an idle or sleeping Mochi", () => {
  const engine = new BotEngine();
  engine.setUpdateHint([0.231, 0.51, 0.965]);
  assert.equal(engine.showsUpdateHint, true);
  engine.setState("working");
  assert.equal(engine.showsUpdateHint, false, "work in progress comes first");
  engine.setState("sleeping");
  assert.equal(engine.showsUpdateHint, true);
  engine.setUpdateHint(null);
  assert.equal(engine.showsUpdateHint, false);
});

test("the blue only when Mochi has nothing else to say", () => {
  assert.equal(showsUpdateHint(true, "idle", false), true);
  assert.equal(showsUpdateHint(true, "sleeping", false), true);
  assert.equal(showsUpdateHint(true, "working", false), false);
  assert.equal(showsUpdateHint(true, "approval", false), false);
  assert.equal(
    showsUpdateHint(true, "idle", true),
    false,
    "a waiting permission comes first",
  );
  assert.equal(showsUpdateHint(false, "idle", false), false);
});

test("All changes and the coffee", () => {
  assert.equal(
    releasePage("windows", "0.5.2"),
    "https://github.com/Louis-CFM/coucou/releases/tag/windows-v0.5.2",
  );
  assert.equal(
    releasePage("windows", "0.7.0", true),
    "https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.0",
  );
  assert.equal(
    releasePage("windows", "0.7.1", true),
    "https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.1",
  );
  assert.equal(
    releasePage("windows", "0.7.2", true),
    "https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.2",
  );
  const site = readFileSync(
    new URL("../../docs/index.html", import.meta.url),
    "utf8",
  );
  assert.ok(site.includes(COFFEE_URL), "the same link as the Coucou page");
});

test("WhatsNewController.launch invokes notes_list instead of notes_state", async (t) => {
  const { internals } = await import("./tauri.mjs");
  const { Updates } = await import("../src/island/update.ts");
  const { WhatsNew } = await import("../src/whats-new/controller.ts");
  const originalInvoke = internals.invoke;
  const invoked = [];

  const prevStatus = Updates.status;
  const prevStorage = window.localStorage;
  const prevSetTimeout = window.setTimeout;
  const whatsNewFile = JSON.parse(
    readFileSync(
      new URL("../src/whats-new/lumen-whats-new.json", import.meta.url),
      "utf8",
    ),
  );
  const targetVersion = whatsNewFile.releases[0].version;
  const storage = new Map([["coucou.whatsNew.lastVersion", "0.0.1"]]);

  window.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  window.setTimeout = () => 1;
  Updates.status = {
    ...NO_UPDATE,
    consent: true,
    current: targetVersion,
  };

  t.mock.method(internals, "invoke", async (cmd, args) => {
    invoked.push(cmd);
    if (cmd === "recap_history") {
      return { turns: [], decisions: [], prefs: {} };
    }
    if (cmd === "flow_stats") {
      return {
        all: { words: 100, minutesSaved: 2, dictations: 4 },
        week: { words: 100, minutesSaved: 2, dictations: 4 },
      };
    }
    if (cmd === "notes_list") {
      return {
        notes: [
          {
            id: "n1",
            title: "Ready note",
            start: 1,
            startLocal: "",
            status: "ready",
            summary: null,
            keyPoints: [],
            todos: [],
            commentCount: 0,
          },
          {
            id: "n2",
            title: "Processing note",
            start: 2,
            startLocal: "",
            status: "processing",
            summary: null,
            keyPoints: [],
            todos: [],
            commentCount: 0,
          },
        ],
        recording: null,
        working: [],
      };
    }
    return originalInvoke(cmd, args);
  });

  try {
    await WhatsNew.launch({ alert: () => true, collapse: () => {} });
    assert.ok(
      invoked.includes("notes_list"),
      "WhatsNewController.launch must invoke notes_list",
    );
    assert.ok(
      !invoked.includes("notes_state"),
      "WhatsNewController.launch must not invoke notes_state",
    );
    const callsStat = WhatsNew.stats.find((s) => s.kind === "calls");
    assert.deepEqual(callsStat, { kind: "calls", value: 1 });
  } finally {
    Updates.status = prevStatus;
    window.localStorage = prevStorage;
    window.setTimeout = prevSetTimeout;
  }
});

async function withWhatsNewControllerEnv(t, run) {
  const { emit, internals } = await import("./tauri.mjs");
  const { Bridge } = await import("../src/core/bridge.ts");
  const { State } = await import("../src/core/state.ts");
  const { Updates } = await import("../src/island/update.ts");
  const { limparFilaAtencao, registerAtencaoHandlers } = await import(
    "../src/island/atencao.ts"
  );
  const { WhatsNewController } = await import("../src/whats-new/controller.ts");

  const originalInvoke = internals.invoke;
  const prevStatus = Updates.status;
  const prevStorage = window.localStorage;
  const prevSetTimeout = window.setTimeout;
  const prevClearTimeout = window.clearTimeout;
  const prevMode = State.mode;
  const prevView = State.view;
  const prevPaused = State.paused;
  const prevPending = State.pendingApproval;

  const targetVersion = LUMEN_FILE.releases[0].version;
  const storage = new Map([["coucou.whatsNew.lastVersion", "0.0.1"]]);
  const scheduled = [];

  window.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  window.setTimeout = (fn, ms) => {
    const entry = { fn, ms, cleared: false };
    scheduled.push(entry);
    return scheduled.length;
  };
  window.clearTimeout = (id) => {
    const entry = scheduled[id - 1];
    if (entry) entry.cleared = true;
  };

  State.mode = "hidden";
  State.view = "overview";
  State.paused = false;
  State.pendingApproval = null;
  Updates.status = {
    ...NO_UPDATE,
    consent: true,
    current: targetVersion,
  };

  const state = {
    proativoSilencio: async () => false,
    quietState: async () => ({ locked: false, busy: null }),
  };

  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "recap_history") {
      return { turns: [], decisions: [], prefs: {} };
    }
    if (cmd === "flow_stats") {
      return {
        all: { words: 100, minutesSaved: 2, dictations: 4 },
        week: { words: 100, minutesSaved: 2, dictations: 4 },
      };
    }
    if (cmd === "notes_list") {
      return { notes: [], recording: null, working: [] };
    }
    if (cmd === "proativo_em_silencio") {
      return state.proativoSilencio();
    }
    if (cmd === "avisos_quiet_state") {
      return state.quietState();
    }
    return originalInvoke(cmd, args);
  });

  limparFilaAtencao();
  registerAtencaoHandlers({ alert: () => true });

  const flushMicrotasks = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  const runNextTimer = async () => {
    const next = scheduled.shift();
    if (!next || next.cleared) return false;
    next.fn();
    await flushMicrotasks();
    return true;
  };

  try {
    await run({
      Bridge,
      WhatsNewController,
      State,
      targetVersion,
      storage,
      scheduled,
      state,
      emit,
      runNextTimer,
    });
  } finally {
    await flushMicrotasks();
    limparFilaAtencao();
    Updates.status = prevStatus;
    window.localStorage = prevStorage;
    window.setTimeout = prevSetTimeout;
    window.clearTimeout = prevClearTimeout;
    State.mode = prevMode;
    State.view = prevView;
    State.paused = prevPaused;
    State.pendingApproval = prevPending;
  }
}

test("WhatsNewController blocks display during quiet hours and fails closed on error", async (t) => {
  await withWhatsNewControllerEnv(
    t,
    async ({
      Bridge,
      WhatsNewController,
      targetVersion,
      storage,
      scheduled,
      state,
      runNextTimer,
    }) => {
      const alerts = [];
      state.proativoSilencio = async () => true;

      const controller = new WhatsNewController();
      await controller.launch({
        alert: (view) => {
          alerts.push(view);
          return true;
        },
        collapse: () => {},
      });

      assert.equal(scheduled.length, 1);
      assert.equal(await runNextTimer(), true);
      assert.deepEqual(alerts, []);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 1, "should schedule a retry");

      // Failing Bridge.proativoEmSilencio() must fail closed to silent.
      const rejectMock = t.mock.method(
        Bridge,
        "proativoEmSilencio",
        async () => {
          throw new Error("bridge error");
        },
      );
      assert.equal(await runNextTimer(), true);
      rejectMock.mock.restore();
      assert.deepEqual(alerts, []);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 1);

      // Once quiet hours end, display and persist.
      state.proativoSilencio = async () => false;
      assert.equal(await runNextTimer(), true);
      assert.deepEqual(alerts, ["whatsNew"]);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), targetVersion);
      assert.equal(scheduled.length, 0);
    },
  );
});

test("WhatsNewController blocks display when screen is locked before or during silence check", async (t) => {
  await withWhatsNewControllerEnv(
    t,
    async ({
      WhatsNewController,
      targetVersion,
      storage,
      scheduled,
      state,
      emit,
      runNextTimer,
    }) => {
      const alerts = [];
      emit("quiet-lock", true);

      const controller = new WhatsNewController();
      await controller.launch({
        alert: (view) => {
          alerts.push(view);
          return true;
        },
        collapse: () => {},
      });

      // Locked before emSilencio().
      assert.equal(await runNextTimer(), true);
      assert.deepEqual(alerts, []);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 1);

      // Unlock before attempt, then lock while awaiting emSilencio().
      emit("quiet-lock", false);
      state.proativoSilencio = async () => {
        emit("quiet-lock", true);
        return false;
      };
      assert.equal(await runNextTimer(), true);
      assert.deepEqual(alerts, []);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 1);

      // Unlock and let it succeed.
      state.proativoSilencio = async () => false;
      emit("quiet-lock", false);
      assert.equal(await runNextTimer(), true);
      assert.deepEqual(alerts, ["whatsNew"]);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), targetVersion);
    },
  );
});

test("WhatsNewController blocks display under OS Do Not Disturb and falls back when quietState throws", async (t) => {
  await withWhatsNewControllerEnv(
    t,
    async ({
      Bridge,
      WhatsNewController,
      targetVersion,
      storage,
      scheduled,
      state,
      runNextTimer,
    }) => {
      const alerts = [];
      state.quietState = async () => ({ locked: false, busy: "nao-perturbe" });

      const controller = new WhatsNewController();
      await controller.launch({
        alert: (view) => {
          alerts.push(view);
          return true;
        },
        collapse: () => {},
      });

      assert.equal(await runNextTimer(), true);
      assert.deepEqual(alerts, []);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 1);

      // When silencioAgora() / Bridge.quietState() throws, fall back to non-silent.
      const rejectMock = t.mock.method(Bridge, "quietState", async () => {
        throw new Error("os state unavailable");
      });
      assert.equal(await runNextTimer(), true);
      rejectMock.mock.restore();
      assert.deepEqual(alerts, ["whatsNew"]);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), targetVersion);
      assert.equal(scheduled.length, 0);
    },
  );
});

test("WhatsNewController does not persist lastVersion when host.alert returns false", async (t) => {
  await withWhatsNewControllerEnv(
    t,
    async ({
      WhatsNewController,
      targetVersion,
      storage,
      scheduled,
      runNextTimer,
    }) => {
      let allowAlert = false;
      const attempts = [];

      const controller = new WhatsNewController();
      await controller.launch({
        alert: (view) => {
          attempts.push(view);
          return allowAlert;
        },
        collapse: () => {},
      });

      assert.equal(await runNextTimer(), true);
      assert.deepEqual(attempts, ["whatsNew"]);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 1, "should retry after suppressed alert");

      allowAlert = true;
      assert.equal(await runNextTimer(), true);
      assert.deepEqual(attempts, ["whatsNew", "whatsNew"]);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), targetVersion);
      assert.equal(scheduled.length, 0);
    },
  );
});

test("WhatsNewController stops retrying after RETRIES without persisting lastVersion", async (t) => {
  await withWhatsNewControllerEnv(
    t,
    async ({ WhatsNewController, storage, scheduled, state, runNextTimer }) => {
      const alerts = [];
      state.proativoSilencio = async () => true;

      const controller = new WhatsNewController();
      await controller.launch({
        alert: (view) => {
          alerts.push(view);
          return true;
        },
        collapse: () => {},
      });

      let runs = 0;
      while (scheduled.length > 0 && runs < 30) {
        await runNextTimer();
        runs++;
      }

      assert.equal(runs, 25, "initial attempt plus 24 retries");
      assert.deepEqual(alerts, []);
      assert.equal(storage.get("coucou.whatsNew.lastVersion"), "0.0.1");
      assert.equal(scheduled.length, 0);
    },
  );
});
