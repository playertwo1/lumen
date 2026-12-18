// Unit tests for the shared accessible progressbar controller (`src/core/progress.ts`)
// and its integration in Hub `modelsControl` (`flowsettings.ts`), Island `buildUpdate`
// (`views/update.ts`), and Island `buildUploading` (`views/upload.ts`).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { settle } from "./helpers.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";

const wait = (ms = 65) => new Promise((resolve) => setTimeout(resolve, ms));

let root;
let doc;

beforeEach(() => {
  resetCalls();
  const fake = installFakeDom();
  root = fake.root;
  doc = globalThis.document;
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  doc.documentElement = { lang: "pt-BR", dataset: {} };
  doc.activeElement = doc.body;
  globalThis.window ??= {};
  globalThis.window.addEventListener = () => {};
  globalThis.window.removeEventListener = () => {};
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
});

const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { createProgressBar } = await import("../src/core/progress.ts");
const { createProgressBar: hubCreateProgressBar } = await import(
  "../src/hub/ui.ts"
);
const { modelsControl } = await import("../src/hub/pages/flowsettings.ts");
const { NO_UPDATE } = await import("../src/core/update.ts");
const { Updates } = await import("../src/island/update.ts");
const { buildUpdate } = await import("../src/views/update.ts");
const { State } = await import("../src/core/state.ts");
const { buildUploading } = await import("../src/views/upload.ts");

test("createProgressBar is re-exported from hub/ui.ts and applies ARIA progressbar semantics", async () => {
  assert.equal(hubCreateProgressBar, createProgressBar);

  const track = doc.createElement("div");
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  const now = 1000;
  const bar = createProgressBar({
    track,
    label: "Download do modelo",
    milestoneStep: 25,
    minIntervalMs: 3000,
    doc,
    now: () => now,
  });

  assert.equal(bar.el, track);
  assert.equal(track.getAttribute("role"), "progressbar");
  assert.equal(track.getAttribute("aria-valuemin"), "0");
  assert.equal(track.getAttribute("aria-valuemax"), "100");
  assert.equal(track.getAttribute("aria-valuenow"), "0");
  assert.equal(track.getAttribute("aria-label"), "Download do modelo");

  // Clamping out-of-range and NaN values
  bar.setValue(-15, { silent: true });
  assert.equal(track.getAttribute("aria-valuenow"), "0");
  bar.setValue(140, { silent: true });
  assert.equal(track.getAttribute("aria-valuenow"), "100");
  bar.setValue(Number.NaN, { silent: true });
  assert.equal(track.getAttribute("aria-valuenow"), "0");

  // Switching to labelledBy clears aria-label
  bar.setLabelledBy("title-1");
  assert.equal(track.getAttribute("aria-labelledby"), "title-1");
  assert.equal(track.getAttribute("aria-label"), null);

  // Indeterminate mode removes aria-valuenow while keeping aria-valuetext
  bar.setIndeterminate("Verificando arquivo…");
  assert.equal(track.hasAttribute("aria-valuenow"), false);
  assert.equal(track.getAttribute("aria-valuetext"), "Verificando arquivo…");
  await wait();
  assert.equal(regions.polite.textContent, "Verificando arquivo…");

  // Returning to determinate restores aria-valuenow
  bar.setValue(42, { valueText: "42 %", silent: true });
  assert.equal(track.getAttribute("aria-valuenow"), "42");
  assert.equal(track.getAttribute("aria-valuetext"), "42 %");
});

