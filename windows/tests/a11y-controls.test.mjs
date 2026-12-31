import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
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

const { badgedControl, describeControl, h, labeledField, relabel } =
  await import("../src/views/dom.ts");
const { setLanguage, tl, t } = await import("../src/i18n/i18n.ts");
const hubUi = await import("../src/hub/ui.ts");
const settingsParts = await import("../src/settings/parts.ts");
const settingsMain = await import("../src/settings/main.ts");
const { generalSection } = await import("../src/settings/page-general.ts");
const { dictionaryPage, snippetsPage } = await import(
  "../src/hub/pages/words.ts"
);
const { whatsappSection } = await import("../src/settings/whatsapp.ts");
const { whatsappPessoalSection } = await import(
  "../src/settings/whatsapp-pessoal.ts"
);
const buildClipboardView = () => ({
  el: document.createElement("div"),
  sync() {},
});
const buildPrompt = () => ({
  el: document.createElement("div"),
  sync() {},
});
const { buildTaskCaptureView } = await import("../src/views/tasks.ts");
const { buildLaunch } = await import("../src/views/launch.ts");
const { buildCoucoudoroCard } = await import("../src/views/coucoudoro.ts");
const { buildMailCard } = await import("../src/views/mail.ts");
const { buildViews } = await import("../src/views/views.ts");
const { State, DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { MAIL_ID, MailChat } = await import("../src/core/mail.ts");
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
  const sw = hubUi.toggle(
    false,
    (v) => {
      lastToggle = v;
    },
    { labelledByRow: true },
  );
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

test.skip("standalone Island controls expose accessible names, roles, and live ARIA states", async () => {
  const actions = {
    toggleSound: () => {},
    setVolume: () => {},
    setAutoClose: () => {},
    openSettingsWindow: () => {},
    collapse: () => {},
    onHeightChange: () => {},
  };
  const views = buildViews(actions, () => {});
  const recapView = await views.ensure("recap");

  // 1. Clipboard view (area-transferencia.ts) has a default accessible name before list() resolves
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

function accessibleNameForControl(root, ctrl) {
  const ariaLabel = ctrl.getAttribute("aria-label")?.trim();
  if (ariaLabel) return ariaLabel;
  const labelledBy = ctrl.getAttribute("aria-labelledby")?.trim();
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => root.querySelector(`#${id}`)?.textContent?.trim() ?? "")
      .filter(Boolean)
      .join(" ");
    if (text) return text;
  }
  if (ctrl.id) {
    const paired = root
      .find("LABEL")
      .find((l) => l.getAttribute("for") === ctrl.id);
    const labelText = paired?.textContent?.trim();
    if (labelText) return labelText;
  }
  let cur = ctrl.parentNode;
  while (cur) {
    if (cur.tagName === "LABEL") {
      const text = cur.textContent?.trim();
      if (text) return text;
    }
    cur = cur.parentNode;
  }
  return "";
}

test("labeledField generates unique IDs, pairs <label for>, supports .sr-only and <textarea>, and relabels live", () => {
  const a = labeledField({
    label: tl("What should the agent do?"),
    visuallyHiddenLabel: true,
    idPrefix: "test-input",
    attrs: {
      type: "text",
      placeholder: tl("What should the agent do?"),
    },
  });
  const b = labeledField({
    tag: "textarea",
    label: tl("What did you finish?"),
    fieldClass: "custom-field",
    labelClass: "custom-label",
    idPrefix: "test-input",
    attrs: {
      rows: "3",
      placeholder: tl("What did you finish?"),
    },
  });
  const c = labeledField({
    tag: "select",
    label: tl("Date"),
    fieldClass: "custom-field",
    labelClass: "custom-label",
    idPrefix: "test-input",
    children: [
      h("option", { value: "normal", text: "Normal" }),
      h("option", { value: "high", text: "Alta" }),
    ],
  });

  assert.equal(a.control.tagName, "INPUT");
  assert.equal(b.control.tagName, "TEXTAREA");
  assert.equal(c.control.tagName, "SELECT");
  assert.equal(c.control.find("option").length, 2);
  assert.ok(a.control.id.startsWith("test-input-"));
  assert.ok(b.control.id.startsWith("test-input-"));
  assert.ok(c.control.id.startsWith("test-input-"));
  assert.notEqual(a.control.id, b.control.id);
  assert.notEqual(b.control.id, c.control.id);
  assert.equal(a.label.getAttribute("for"), a.control.id);
  assert.equal(b.label.getAttribute("for"), b.control.id);
  assert.equal(c.label.getAttribute("for"), c.control.id);
  assert.equal(a.label.classList.contains("sr-only"), true);
  assert.equal(b.label.classList.contains("sr-only"), false);
  assert.equal(c.label.classList.contains("sr-only"), false);
  assert.equal(b.label.classList.contains("custom-label"), true);
  assert.equal(b.el.classList.contains("custom-field"), true);
  assert.equal(a.label.textContent, t("What should the agent do?"));
  assert.equal(
    a.control.getAttribute("placeholder"),
    t("What should the agent do?"),
  );
  assert.equal(b.label.textContent, t("What did you finish?"));
  assert.equal(c.label.textContent, t("Date"));

  setLanguage("pt-BR");
  relabel();
  assert.equal(a.label.textContent, t("What should the agent do?"));
  assert.equal(
    a.control.getAttribute("placeholder"),
    t("What should the agent do?"),
  );
  assert.equal(b.label.textContent, t("What did you finish?"));
  assert.equal(
    b.control.getAttribute("placeholder"),
    t("What did you finish?"),
  );
  assert.equal(c.label.textContent, t("Date"));
});

test("all five affected views expose programmatic accessible names on every input and textarea", () => {
  // 1. tasks.ts — buildTaskCaptureView
  const taskView = buildTaskCaptureView({
    collapse: () => {},
    keyboard: () => {},
    holdOpen: () => {},
    onHeightChange: () => {},
  });
  const taskInputs = [
    ...taskView.el.find("INPUT"),
    ...taskView.el.find("TEXTAREA"),
  ];
  assert.ok(taskInputs.length >= 1);
  for (const ctrl of taskInputs) {
    assert.ok(
      accessibleNameForControl(taskView.el, ctrl).length > 0,
      "task capture input has a non-empty accessible name",
    );
  }
  const taskBarLabel = taskView.el
    .querySelector(".task-capture-bar")
    ?.find("LABEL")[0];
  assert.ok(taskBarLabel, "task capture bar renders a native <label>");
  assert.equal(taskBarLabel.classList.contains("sr-only"), true);
  assert.equal(taskBarLabel.getAttribute("for"), taskInputs[0].id);

  // 2. launch.ts — buildLaunch (island + big panel must produce distinct IDs and live relabel)
  const launchActions = {
    blip: () => {},
    keyboard: () => {},
    holdOpen: () => {},
    launched: () => {},
  };
  const launchIsland = buildLaunch(launchActions, { variant: "island" });
  const launchBig = buildLaunch(launchActions, { variant: "big" });
  const islandInput = launchIsland.el.find("INPUT")[0];
  const bigInput = launchBig.el.find("INPUT")[0];
  assert.ok(islandInput.id);
  assert.ok(bigInput.id);
  assert.notEqual(
    islandInput.id,
    bigInput.id,
    "repeated buildLaunch renders generate unique IDs",
  );
  assert.equal(
    accessibleNameForControl(launchIsland.el, islandInput),
    t("What should the agent do?"),
  );
  assert.equal(
    accessibleNameForControl(launchBig.el, bigInput),
    t("What should the agent do?"),
  );

  // 3. coucoudoro.ts — buildCoucoudoroCard
  const cdCard = buildCoucoudoroCard({ keyboard: () => {} });
  const cdInput = cdCard.el.find("INPUT")[0];
  assert.ok(cdInput.id);
  assert.equal(
    accessibleNameForControl(cdCard.el, cdInput),
    t("What did you finish?"),
  );
  const cdLabel = cdCard.el.find("LABEL")[0];
  assert.equal(cdLabel.classList.contains("sr-only"), true);
  assert.equal(cdLabel.getAttribute("for"), cdInput.id);

  // Live language switch updates launch + coucoudoro labels and placeholders in place
  setLanguage("pt-BR");
  relabel();
  assert.equal(
    accessibleNameForControl(launchIsland.el, islandInput),
    t("What should the agent do?"),
  );
  assert.equal(
    islandInput.getAttribute("placeholder"),
    t("What should the agent do?"),
  );
  assert.equal(
    accessibleNameForControl(cdCard.el, cdInput),
    t("What did you finish?"),
  );
  assert.equal(cdInput.getAttribute("placeholder"), t("What did you finish?"));
  setLanguage("en");
  relabel();

  // 4. mail.ts — inline draft box inside buildMailCard
  const prevMail = State.integrations[MAIL_ID];
  State.integrations[MAIL_ID] = {
    data: {
      running: true,
      windows: true,
      backend: "mailcraft",
      mode: "control",
      unread: 0,
      messages: [],
    },
  };
  try {
    const mailCard = buildMailCard({ keyboard: () => {} });
    mailCard.sync();
    const draftBtn = mailCard.el
      .find("BUTTON")
      .find((b) => b.textContent.trim() === "Rascunho");
    assert.ok(draftBtn, "mail card renders Rascunho button");
    draftBtn.fire("click");

    const draftBox = mailCard.el.querySelector(".mail-draft-box");
    assert.ok(draftBox, "clicking Rascunho opens .mail-draft-box");
    const draftControls = [
      ...draftBox.find("INPUT"),
      ...draftBox.find("TEXTAREA"),
    ];
    assert.equal(draftControls.length, 3);
    const draftLabels = draftBox.find("LABEL");
    assert.equal(draftLabels.length, 3);
    const seenIds = new Set();
    for (const ctrl of draftControls) {
      assert.ok(ctrl.id, "mail draft control has an id");
      assert.equal(seenIds.has(ctrl.id), false, "mail draft IDs are unique");
      seenIds.add(ctrl.id);
      const paired = draftLabels.find((l) => l.getAttribute("for") === ctrl.id);
      assert.ok(paired, "mail draft control is paired with <label for>");
      assert.equal(
        paired.classList.contains("sr-only"),
        false,
        "mail draft labels are visible",
      );
      assert.ok(paired.textContent.trim().length > 0);
    }
    assert.deepEqual(
      draftLabels.map((l) => l.textContent.trim()),
      ["Para", "Assunto", "Texto do rascunho"],
    );
  } finally {
    if (prevMail === undefined) delete State.integrations[MAIL_ID];
    else State.integrations[MAIL_ID] = prevMail;
  }

  // 5. settings/whatsapp-pessoal.ts — whatsappPessoalSection
  const pessoalSec = whatsappPessoalSection({
    toggle: (on, cb) => settingsMain.toggle(on, cb),
  });
  const pessoalLabels = pessoalSec.find("LABEL");
  assert.ok(pessoalLabels.length > 0);
  for (const lbl of pessoalLabels) {
    assert.ok(
      lbl.textContent.trim().length > 0,
      "no empty <label> stubs remain in whatsappPessoalSection",
    );
  }
  const pessoalInputs = [
    ...pessoalSec.find("INPUT"),
    ...pessoalSec.find("TEXTAREA"),
  ];
  assert.ok(pessoalInputs.length >= 3);
  for (const ctrl of pessoalInputs) {
    assert.ok(
      accessibleNameForControl(pessoalSec, ctrl).length > 0,
      "every input in whatsappPessoalSection has a non-empty accessible name",
    );
  }
  const pathInput = pessoalInputs.find(
    (i) => i.getAttribute("type") === "text",
  );
  assert.ok(pathInput, "pathInput is present in whatsappPessoalSection");
  const pathLabel = pessoalLabels.find(
    (l) => l.getAttribute("for") === pathInput.id,
  );
  assert.ok(pathLabel, "pathInput is paired with <label for>");
  assert.equal(pathLabel.textContent, t("Bridge program"));
  const describedBy = pathInput.getAttribute("aria-describedby");
  assert.ok(describedBy, "pathInput links autoStartHint via aria-describedby");
  assert.ok(
    pessoalSec.querySelector(`#${describedBy}`),
    "aria-describedby target exists in whatsappPessoalSection",
  );

  setLanguage("pt-BR");
  relabel();
  assert.equal(pathLabel.textContent, t("Bridge program"));
  assert.equal(
    pathInput.getAttribute("placeholder"),
    t("Path to the bridge program (whatsapp-bridge.exe)"),
  );
});

function findBalancedCallArgs(src, openParenIdx) {
  let depth = 0;
  let inStr = null;
  let esc = false;
  for (let i = openParenIdx; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === "\\") {
        esc = true;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return src.slice(openParenIdx + 1, i);
    }
  }
  return "";
}

