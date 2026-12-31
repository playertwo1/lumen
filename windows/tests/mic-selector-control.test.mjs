import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { calls, internals, resetCalls } from "./tauri.mjs";

const dom = installFakeDom();
const { root } = dom;
document.visibilityState = "visible";
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "pt-BR", dataset: {} };
window.addEventListener = () => {};
globalThis.__LUMEN_WINDOWS__ = true;
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { setLanguage } = await import("../src/i18n/i18n.ts");
const { t } = await import("../src/i18n/runtime.ts");
const { createPrefsSaver } = await import("../src/hub/prefs-save.ts");
const { createMicSelectorControl } = await import("../src/hub/mic-sandbox.ts");

const originalInvoke = internals.invoke;

const micCalls = () =>
  calls.filter(
    ([cmd]) => cmd === "flow_mic_test_start" || cmd === "flow_mic_test_stop",
  );

beforeEach(() => {
  setLanguage("pt-BR");
  resetCalls();
  internals.invoke = async (cmd, args) => {
    if (cmd === "flow_mic_test_start" || cmd === "flow_mic_test_stop") {
      calls.push([cmd, args]);
      return null;
    }
    return originalInvoke(cmd, args);
  };
});

function makeCtx(overrides = {}) {
  const status = {
    prefs: {
      mic: "",
      ...(overrides.prefs ?? {}),
    },
    mics: overrides.mics ?? [
      { name: "USB Mic", default: false },
      { name: "Headset USB", default: true },
    ],
  };
  const cleanups = [];
  const ctx = {
    status,
    onLeave: null,
    addCleanup(fn) {
      cleanups.push(fn);
    },
    setPrefs:
      overrides.setPrefs ??
      (async (change) => {
        const next = structuredClone(status.prefs);
        change(next);
        status.prefs = next;
        return true;
      }),
    dispose() {
      ctx.onLeave?.();
      for (const fn of cleanups) fn();
    },
  };
  return ctx;
}

test("createMicSelectorControl builds device options and appends missing saved mic fallback", () => {
  const ctx = makeCtx({
    prefs: { mic: "Disconnected Boom Mic" },
    mics: [{ name: "USB Mic", default: false }],
  });
  const prefsSaver = createPrefsSaver(ctx);
  const { micSelect } = createMicSelectorControl(ctx, { prefsSaver });

  const options = micSelect.find("option").map((o) => ({
    value: o.getAttribute("value"),
    text: o.textContent,
  }));
  assert.deepEqual(options, [
    { value: "", text: String(t("System default")) },
    { value: "USB Mic", text: "USB Mic" },
    { value: "Disconnected Boom Mic", text: "Disconnected Boom Mic" },
  ]);
  assert.equal(micSelect.value, "Disconnected Boom Mic");
  assert.equal(micSelect.getAttribute("aria-label"), String(t("Microphone")));

  // Existing saved mic is not duplicated.
  const ctx2 = makeCtx({
    prefs: { mic: "USB Mic" },
    mics: [{ name: "USB Mic", default: true }],
  });
  const { micSelect: micSelect2 } = createMicSelectorControl(ctx2, {
    prefsSaver: createPrefsSaver(ctx2),
  });
  assert.deepEqual(
    micSelect2.find("option").map((o) => o.getAttribute("value")),
    ["", "USB Mic"],
  );
  assert.equal(micSelect2.value, "USB Mic");

  ctx.dispose();
  ctx2.dispose();
});

test("createMicSelectorControl supports label, selectClass, and onTested options", async () => {
  let testedCount = 0;
  const ctx = makeCtx({ prefs: { mic: "USB Mic" } });
  const prefsSaver = createPrefsSaver(ctx);
  const { micSelect, micTest } = createMicSelectorControl(ctx, {
    prefsSaver,
    label: { labelledByRow: true },
    selectClass: "ob-mic-select",
    onTested: () => {
      testedCount += 1;
    },
  });

  assert.equal(micSelect.getAttribute("aria-label"), null);
  assert.equal(micSelect.classList.contains("hub-select"), true);
  assert.equal(micSelect.classList.contains("ob-mic-select"), true);

  const testBtn = micTest.el.find("button")[0];
  assert.ok(testBtn);
  testBtn.fire("click");
  await flush();

  assert.equal(micTest.isTesting(), true);
  assert.equal(testedCount, 1);
  assert.deepEqual(micCalls(), [["flow_mic_test_start", { mic: "USB Mic" }]]);

  await micTest.stop();
  ctx.dispose();
});