test("createProgressBar throttles numeric milestones by step and minIntervalMs, and deduplicates errors per document", async () => {
  const track = doc.createElement("div");
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  let now = 10_000;
  const bar = createProgressBar({
    track,
    label: "Transferência",
    milestoneStep: 25,
    minIntervalMs: 3000,
    doc,
    now: () => now,
  });

  bar.start("Iniciando transferência");
  await wait();
  assert.equal(regions.polite.textContent, "Iniciando transferência");

  // Below first milestone (25%): no speech
  now += 4000;
  bar.setValue(20);
  await wait();
  assert.equal(regions.polite.textContent, "Iniciando transferência");

  // Milestone 25% reached, but only 1000ms after last announcement: reset clock to test interval gate
  bar.reset();
  now = 20_000;
  bar.start("Iniciando novamente");
  await wait();
  assert.equal(regions.polite.textContent, "Iniciando novamente");

  now = 21_000; // only 1000ms elapsed (< 3000ms)
  bar.setValue(25);
  await wait();
  assert.equal(
    regions.polite.textContent,
    "Iniciando novamente",
    "milestone within minIntervalMs is throttled",
  );

  // Once minIntervalMs elapses, bucket 1 (>=25%) announces
  now = 23_500;
  bar.setValue(30);
  await wait();
  assert.equal(regions.polite.textContent, "Transferência: 30%");

  // Still in bucket 1 (45%): does not re-announce even after minIntervalMs
  now = 27_000;
  bar.setValue(45);
  await wait();
  assert.equal(regions.polite.textContent, "Transferência: 30%");

  // Bucket 2 (55%) after minIntervalMs announces
  now = 27_500;
  bar.setValue(55);
  await wait();
  assert.equal(regions.polite.textContent, "Transferência: 55%");

  // Completion announces once politely and sets aria-valuenow=100
  bar.complete("Transferência concluída");
  assert.equal(track.getAttribute("aria-valuenow"), "100");
  await wait();
  assert.equal(regions.polite.textContent, "Transferência concluída");

  // Assertive error deduplication across controller instances on the same Document
  bar.error("Sem conexão", { dedupeKey: "sync-err:1" });
  await wait();
  assert.equal(regions.assertive.textContent, "Sem conexão");

  regions.assertive.textContent = "sentinel";
  const secondBar = createProgressBar({
    track: doc.createElement("div"),
    label: "Transferência",
    doc,
  });
  secondBar.error("Sem conexão", { dedupeKey: "sync-err:1" });
  await wait();
  assert.equal(
    regions.assertive.textContent,
    "sentinel",
    "same dedupeKey and error text does not re-announce on the same Document",
  );

  // Separate Document (e.g. Island vs Hub) maintains independent live regions and dedupe maps
  const other = installFakeDom();
  const docB = globalThis.document;
  docB.body.append(other.root());
  const regionsB = ensureLiveRegions(docB);
  assert.ok(regionsB);
  const barB = createProgressBar({
    track: docB.createElement("div"),
    label: "Transferência",
    doc: docB,
  });
  barB.error("Sem conexão", { dedupeKey: "sync-err:1" });
  await wait();
  assert.equal(regionsB.assertive.textContent, "Sem conexão");
});