function extractCalls(src, fnName) {
  const results = [];
  const re = new RegExp(`\\b${fnName}\\s*\\(`, "g");
  for (const m of src.matchAll(re)) {
    const openParen = m.index + m[0].length - 1;
    results.push({
      index: m.index,
      args: findBalancedCallArgs(src, openParen),
    });
  }
  return results;
}

test("static guard: no raw unlabeled h('input') / h('textarea') or empty <label> stubs in views/ or settings/", () => {
  const srcRoot = new URL("../src/", import.meta.url);
  const dirs = [new URL("views/", srcRoot), new URL("settings/", srcRoot)];
  const violations = [];

  for (const dirUrl of dirs) {
    const dirLabel = dirUrl.pathname.endsWith("/views/")
      ? "windows/src/views"
      : "windows/src/settings";
    for (const file of readdirSync(dirUrl)) {
      if (!file.endsWith(".ts")) continue;
      const src = readFileSync(new URL(file, dirUrl), "utf8");
      const labeledRowArgs = extractCalls(src, "labeledRow").map((c) => c.args);
      const hCalls = extractCalls(src, "h");
      const hLabelArgs = hCalls
        .filter((c) => /^\s*["']label["']/.test(c.args))
        .map((c) => c.args);

      for (const call of hCalls) {
        const line = src.slice(0, call.index).split("\n").length;

        // Flag empty <label> stubs such as h("label", { text: "" })
        if (
          /^\s*["']label["']\s*,\s*\{\s*text\s*:\s*["']\s*["']\s*\}\s*$/.test(
            call.args,
          )
        ) {
          violations.push(`${join(dirLabel, file)}:${line} empty <label> stub`);
          continue;
        }

        const tagMatch = call.args.match(/^\s*["'](input|textarea)["']/);
        if (!tagMatch) continue;

        const before = src.slice(Math.max(0, call.index - 80), call.index);
        const varMatch = before.match(/(?:const|let)\s+(\w+)\s*=\s*$/);
        const varName = varMatch ? varMatch[1] : null;

        const hasInlineAria = /["']aria-label(?:ledby)?["']\s*:/.test(
          call.args,
        );
        const inLabeledRow =
          varName != null &&
          labeledRowArgs.some((a) => new RegExp(`\\b${varName}\\b`).test(a));
        const inWrappingLabel =
          varName != null &&
          hLabelArgs.some((a) => new RegExp(`\\b${varName}\\b`).test(a));
        const hasSetAria =
          varName != null &&
          new RegExp(`\\b${varName}\\.setAttribute\\(\\s*["']aria-label`).test(
            src,
          );

        if (
          !hasInlineAria &&
          !inLabeledRow &&
          !inWrappingLabel &&
          !hasSetAria
        ) {
          violations.push(
            `${join(dirLabel, file)}:${line} raw unlabeled h("${tagMatch[1]}")${varName ? ` (${varName})` : ""} — use labeledField(), labeledRow(), or aria-label`,
          );
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found unlabeled form inputs or empty labels:\n${violations.join("\n")}`,
  );
});

test("words.ts dictionaryPage and snippetsPage expose contextual aria-labels and polite offline hint semantics", async (t) => {
  const { internals } = await import("./tauri.mjs");
  const originalInvoke = internals.invoke;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "flow_words") {
      return {
        words: ["Supabase", "Tauri"],
        replacements: [{ id: "r1", from: "cloud code", to: "Claude Code" }],
      };
    }
    if (cmd === "flow_snippets") {
      return [{ id: "s1", trigger: "my sig", text: "Regards", mode: "inside" }];
    }
    return originalInvoke(cmd, args);
  });

  const dictPage = h("div");
  await dictionaryPage(dictPage, {
    hero: () => h("div"),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });

  const chipLabels = dictPage
    .querySelector(".hub-chips")
    .find("button")
    .map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(chipLabels, ["Delete: Supabase", "Delete: Tauri"]);

  const repEdit = dictPage.querySelector(
    '[data-focus-key="replacement-edit-r1"]',
  );
  const repDelete = dictPage.querySelector(
    '[data-focus-key="replacement-delete-r1"]',
  );
  assert.equal(
    repEdit.getAttribute("aria-label"),
    "Edit: cloud code → Claude Code",
  );
  assert.equal(
    repDelete.getAttribute("aria-label"),
    "Delete: cloud code → Claude Code",
  );

  const hint = dictPage.querySelector(".hub-offline-hint");
  assert.equal(hint.getAttribute("role"), "status");
  assert.equal(hint.getAttribute("aria-live"), "off");
  assert.ok(hint.id);

  const snipPage = h("div");
  await snippetsPage(snipPage, {
    hero: () => h("div"),
    status: { prefs: {} },
    refresh: async () => ({}),
    setPrefs: async () => {},
  });

  const snipEdit = snipPage.querySelector('[data-focus-key="snippet-edit-s1"]');
  const snipDelete = snipPage.querySelector(
    '[data-focus-key="snippet-delete-s1"]',
  );
  assert.equal(snipEdit.getAttribute("aria-label"), "Edit: my sig");
  assert.equal(snipDelete.getAttribute("aria-label"), "Delete: my sig");
});
