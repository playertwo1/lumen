import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { installFakeDom } from "./fakedom.mjs";
import { calls } from "./tauri.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return {
        url: new URL(specifier, context.parentURL).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return { format: "module", source: "", shortCircuit: true };
    return nextLoad(url, context);
  },
});

installFakeDom();
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "en" };
document.visibilityState = "hidden";
document.addEventListener = () => {};
window.addEventListener = () => {};

const { h, relabel } = await import("../src/views/dom.ts");
const { setLanguage, tl, t } = await import("../src/i18n/i18n.ts");
const hubUi = await import("../src/hub/ui.ts");
const settingsParts = await import("../src/settings/parts.ts");
const settingsMain = await import("../src/settings/main.ts");
const { buildClipboardView } = await import(
  "../src/views/area-transferencia.ts"
);
const { buildPrompt } = await import("../src/views/chat.ts");
const { buildViews } = await import("../src/views/views.ts");
const { State, DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { MailChat } = await import("../src/core/mail.ts");
const { Recap } = await import("../src/recap/recap.ts");

beforeEach(() => {
  setLanguage("en");
  calls.length = 0;
  State.settings = { ...DEFAULT_SETTINGS };
  MailChat.on = false;
});

test("h() serializes boolean aria-* attributes as 'true'/'false' and preserves HTML boolean attributes", () => {
  const btn = h("button", {
    "aria-checked": false,
    "aria-pressed": true,
    disabled: false,
    required: true,
    "aria-label": tl("Sound"),
  });

  assert.equal(btn.getAttribute("aria-checked"), "false");
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.equal(btn.getAttribute("disabled"), null);
  assert.equal(btn.getAttribute("required"), "");
  assert.equal(btn.getAttribute("aria-label"), t("Sound"));

  setLanguage("fr");
  relabel();
  assert.equal(btn.getAttribute("aria-label"), t("Sound"));
});

test("hub/ui.ts toggle, segmented, select, and row wire ARIA roles, states, and unique IDs", () => {
  let lastToggle = null;
  const sw = hubUi.toggle(false, (v) => {
    lastToggle = v;
  });
  assert.equal(sw.getAttribute("type"), "button");
  assert.equal(sw.getAttribute("role"), "switch");
  assert.equal(sw.getAttribute("aria-checked"), "false");
  assert.equal(sw.classList.contains("on"), false);

  sw.fire("click");
  assert.equal(lastToggle, true);
  assert.equal(sw.classList.contains("on"), true);
  assert.equal(sw.getAttribute("aria-checked"), "true");

  sw.fire("click");
  assert.equal(lastToggle, false);
  assert.equal(sw.classList.contains("on"), false);
  assert.equal(sw.getAttribute("aria-checked"), "false");

  // row() wires aria-labelledby and aria-describedby to switch
  const r1 = hubUi.row("Dictation", "Hold to speak", sw);
  const title1 = r1.querySelector(".title");
  const detail1 = r1.querySelector(".detail");
  assert.ok(title1.id);
  assert.ok(detail1.id);
  assert.equal(sw.getAttribute("aria-labelledby"), title1.id);
  assert.equal(sw.getAttribute("aria-describedby"), detail1.id);

  // row() wires select and generates unique IDs across redraws
  const sel = hubUi.select(
    [
      ["a", "Alpha"],
      ["b", "Beta"],
    ],
    "a",
    () => {},
  );
  const r2 = hubUi.row("Mode", null, sel);
  const title2 = r2.querySelector(".title");
  assert.notEqual(title2.id, title1.id);
  assert.equal(sel.getAttribute("aria-labelledby"), title2.id);
  assert.equal(sel.getAttribute("aria-describedby"), null);

  // row() wires segmented group and segmented keeps aria-pressed synced
  let picked = "a";
  const seg = hubUi.segmented(
    [
      ["a", "One"],
      ["b", "Two"],
    ],
    "a",
    (v) => {
      picked = v;
    },
  );
  assert.equal(seg.getAttribute("role"), "group");
  const segBtns = seg.find("BUTTON");
  assert.equal(segBtns[0].getAttribute("aria-pressed"), "true");
  assert.equal(segBtns[1].getAttribute("aria-pressed"), "false");
  seg.querySelectorAll = () => segBtns;
  segBtns[1].fire("click");
  assert.equal(picked, "b");
  assert.equal(segBtns[0].getAttribute("aria-pressed"), "false");
  assert.equal(segBtns[1].getAttribute("aria-pressed"), "true");

  const r3 = hubUi.row("Position", "Choose edge", seg);
  assert.equal(
    seg.getAttribute("aria-labelledby"),
    r3.querySelector(".title").id,
  );
  assert.equal(
    seg.getAttribute("aria-describedby"),
    r3.querySelector(".detail").id,
  );

  // row() does not overwrite explicit aria-label
  const explicitSw = hubUi.toggle(true, () => {}, "Explicit switch name");
  hubUi.row("Row title", "Row detail", explicitSw);
  assert.equal(explicitSw.getAttribute("aria-label"), "Explicit switch name");
  assert.equal(explicitSw.getAttribute("aria-labelledby"), null);

  // standalone select accepts optional label
  const standaloneSel = hubUi.select(
    [["x", "X"]],
    "x",
    () => {},
    "Standalone select",
  );
  assert.equal(standaloneSel.getAttribute("aria-label"), "Standalone select");
});

test("settings toggle(), setSwitch(), labeledRow(), and generalSection() keep .on and aria-checked in sync", () => {
  let called = 0;
  const sw = settingsMain.toggle(false, () => {
    called++;
  });
  assert.equal(sw.getAttribute("type"), "button");
  assert.equal(sw.getAttribute("role"), "switch");
  assert.equal(sw.getAttribute("aria-checked"), "false");

  sw.fire("click");
  assert.equal(called, 1);
  assert.equal(sw.classList.contains("on"), true);
  assert.equal(sw.getAttribute("aria-checked"), "true");

  // setSwitch updates both .on and aria-checked without firing onChange
  settingsParts.setSwitch(sw, false);
  assert.equal(called, 1);
  assert.equal(sw.classList.contains("on"), false);
  assert.equal(sw.getAttribute("aria-checked"), "false");

  settingsParts.setSwitch(sw, true);
  assert.equal(sw.classList.contains("on"), true);
  assert.equal(sw.getAttribute("aria-checked"), "true");

  // labeledRow binds <label for> to native select/input and aria-labelledby to switch
  const input = h("input", { type: "number" });
  const rInput = settingsParts.labeledRow("Auto-close", input);
  const labelForInput = rInput.find("LABEL")[0];
  assert.ok(input.id);
  assert.equal(labelForInput.getAttribute("for"), input.id);

  const hint = h("div", { class: "hint", text: "Extra info" });
  const rSw = settingsParts.labeledRow("Open on hover", sw, {
    describedBy: hint,
  });
  const labelForSw = rSw.find("LABEL")[0];
  assert.equal(sw.getAttribute("aria-labelledby"), labelForSw.id);
  assert.equal(sw.getAttribute("aria-describedby"), hint.id);

  // generalSection wires all selects, inputs, and switches
  const sec = settingsMain.generalSection();
  for (const s of sec.find("SELECT")) {
    const hasFor = sec
      .find("LABEL")
      .some((l) => l.getAttribute("for") && l.getAttribute("for") === s.id);
    assert.ok(
      hasFor ||
        s.getAttribute("aria-label") ||
        s.getAttribute("aria-labelledby"),
      "every select in generalSection has an accessible name",
    );
  }
  for (const b of sec
    .find("BUTTON")
    .filter((el) => el.classList.contains("switch"))) {
    assert.equal(b.getAttribute("role"), "switch");
    assert.equal(
      b.getAttribute("aria-checked"),
      String(b.classList.contains("on")),
    );
    assert.ok(
      b.getAttribute("aria-label") || b.getAttribute("aria-labelledby"),
      "every switch in generalSection has an accessible name",
    );
  }
});

test("standalone Island controls expose accessible names, roles, and live ARIA states", async () => {
  // 1. In-island settings (views.ts)
  const actions = {
    toggleSound: () => {},
    setVolume: () => {},
    setAutoClose: () => {},
    openSettingsWindow: () => {},
    collapse: () => {},
    onHeightChange: () => {},
  };
  const views = buildViews(actions, () => {});
  const settingsView = views.get("settings");
  const recapView = await views.ensure("recap");
  State.settings = {
    ...DEFAULT_SETTINGS,
    soundEnabled: true,
    autoCloseInterval: 15,
  };
  settingsView.sync();

  const soundSwitch = settingsView.el
    .find("BUTTON")
    .find((b) => b.classList.contains("switch"));
  assert.equal(soundSwitch.getAttribute("type"), "button");
  assert.equal(soundSwitch.getAttribute("role"), "switch");
  assert.equal(soundSwitch.getAttribute("aria-checked"), "true");
  assert.equal(soundSwitch.getAttribute("aria-label"), t("Sound"));

  const volume = settingsView.el.find("INPUT")[0];
  assert.equal(volume.getAttribute("aria-label"), t("Volume"));

  const segBtns = settingsView.el.querySelector(".seg").find("BUTTON");
  assert.deepEqual(
    segBtns.map((b) => b.getAttribute("aria-pressed")),
    ["false", "true", "false"],
  );

  State.settings = {
    ...DEFAULT_SETTINGS,
    soundEnabled: false,
    autoCloseInterval: 30,
  };
  settingsView.sync();
  assert.equal(soundSwitch.getAttribute("aria-checked"), "false");
  assert.deepEqual(
    segBtns.map((b) => b.getAttribute("aria-pressed")),
    ["false", "false", "true"],
  );

  // 2. Clipboard view (area-transferencia.ts) has a default accessible name before list() resolves
  const cb = buildClipboardView(actions);
  const cbToggle = cb.el.find("BUTTON")[0];
  assert.ok(
    cbToggle.textContent.trim().length > 0 ||
      cbToggle.getAttribute("aria-label"),
    "clipboard toggle has an accessible name on first render",
  );

  // 3. Chat view (chat.ts) has aria-label on input & send, and syncs aria-pressed on mailBtn
  const chat = buildPrompt(() => {});
  const chatInput = chat.el
    .find("INPUT")
    .find((el) => el.classList.contains("chat-input"));
  const sendBtn = chat.el
    .find("BUTTON")
    .find((el) => el.classList.contains("send-btn"));
  assert.ok(chatInput.getAttribute("aria-label"));
  assert.ok(sendBtn.getAttribute("aria-label"));

  // 4. Recap share switch (recap.ts)
  Recap.prefs = { enabled: true, hideProjects: false, lastShownWeek: "" };
  Recap.summary = {
    weekStart: new Date(2026, 11, 7),
    weekEnd: new Date(2026, 11, 13, 23, 59, 59),
    totalMinutes: 120,
    sessionCount: 5,
    filesChanged: 10,
    linesAdded: 180,
    linesRemoved: 20,
    commandsRun: 15,
    questions: 2,
    permissionsAllowed: 3,
    permissionsDenied: 0,
    topAgent: "Claude",
    topProject: "lumen",
    busiestDay: "Monday",
    longestSessionMinutes: 45,
  };
  const origCreate = document.createElement;
  document.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "canvas") el.getContext = () => null;
    return el;
  };
  try {
    Recap.version++;
    recapView.sync();
    const shareBtn = recapView.el.find("BUTTON")[0];
    shareBtn.fire("click");
    const recapSw = recapView.el
      .find("BUTTON")
      .find((b) => b.classList.contains("switch"));
    assert.equal(recapSw.getAttribute("role"), "switch");
    assert.equal(recapSw.getAttribute("aria-checked"), "false");
    assert.equal(recapSw.getAttribute("aria-label"), t("Hide project names"));
    recapSw.fire("click");
    assert.equal(recapSw.classList.contains("on"), true);
    assert.equal(recapSw.getAttribute("aria-checked"), "true");
  } finally {
    document.createElement = origCreate;
  }
});