test("modelsControl updates progress in place, retains focus on Cancelar download across ticks, and announces completion", async (t) => {
  const originalInvoke = internals.invoke;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "flow_models_diagnostic") return null;
    return originalInvoke(cmd, args);
  });

  const regions = ensureLiveRegions(doc);
  assert.ok(regions);
  const host = root();
  doc.body.append(host);

  const ctx = {
    status: {
      models: { whisper: { state: "missing" }, whisperMb: 1066 },
    },
  };
  const el = modelsControl(ctx, undefined, "whisper");
  el.isConnected = true;
  host.append(el);
  await settle();

  // Focus Download button before entering downloading state
  const downloadBtn = el.querySelector(
    '[data-focus-key="model-download-whisper"]',
  );
  assert.ok(downloadBtn, "download button has stable data-focus-key");
  downloadBtn.focus();
  assert.equal(doc.activeElement, downloadBtn);

  // Transition missing -> downloading
  emit("speech-models", {
    whisper: { state: "downloading", fraction: 0.1 },
    whisperMb: 1066,
  });
  await settle();

  const bar = el.querySelector(".hub-progress");
  assert.ok(bar, "keeps .hub-progress class");
  assert.equal(bar.getAttribute("role"), "progressbar");
  assert.equal(bar.getAttribute("aria-valuemin"), "0");
  assert.equal(bar.getAttribute("aria-valuemax"), "100");
  assert.equal(bar.getAttribute("aria-valuenow"), "10");
  assert.equal(bar.getAttribute("aria-valuetext"), "10 %");
  assert.ok(bar.getAttribute("aria-label"), "progressbar has accessible name");

  const cancelBtn = el.querySelector('[data-focus-key="model-cancel-whisper"]');
  assert.ok(cancelBtn, "cancel button has stable data-focus-key");
  assert.equal(
    doc.activeElement,
    cancelBtn,
    "focus moves predictably to Cancelar download when download starts",
  );

  await wait();
  assert.equal(regions.polite.textContent, "Baixando modelo de voz");

  // Repeated speech-models ticks must update in place without replacing cancelBtn or dropping focus
  for (const fraction of [0.25, 0.5, 0.78]) {
    emit("speech-models", {
      whisper: { state: "downloading", fraction },
      whisperMb: 1066,
    });
    await settle();
    assert.equal(
      el.querySelector('[data-focus-key="model-cancel-whisper"]'),
      cancelBtn,
      "cancel button DOM node is preserved in place",
    );
    assert.equal(
      doc.activeElement,
      cancelBtn,
      "keyboard focus stays on Cancelar download across ticks",
    );
    assert.equal(
      bar.getAttribute("aria-valuenow"),
      String(Math.round(fraction * 100)),
    );
  }

  // Transition downloading -> ready announces completion politely and keeps focus inside control
  emit("speech-models", {
    whisper: { state: "ready" },
    whisperMb: 1066,
  });
  await settle();
  await wait();
  assert.equal(regions.polite.textContent, "Modelo de voz instalado");
  const installedBtn = el.querySelector(
    '[data-focus-key="model-installed-whisper"]',
  );
  assert.ok(installedBtn);
  assert.equal(doc.activeElement, installedBtn);

  // Repeated failed redraws deduplicate via flow-model-error:whisper
  emit("speech-models", {
    whisper: { state: "failed", error: "Conexão encerrada" },
    whisperMb: 1066,
  });
  await settle();
  await wait();
  assert.equal(regions.assertive.textContent, "Conexão encerrada");

  regions.assertive.textContent = "sentinel";
  emit("speech-models", {
    whisper: { state: "failed", error: "Conexão encerrada" },
    whisperMb: 1066,
  });
  await settle();
  await wait();
  assert.equal(
    regions.assertive.textContent,
    "sentinel",
    "repeated failed redraw with same error does not re-announce",
  );

  // Verify all five Hub pages mount modelsControl
  const here = dirname(fileURLToPath(import.meta.url));
  const pagesDir = join(here, "..", "src", "hub", "pages");
  for (const file of [
    "flowsettings.ts",
    "onboarding.ts",
    "voice.ts",
    "notes.ts",
    "dictation.ts",
  ]) {
    const src = readFileSync(join(pagesDir, file), "utf8");
    assert.match(src, /modelsControl\(/, `${file} mounts modelsControl`);
  }
});