test("createMicSelectorControl restarts active mic test only on save success", async () => {
  const ctx = makeCtx({ prefs: { mic: "" } });
  const prefsSaver = createPrefsSaver(ctx);
  const { micSelect, micTest } = createMicSelectorControl(ctx, { prefsSaver });

  // Changing mic while not testing saves without starting the test stream.
  micSelect.value = "USB Mic";
  micSelect.fire("change");
  await flush();
  assert.equal(ctx.status.prefs.mic, "USB Mic");
  assert.equal(micSelect.value, "USB Mic");
  assert.deepEqual(micCalls(), []);

  // Start mic test on "USB Mic".
  const testBtn = micTest.el.find("button")[0];
  testBtn.fire("click");
  await flush();
  assert.equal(micTest.isTesting(), true);
  assert.deepEqual(micCalls(), [["flow_mic_test_start", { mic: "USB Mic" }]]);

  // Changing mic while testing stops old stream and starts new stream on saved mic.
  calls.length = 0;
  micSelect.value = "Headset USB";
  micSelect.fire("change");
  await flush();

  assert.equal(ctx.status.prefs.mic, "Headset USB");
  assert.equal(micSelect.value, "Headset USB");
  assert.equal(micTest.isTesting(), true);
  assert.deepEqual(micCalls(), [
    ["flow_mic_test_stop", {}],
    ["flow_mic_test_start", { mic: "Headset USB" }],
  ]);

  await micTest.stop();
  ctx.dispose();
});

test("createMicSelectorControl rolls back micSelect and selectedMic without restarting on save failure", async () => {
  const host = root();
  document.body.append(host);

  let seenErrorMessage = null;
  const ctx = makeCtx({
    prefs: { mic: "USB Mic" },
    setPrefs: async (_change, opts) => {
      seenErrorMessage = opts?.errorMessage ?? null;
      throw new Error("save failed");
    },
  });
  const prefsSaver = createPrefsSaver(ctx);
  const { micSelect, micTest } = createMicSelectorControl(ctx, { prefsSaver });
  host.append(micSelect, micTest.el, prefsSaver.errorEl);

  // Start testing on initial mic ("USB Mic").
  const testBtn = micTest.el.find("button")[0];
  testBtn.fire("click");
  await flush();
  assert.equal(micTest.isTesting(), true);
  assert.deepEqual(micCalls(), [["flow_mic_test_start", { mic: "USB Mic" }]]);

  // Attempt to switch to "Headset USB", which fails to persist.
  calls.length = 0;
  micSelect.value = "Headset USB";
  micSelect.fire("change");
  await flush();

  assert.equal(micSelect.value, "USB Mic");
  assert.equal(
    seenErrorMessage,
    "Não foi possível salvar o microfone selecionado. Tente novamente.",
  );
  assert.equal(prefsSaver.errorEl.hidden, false);
  assert.equal(
    prefsSaver.errorEl.textContent,
    "Não foi possível salvar o microfone selecionado. Tente novamente.",
  );
  assert.deepEqual(
    micCalls(),
    [],
    "must not restart active mic test when preference save fails",
  );

  // Stop and restart test manually to verify internal selectedMic was rolled back to "USB Mic".
  await micTest.stop();
  calls.length = 0;
  testBtn.fire("click");
  await flush();
  assert.deepEqual(micCalls(), [["flow_mic_test_start", { mic: "USB Mic" }]]);

  await micTest.stop();
  ctx.dispose();
  host.remove();
});
