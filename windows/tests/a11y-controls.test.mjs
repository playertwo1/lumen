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
const baseCreateElement = document.createElement;
document.createElement = (tag) => {
  const el = baseCreateElement(tag);
  if (tag === "canvas") el.getContext = () => null;
  return el;
};
document.getElementById = () => null;
document.documentElement = { dataset: {}, lang: "en" };
document.visibilityState = "hidden";
document.addEventListener = () => {};
window.addEventListener = () => {};

const { badgedControl, describeControl, h, relabel } = await import(
  "../src/views/dom.ts"
);
const { setLanguage, tl, t } = await import("../src/i18n/i18n.ts");
const hubUi = await import("../src/hub/ui.ts");
const settingsParts = await import("../src/settings/parts.ts");
const settingsMain = await import("../src/settings/main.ts");
const { generalSection } = await import("../src/settings/page-general.ts");
const { dictionaryPage, snippetsPage } = await import(
  "../src/hub/pages/words.ts"
);
const { whatsappSection } = await import("../src/settings/whatsapp.ts");
const { buildClipboardView } = await import(
  "../src/views/area-transferencia.ts"
);
const { buildPrompt } = await import("../src/views/chat.ts");
const { buildViews } = await import("../src/views/views.ts");
const { State, DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { MailChat } = await import("../src/core/mail.ts");
const { Recap } = await import("../src/recap/recap.ts");

beforeEach(() => {
  Recap.summary = null;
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

test("describeControl attaches live .sr-only description via aria-describedby without overriding aria-label", () => {
  const host = h("div");
  const btn = h("button", { type: "button", text: "Ctrl+P" });
  const desc = describeControl(
    btn,
    tl("Open command palette (Ctrl+P)"),
    host,
    "test-desc",
  );

  assert.equal(btn.getAttribute("aria-label"), null);
  assert.equal(btn.textContent, "Ctrl+P");
  assert.equal(desc.classList.contains("sr-only"), true);
  assert.ok(desc.id.startsWith("test-desc-"));
  assert.equal(btn.getAttribute("aria-describedby"), desc.id);
  assert.equal(host.querySelector(`#${desc.id}`), desc);
  assert.equal(desc.textContent, t("Open command palette (Ctrl+P)"));

  setLanguage("pt-BR");
  assert.equal(desc.textContent, t("Open command palette (Ctrl+P)"));

  // Preserves existing aria-describedby tokens when attaching a second description.
  const extra = describeControl(btn, "Extra detail", host, "test-extra");
  assert.equal(btn.getAttribute("aria-describedby"), `${desc.id} ${extra.id}`);
});

test("badgedControl separates visible label from badge and hides badge when aria-describedby conveys full count", () => {
  const host = h("div");
  const withDesc = badgedControl({
    attrs: { class: "pn-tab" },
    label: "Agentes",
    badge: 3,
    badgeClass: "pn-tab-badge",
    description: tl("Agents waiting"),
    descriptionContainer: host,
    idPrefix: "badge-desc",
  });

  assert.equal(withDesc.el.getAttribute("aria-label"), null);
  assert.equal(withDesc.badge?.textContent, "3");
  assert.equal(withDesc.badge?.getAttribute("aria-hidden"), "true");
  assert.ok(withDesc.description);
  assert.equal(
    withDesc.el.getAttribute("aria-describedby"),
    withDesc.description.id,
  );
  assert.equal(withDesc.description.textContent, t("Agents waiting"));

  setLanguage("pt-BR");
  assert.equal(withDesc.description.textContent, t("Agents waiting"));

  const withoutDesc = badgedControl({
    label: "Inbox",
    badge: 12,
    badgeClass: "count-badge",
  });
  assert.equal(withoutDesc.el.getAttribute("aria-label"), null);
  assert.equal(withoutDesc.el.getAttribute("aria-describedby"), null);
  assert.equal(withoutDesc.badge?.getAttribute("aria-hidden"), null);
  assert.equal(withoutDesc.el.textContent, "Inbox 12");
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
    { labelledByRow: true },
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
  const sec = generalSection();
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

test("hub/ui.ts typed native label helpers generate unique IDs, pair <label for>, and relabel() on language switch", () => {
  const inputA = hubUi.textInput(tl("Add a word"), {
    placeholder: tl("Add a word, e.g. Supabase"),
  });
  const inputB = hubUi.textInput(tl("Heard"), { visuallyHiddenLabel: true });
  assert.ok(inputA.input.id);
  assert.ok(inputB.input.id);
  assert.notEqual(inputA.input.id, inputB.input.id);
  assert.equal(inputA.label.getAttribute("for"), inputA.input.id);
  assert.equal(inputB.label.getAttribute("for"), inputB.input.id);
  assert.equal(inputB.label.classList.contains("sr-only"), true);
  assert.equal(inputA.label.textContent, t("Add a word"));

  const area = hubUi.textArea(tl("The text Coucou pastes"), {
    placeholder: tl("The text Coucou pastes"),
  });
  assert.ok(area.textarea.id);
  assert.equal(area.label.getAttribute("for"), area.textarea.id);
  assert.equal(area.label.textContent, t("The text Coucou pastes"));

  const sel = hubUi.select(
    [
      ["inside", "Inside"],
      ["exact", "Exact"],
    ],
    "inside",
    () => {},
    { labelledByRow: true },
  );
  assert.equal(sel.getAttribute("aria-label"), null);
  const fRow = hubUi.fieldRow(tl("You say"), sel);
  const fLabel = fRow.find("LABEL")[0];
  assert.ok(sel.id);
  assert.equal(fLabel.getAttribute("for"), sel.id);
  assert.equal(fLabel.textContent, t("You say"));

  const msgSel = hubUi.select([["a", "A"]], "a", () => {}, tl("Conversation"));
  assert.equal(msgSel.getAttribute("aria-label"), t("Conversation"));

  const clearBtn = hubUi.iconButton("x", tl("Clear search"), () => {});
  assert.equal(clearBtn.getAttribute("type"), "button");
  assert.equal(clearBtn.getAttribute("aria-label"), t("Clear search"));

  setLanguage("fr");
  relabel();
  assert.equal(inputA.label.textContent, t("Add a word"));
  assert.equal(area.label.textContent, t("The text Coucou pastes"));
  assert.equal(fLabel.textContent, t("You say"));
  assert.equal(msgSel.getAttribute("aria-label"), t("Conversation"));
  assert.equal(clearBtn.getAttribute("aria-label"), t("Clear search"));
});

test("settings/parts.ts selectField, textField, and labeledRow pair <label for>, support visuallyHiddenLabel, and relabel()", () => {
  const sf = settingsParts.selectField(
    tl("Gateway"),
    [
      ["gowa", "GOWA"],
      ["orbit", "Orbit"],
    ],
    "gowa",
  );
  assert.ok(sf.select.id);
  assert.equal(sf.label.getAttribute("for"), sf.select.id);
  assert.equal(sf.label.textContent, t("Gateway"));

  const tf1 = settingsParts.textField(tl("Relay address"), {
    placeholder: "wss://",
  });
  const tf2 = settingsParts.textField(tl("Relay access key"), {
    type: "password",
    visuallyHiddenLabel: true,
  });
  assert.ok(tf1.input.id);
  assert.ok(tf2.input.id);
  assert.notEqual(tf1.input.id, tf2.input.id);
  assert.equal(tf1.label.getAttribute("for"), tf1.input.id);
  assert.equal(tf2.label.getAttribute("for"), tf2.input.id);
  assert.equal(tf2.label.classList.contains("sr-only"), true);

  setLanguage("fr");
  relabel();
  assert.equal(sf.label.textContent, t("Gateway"));
  assert.equal(tf1.label.textContent, t("Relay address"));
  assert.equal(tf2.label.textContent, t("Relay access key"));
});

test("words.ts dictionaryPage, snippetsPage, and settings/whatsapp.ts pair native <label for> on all form controls", async () => {
  const stubCtx = {
    hero: (_id, title) => h("header", { text: title }),
    navigate: () => {},
    refresh: async () => ({}),
    setPrefs: async () => {},
    status: { platform: "windows", prefs: {} },
  };

  const dictPage = h("div", {});
  await dictionaryPage(dictPage, stubCtx);
  const dictLabels = dictPage.find("LABEL");
  const dictInputs = dictPage.find("INPUT");
  assert.equal(dictInputs.length, 5);
  for (const inp of dictInputs) {
    assert.ok(inp.id, "dictionary input has an id");
    const paired = dictLabels.find((l) => l.getAttribute("for") === inp.id);
    assert.ok(paired, "dictionary input is paired with a <label for>");
    assert.ok(paired.textContent.trim().length > 0);
  }

  const snipPage = h("div", {});
  await snippetsPage(snipPage, stubCtx);
  const snipLabels = snipPage.find("LABEL");
  const snipControls = [
    ...snipPage.find("INPUT"),
    ...snipPage.find("SELECT"),
    ...snipPage.find("TEXTAREA"),
  ];
  assert.equal(snipControls.length, 3);
  for (const ctrl of snipControls) {
    assert.ok(ctrl.id, "snippet control has an id");
    const paired = snipLabels.find((l) => l.getAttribute("for") === ctrl.id);
    assert.ok(paired, "snippet control is paired with a <label for>");
    assert.ok(paired.textContent.trim().length > 0);
  }

  const waHost = {
    toggle: (on, cb) => settingsMain.toggle(on, cb),
    setPill: () => {},
  };
  const waSec = whatsappSection(waHost);
  const waLabels = waSec.find("LABEL");
  for (const lbl of waLabels) {
    assert.ok(
      lbl.textContent.trim().length > 0,
      "no empty <label> stubs remain in whatsappSection",
    );
  }
  for (const ctrl of [...waSec.find("SELECT"), ...waSec.find("INPUT")]) {
    assert.ok(ctrl.id, "whatsapp control has an id");
    const paired = waLabels.find((l) => l.getAttribute("for") === ctrl.id);
    assert.ok(paired, "whatsapp control is paired with a <label for>");
  }
});
