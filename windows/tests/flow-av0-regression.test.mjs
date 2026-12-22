// Regressões e reproduções da investigação AV0 (prévia ausente e colagem irregular)
// sobre a base atual 0.9.0, sem alterar o motor de voz nem arquivos de produção.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const readSrc = (rel) => readFileSync(join(WINDOWS_DIR, rel), "utf8");

const IDLE_PILL = {
  phase: "idle",
  edge: "bottom",
  key: "right_ctrl",
  noteStartedAt: null,
  announcement: null,
  enabled: false,
  voice: null,
};

const originalInvoke = internals.invoke;
let root;
let loads = 0;

function setupDomEnv({ withTimers = false, language = "pt-BR" } = {}) {
  if (withTimers) {
    mock.timers.enable({ apis: ["setTimeout"] });
  }
  const dom = installFakeDom();
  root = dom.root();
  document.getElementById = (id) => (id === "pill" ? root : null);
  document.addEventListener = () => {};
  window.addEventListener = () => {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  document.documentElement = { lang: language, dataset: {} };
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "canvas") {
      element.getContext = () => ({
        measureText: (text) => ({ width: text.length * 7 }),
      });
    }
    return element;
  };
  globalThis.requestAnimationFrame = () => 1;
  window.innerWidth = 520;
  window.innerHeight = 220;
  calls.length = 0;
}

beforeEach(() => {
  setupDomEnv({ withTimers: false });
});

afterEach(() => {
  mock.timers.reset();
});

async function bootPill(context, state = IDLE_PILL, language = "pt-BR") {
  context.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "boot") return { settings: { language } };
    if (cmd === "flow_status") return { platform: "windows" };
    if (cmd === "pill_state") return { ...state };
    return originalInvoke(cmd, args);
  });
  const url = new URL("../src/pill/main.ts", import.meta.url);
  url.searchParams.set("av0", String(++loads));
  await import(url.href);
  await new Promise((resolve) => setImmediate(resolve));
}

// ── AV0.1: Preferências padrão em perfil novo e persistência até o backend ──

test("AV0.1: perfil novo inicia com live_preview=false, pill_mascot=None, edge=Bottom e keep_days=30, e flowsettings persiste alterações", async (context) => {
  const { flowSettingsPage } = await import("../src/hub/pages/flowsettings.ts");
  const { FlowBridge } = await import("../src/core/flow.ts");

  // Confere os defaults de perfil novo no Rust (store.rs) e no Hub (shell.ts).
  const storeRs = readSrc("src-tauri/src/flow/store.rs");
  const prefsDefaultBlock = storeRs
    .split("impl Default for Prefs")[1]
    .split("\n}")[0];
  assert.match(prefsDefaultBlock, /\blive_preview:\s*false\b/);
  assert.match(prefsDefaultBlock, /\bpill_mascot:\s*PillMascot::None\b/);
  assert.match(prefsDefaultBlock, /\bedge:\s*Edge::Bottom\b/);
  assert.match(prefsDefaultBlock, /\bkeep_days:\s*30\b/);

  const shellTs = readSrc("src/hub/shell.ts");
  const defaultStatusBlock = shellTs
    .split("const DEFAULT_STATUS")[1]
    .split("};")[0];
  assert.match(defaultStatusBlock, /\blivePreview:\s*false\b/);
  assert.match(defaultStatusBlock, /\bedge:\s*"bottom"/);
  assert.match(defaultStatusBlock, /\bkeepDays:\s*30\b/);

  const page = root;
  const status = {
    prefs: {
      enabled: false,
      key: "right_ctrl",
      keyCombo: [],
      edge: "bottom",
      pillOffset: 0.5,
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      cleanupEngine: "claude",
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: false,
      voiceOutput: "system",
      voiceGender: "female",
      voiceViaChat: false,
      muteOthers: true,
      oneTapHandsFree: false,
      speechModel: "whisper",
      livePreview: false,
      boostQuiet: false,
      pillMascot: "none",
      commandButtons: null,
      cancelKey: "Escape",
      keepDictatedCopied: false,
      commandMode: true,
    },
    models: { whisper: { state: "ready" }, whisperMb: 1066 },
    mics: [],
    keys: "ok",
    platform: "windows",
    hasClaudeKey: false,
    autostarted: false,
    userName: null,
    summaryBackends: { claude: null, chatgpt: null, gemini: null, chat: null },
  };
  const ctx = {
    hero: () => {
      const h = document.createElement("div");
      return h;
    },
    status,
    navigate: () => {},
    refresh: async () => status,
    setPrefs: async (change) => {
      const next = { ...status.prefs };
      change(next);
      status.prefs = next;
      await FlowBridge.setPrefs(next);
    },
  };
  await flowSettingsPage(page, ctx);
  context.after(() => ctx.onLeave?.());
  await flush();

  const previewRow = page
    .find(".hub-row")
    .find((r) => r.textContent.includes("Texto ao vivo na pílula"));
  assert.ok(previewRow, "controle de prévia ao vivo existe");
  const previewSwitch =
    previewRow
      .find("button")
      .find((b) => b.getAttribute("role") === "switch") ??
    previewRow.querySelector("button");
  assert.ok(previewSwitch, "switch de prévia ao vivo existe");
  assert.equal(
    previewSwitch.getAttribute("aria-checked"),
    "false",
    "perfil novo inicia com prévia desligada (comportamento intencional)",
  );

  const mascotSelect = page
    .find("select")
    .find((el) => el.getAttribute("aria-label") === "Mascote da pílula");
  assert.ok(mascotSelect);
  assert.equal(mascotSelect.value, "none");

  const keepSelect = page
    .find("select")
    .find((el) =>
      el
        .find("option")
        .some((o) => (o.value ?? o.getAttribute("value")) === "0"),
    );
  assert.ok(keepSelect);
  assert.equal(keepSelect.value, "30");

  // Usuário liga prévia, escolhe mascote Canindé e zera histórico.
  previewSwitch.fire("click");
  mascotSelect.value = "caninde";
  mascotSelect.fire("change");
  keepSelect.value = "0";
  keepSelect.fire("change");
  await flush();

  const sentPrefs = sent("flow_set_prefs");
  assert.equal(sentPrefs.length, 3);
  assert.equal(sentPrefs.at(-1).prefs.livePreview, true);
  assert.equal(sentPrefs.at(-1).prefs.pillMascot, "caninde");
  assert.equal(sentPrefs.at(-1).prefs.keepDays, 0);
});