test("buildUpdate exposes progressbar, announces phases via live-region, and moves focus to status fallback when busy", async (t) => {
  const originalInvoke = internals.invoke;
  const OUT = {
    ...NO_UPDATE,
    consent: true,
    current: "0.7.59",
    latest: {
      version: "0.7.60",
      headline: "Melhorias",
      pageUrl:
        "https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.60",
    },
    canInstall: true,
  };
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "update_status") return { ...OUT };
    return originalInvoke(cmd, args);
  });

  await Updates.register({ alert() {}, collapse() {}, emote() {} });
  const regions = ensureLiveRegions(doc);
  assert.ok(regions);

  const view = buildUpdate();
  doc.body.append(view.el);
  emit("update-status", { ...OUT, phase: { kind: "idle" } });
  view.sync();

  const bar = view.el.querySelector(".update-bar");
  const line = view.el.querySelector(".update-line");
  const title = view.el.querySelector(".title");
  assert.ok(bar && line && title);
  assert.equal(bar.getAttribute("role"), "progressbar");
  assert.equal(bar.getAttribute("aria-valuemin"), "0");
  assert.equal(bar.getAttribute("aria-valuemax"), "100");
  assert.equal(bar.getAttribute("aria-labelledby"), title.id);
  assert.equal(line.getAttribute("aria-live"), "off");
  assert.equal(line.getAttribute("tabindex"), "-1");

  // Focus "Update now" button, then enter downloading phase (clears .actions)
  const installBtn = view.el.querySelector('[data-focus-key="update-install"]');
  assert.ok(installBtn);
  installBtn.focus();
  assert.equal(doc.activeElement, installBtn);

  emit("update-status", {
    ...OUT,
    phase: { kind: "downloading", fraction: 0.35 },
  });
  view.sync();

  assert.equal(bar.style.display, "");
  assert.equal(bar.getAttribute("aria-valuenow"), "35");
  assert.notEqual(
    doc.activeElement,
    doc.body,
    "focus never drops to document.body when busy clears action buttons",
  );
  assert.equal(
    doc.activeElement,
    line,
    "focus moves to focusable status line fallback",
  );
  await wait();
  assert.match(regions.polite.textContent, /35 %/);

  // Verifying phase switches progressbar to indeterminate and announces politely
  emit("update-status", { ...OUT, phase: { kind: "verifying" } });
  view.sync();
  assert.equal(bar.hasAttribute("aria-valuenow"), false);
  assert.ok(bar.getAttribute("aria-valuetext"));
  await wait();
  assert.equal(regions.polite.textContent, line.textContent);

  // Installing phase keeps progressbar indeterminate and announces politely
  emit("update-status", { ...OUT, phase: { kind: "installing" } });
  view.sync();
  assert.equal(bar.hasAttribute("aria-valuenow"), false);
  assert.ok(bar.getAttribute("aria-valuetext"));
  await wait();
  assert.equal(regions.polite.textContent, line.textContent);

  // Error phase sets role="alert", announces assertively, and exposes focusable recovery buttons
  emit("update-status", {
    ...OUT,
    phase: { kind: "error", message: "Falha ao verificar assinatura." },
  });
  view.sync();
  assert.equal(line.getAttribute("role"), "alert");
  assert.equal(line.getAttribute("aria-live"), "off");
  await wait();
  assert.equal(regions.assertive.textContent, "Falha ao verificar assinatura.");
  assert.ok(view.el.querySelector('[data-focus-key="update-error-retry"]'));
  assert.ok(view.el.querySelector('[data-focus-key="update-error-github"]'));
  assert.ok(view.el.querySelector('[data-focus-key="update-error-ok"]'));
});

test("buildUploading exposes progressbar linked to .up-name and announces start and completion", async () => {
  const prevFile = State.droppedFile;
  const prevProgress = State.uploadProgress;
  try {
    const regions = ensureLiveRegions(doc);
    assert.ok(regions);

    const view = buildUploading();
    doc.body.append(view.el);

    const label = view.el.querySelector(".up-name");
    const track = view.el.querySelector(".up-track");
    assert.ok(label && track);
    assert.ok(label.id, ".up-name has an id for aria-labelledby");
    assert.equal(track.getAttribute("role"), "progressbar");
    assert.equal(track.getAttribute("aria-valuemin"), "0");
    assert.equal(track.getAttribute("aria-valuemax"), "100");
    assert.equal(track.getAttribute("aria-labelledby"), label.id);

    State.droppedFile = { name: "relatorio.pdf", path: "/tmp/relatorio.pdf" };
    State.uploadProgress = 0.2;
    view.sync();
    assert.equal(track.getAttribute("aria-valuenow"), "20");
    assert.equal(track.getAttribute("aria-valuetext"), "20 %");
    await wait();
    assert.match(regions.polite.textContent, /relatorio\.pdf/);

    State.uploadProgress = 0.65;
    view.sync();
    assert.equal(track.getAttribute("aria-valuenow"), "65");
    assert.equal(track.getAttribute("aria-valuetext"), "65 %");

    State.uploadProgress = 1;
    view.sync();
    assert.equal(track.getAttribute("aria-valuenow"), "100");
    assert.equal(track.getAttribute("aria-valuetext"), "100 %");
    await wait();
    assert.match(regions.polite.textContent, /relatorio\.pdf/);

    // Subsequent sync at 100% does not re-announce completion
    regions.polite.textContent = "sentinel";
    view.sync();
    await wait();
    assert.equal(regions.polite.textContent, "sentinel");

    // Dropping a new file resets the controller and announces start again
    State.droppedFile = { name: "planilha.xlsx", path: "/tmp/planilha.xlsx" };
    State.uploadProgress = 0.1;
    view.sync();
    assert.equal(track.getAttribute("aria-valuenow"), "10");
    await wait();
    assert.match(regions.polite.textContent, /planilha\.xlsx/);
  } finally {
    State.droppedFile = prevFile;
    State.uploadProgress = prevProgress;
  }
});