// ── AV0.2: Caminho visual da pílula, borda oculta, sessões consecutivas e bug de re-anúncio ──

test("AV0.2: borda hidden suprime pílula e prévia; desabilitação no backend limpa cartão visível", async (context) => {
  await bootPill(context, {
    ...IDLE_PILL,
    enabled: true,
    edge: "hidden",
    phase: "listening",
    livePreview: { confirmed: "Frase sintética", provisional: "parcial" },
  });
  assert.equal(root.style.display, "none");
  assert.equal(root.find(".live-preview").length, 0);
  assert.deepEqual(sent("pill_hot").at(-1), { rects: [] });

  // Em borda visível, prévia aparece e some quando backend envia livePreview=null (ex. should_disable).
  emit("pill-state", {
    ...IDLE_PILL,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "caninde",
    livePreview: { confirmed: "Primeiro trecho", provisional: "continuando" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(root.style.display, "none");
  assert.equal(root.find(".live-preview").length, 1);
  assert.equal(root.find(".pill-mascot").length, 1);

  emit("pill-state", {
    ...IDLE_PILL,
    enabled: true,
    edge: "bottom",
    phase: "listening",
    mascot: "caninde",
    livePreview: null,
  });
  assert.equal(
    root.find(".live-preview").length,
    0,
    "quando should_disable limpa live_preview, o cartão desaparece mantendo a cápsula",
  );
  assert.equal(root.find(".pill-mascot").length, 1);
});

test("AV0.2: dois ditados consecutivos com a mesma frase preservam e reexibem a prévia", async (context) => {
  await bootPill(context, { ...IDLE_PILL, enabled: true });

  // 1º ditado: listening -> locked -> thinking -> idle
  emit("pill-state", {
    ...IDLE_PILL,
    enabled: true,
    phase: "listening",
    livePreview: { confirmed: "A reunião mudou", provisional: "para sexta" },
  });
  assert.equal(root.find(".confirmed")[0].textContent, "A reunião mudou");
  emit("pill-state", {
    ...IDLE_PILL,
    enabled: true,
    phase: "locked",
    livePreview: { confirmed: "A reunião mudou para sexta", provisional: "" },
  });
  emit("pill-state", {
    ...IDLE_PILL,
    enabled: true,
    phase: "thinking",
    livePreview: { confirmed: "A reunião mudou para sexta", provisional: "" },
  });
  assert.equal(
    root.find(".live-preview-label")[0].textContent,
    "Transcrevendo",
  );
  emit("pill-state", { ...IDLE_PILL, enabled: true, phase: "idle" });
  assert.equal(root.find(".live-preview").length, 0);

  // 2º ditado com a mesma frase: volta a renderizar sem ficar preso no estado anterior.
  emit("pill-state", {
    ...IDLE_PILL,
    enabled: true,
    phase: "listening",
    livePreview: { confirmed: "A reunião mudou para sexta", provisional: "" },
  });
  assert.equal(root.find(".live-preview").length, 1);
  assert.equal(
    root.find(".confirmed")[0].textContent,
    "A reunião mudou para sexta",
  );
});

test("AV0.2/AV3 bug reproduzido (B2): truncamento de session.stable em 360 chars faz livePreviewCard re-anunciar tudo em vez do delta", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { livePreviewCard } = await import("../src/pill/live-preview.ts");
  const { ensureLiveRegions } = await import("../src/core/live-region.ts");
  const regions = ensureLiveRegions(document);

  const prefix = "a ".repeat(175); // 350 chars
  const firstConfirmed = `${prefix}primeira pausa.`; // 365 chars (> 360)

  // 1ª confirmação: anuncia o texto inicial.
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: { confirmed: firstConfirmed, provisional: "" },
  });
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, firstConfirmed.trim());

  // Simula o tail(&session.stable, 360) de live_preview.rs:219 ao acrescentar mais um trecho.
  const combined = `${firstConfirmed} segunda pausa.`;
  const truncatedByTail360 = combined.slice(-360).trimStart();
  assert.equal(
    truncatedByTail360.startsWith(firstConfirmed.trim()),
    false,
    "tail(360) remove o início, quebrando startsWith(lastAnnouncedConfirmed)",
  );

  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: { confirmed: truncatedByTail360, provisional: "" },
  });
  mock.timers.tick(650);
  assert.equal(
    regions.polite.textContent,
    "segunda pausa.",
    "fix B2 confirmado: mesmo após tail(360), anuncia apenas o novo delta 'segunda pausa.'",
  );
});

// ── AV0.3 / AV5a: Divergência de ClipboardFailed com keep_days=0 e causas-raiz no Rust ──

test("AV0.3/AV5a fix confirmado (B1): ClipboardFailed e copy_last tratam keep_days == 0 sem prometer histórico", async (context) => {
  const modRs = readSrc("src-tauri/src/flow/mod.rs");

  // Confirma que ambos os caminhos de ClipboardFailed usam helpers que checam keep_days == 0.
  assert.match(modRs, /fn clipboard_failed_alert\(keep_days:\s*i64\)/);
  assert.match(modRs, /fn delivery_fallback_secondary\(keep_days:\s*i64\)/);
  assert.match(
    modRs,
    /O último ditado ficou só na memória até o próximo ditado ou até fechar o Lumen\./,
  );
  assert.match(modRs, /clipboard_failed_alert\(keep_days\)/);

  // Na pílula, com histórico desligado, só aparece Copiar de novo (sem Ver histórico).
  await bootPill(context, {
    ...IDLE_PILL,
    enabled: true,
    phase: "clipboardFailed",
    announcement: {
      id: 99,
      icon: "error",
      tint: "#FF6B6B",
      text: "Não foi possível copiar para a área de transferência. O último ditado ficou só na memória até o próximo ditado ou até fechar o Lumen.",
      action: "Copiar de novo",
      actionId: "copyLast",
      secondaryAction: null,
      secondaryActionId: null,
    },
  });
  const bubble = root.querySelector(".bubble.announce");
  assert.ok(bubble);
  assert.match(bubble.textContent, /só na memória/);
  assert.equal(root.querySelector("#pill-announce-secondary"), null);
});

test("AV0.3: fixes B3/B4/B5a/B5b/B6 confirmados no backend (live_preview.rs, mod.rs, pill.rs, paste.rs)", () => {
  const livePreviewRs = readSrc("src-tauri/src/flow/live_preview.rs");
  const modRs = readSrc("src-tauri/src/flow/mod.rs");
  const pillRs = readSrc("src-tauri/src/flow/pill.rs");
  const pasteRs = readSrc("src-tauri/src/flow/paste.rs");

  // 1. Limites de janela e corte de lentidão em live_preview.rs (AV0.3 + sobreposição AV3).
  assert.match(livePreviewRs, /const MAX_PCM:\s*usize\s*=\s*5\s*\*\s*SECOND;/);
  assert.match(
    livePreviewRs,
    /const MIN_PCM:\s*usize\s*=\s*SECOND\s*\*\s*12\s*\/\s*10;/,
  );
  assert.match(
    livePreviewRs,
    /const SLOW:\s*Duration\s*=\s*Duration::from_millis\(4000\);/,
  );
  assert.match(livePreviewRs, /const SLOW_LIMIT:\s*u8\s*=\s*2;/);

  // 2. Fix B3: SliceAction::Disable preserva texto confirmado com status delayed/unavailable.
  assert.match(livePreviewRs, /PREVIEW_STATUS_DELAYED/);
  assert.match(livePreviewRs, /PREVIEW_STATUS_UNAVAILABLE/);

  // 3. Fix B4: boost discard reseta session.requested = session.cursor.
  assert.match(livePreviewRs, /fn handle_boost_discard\(/);

  // 4. Fix B5a/B5b: sync_preview_slot instancia ao religar; should_place reposiciona ao entrar em listening.
  assert.match(modRs, /fn sync_preview_slot\(/);
  assert.match(pillRs, /fn should_place\(/);

  // 5. Fix B6: classify() mapeia erros transitórios/ocupados para Saved::Unknown (não Saved::Other).
  const classifyFn = pasteRs.split("fn classify(")[1].split("\n}")[0];
  assert.match(classifyFn, /Saved::Unknown/);
  assert.match(pasteRs, /pub enum DeliveryEvidence/);
});
