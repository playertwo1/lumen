import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDom } from "./fakedom.mjs";
import { setLanguage } from "../src/i18n/i18n.ts";
import { ensureLiveRegions } from "../src/core/live-region.ts";
import {
  computeConfirmedDelta,
  livePreviewCard,
  resetLivePreviewState,
} from "../src/pill/live-preview.ts";

beforeEach(() => {
  installFakeDom();
  resetLivePreviewState();
});

afterEach(() => {
  mock.timers.reset();
});

const state = {
  phase: "listening",
  edge: "bottom",
  livePreview: { confirmed: "A reunião mudou.", provisional: "<amanhã>" },
};

test("the pill displays confirmed and provisional speech as plain text", () => {
  const card = livePreviewCard(state);
  assert.ok(card);
  assert.equal(card.className, "live-preview");
  assert.equal(card.getAttribute("role"), "region");
  assert.equal(card.getAttribute("aria-label"), "Prévia do ditado");
  assert.equal(card.getAttribute("aria-live"), null);
  const [first, second] = card.find("span");
  assert.equal(first.className, "confirmed");
  assert.equal(first.textContent, "A reunião mudou.");
  assert.equal(second.className, "provisional");
  assert.equal(second.textContent, " <amanhã>");
  assert.equal(card.find("button").length, 0);
});

test("preview stays visible while thinking with Transcrevendo label and is absent when hidden, idle, or failed", () => {
  for (const phase of ["idle", "failed"])
    assert.equal(livePreviewCard({ ...state, phase }), null);
  assert.equal(livePreviewCard({ ...state, edge: "hidden" }), null);
  assert.equal(livePreviewCard({ ...state, livePreview: null }), null);

  const locked = livePreviewCard({ ...state, phase: "locked" });
  assert.ok(locked);
  assert.equal(locked.find(".live-preview-label")[0].textContent, "Ouvindo");

  const thinking = livePreviewCard({ ...state, phase: "thinking" });
  assert.ok(thinking);
  assert.equal(
    thinking.find(".live-preview-label")[0].textContent,
    "Transcrevendo",
  );
  assert.equal(thinking.find(".confirmed")[0].textContent, "A reunião mudou.");
});

test("commandMode false preserves dictation class, aria-label, and status labels", () => {
  for (const [phase, expectedLabel] of [
    ["listening", "Ouvindo"],
    ["locked", "Ouvindo"],
    ["thinking", "Transcrevendo"],
  ]) {
    const card = livePreviewCard({ ...state, phase, commandMode: false });
    assert.ok(card);
    assert.equal(card.className, "live-preview");
    assert.equal(card.getAttribute("aria-label"), "Prévia do ditado");
    assert.equal(
      card.find(".live-preview-label")[0].textContent,
      expectedLabel,
    );
  }
});

test("commandMode true adds command-mode class and localizes aria-label and status labels across phases", () => {
  try {
    setLanguage("en");
    for (const [phase, expectedLabel] of [
      ["listening", "Command mode"],
      ["locked", "Command mode"],
      ["thinking", "Transforming…"],
    ]) {
      const card = livePreviewCard({ ...state, phase, commandMode: true });
      assert.ok(card);
      assert.equal(card.className, "live-preview command-mode");
      assert.equal(card.getAttribute("aria-label"), "Command mode preview");
      assert.equal(
        card.find(".live-preview-label")[0].textContent,
        expectedLabel,
      );
    }

    setLanguage("pt-BR");
    for (const [phase, expectedLabel] of [
      ["listening", "Modo Comando"],
      ["locked", "Modo Comando"],
      ["thinking", "Transformando…"],
    ]) {
      const card = livePreviewCard({ ...state, phase, commandMode: true });
      assert.ok(card);
      assert.equal(card.className, "live-preview command-mode");
      assert.equal(card.getAttribute("aria-label"), "Prévia do Modo Comando");
      assert.equal(
        card.find(".live-preview-label")[0].textContent,
        expectedLabel,
      );
    }
  } finally {
    setLanguage("en");
  }
});

test("B2 fix: tail(360) prefix trimming announces only the new delta via overlap or confirmedOffset", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const regions = ensureLiveRegions(document);

  const prefix = "a ".repeat(175); // 350 chars
  const firstConfirmed = `${prefix}primeira pausa.`; // 365 chars

  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 10,
      seq: 1,
      confirmed: firstConfirmed,
      provisional: "",
      confirmedOffset: firstConfirmed.length,
    },
  });
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, firstConfirmed.trim());

  // Tail trimmed to 360 chars after adding " segunda pausa."
  const combined = `${firstConfirmed} segunda pausa.`;
  const truncated = combined.slice(-360).trimStart();
  regions.polite.textContent = "";

  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 10,
      seq: 2,
      confirmed: truncated,
      provisional: "",
      confirmedOffset: combined.length,
    },
  });
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, "segunda pausa.");

  // Also works via suffix-prefix overlap fallback when confirmedOffset is omitted
  const combined2 = `${combined} terceira pausa.`;
  const truncated2 = combined2.slice(-360).trimStart();
  regions.polite.textContent = "";
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 10,
      seq: 3,
      confirmed: truncated2,
      provisional: "",
    },
  });
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, "terceira pausa.");

  // Pure helper also computes delta when jump > 360 chars relies on confirmedOffset
  assert.equal(
    computeConfirmedDelta("texto antigo", "texto novo inteiro", 365, 12, 385),
    "texto novo inteiro",
  );
});

test("AV3.2: ignores events with seq lower than the last seq of the same sessionId and resets on new sessionId", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const regions = ensureLiveRegions(document);

  const c1 = livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 7,
      seq: 3,
      confirmed: "Trecho mais novo",
      provisional: "",
    },
  });
  assert.ok(c1);
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, "Trecho mais novo");

  // Out-of-order seq=2 in session 7 is ignored
  regions.polite.textContent = "";
  const stale = livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 7,
      seq: 2,
      confirmed: "Trecho antigo",
      provisional: "",
    },
  });
  assert.equal(stale, null);
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, "");

  // New sessionId=8 accepts seq=1 again
  const c2 = livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 8,
      seq: 1,
      confirmed: "Nova sessão",
      provisional: "",
    },
  });
  assert.ok(c2);
  mock.timers.tick(650);
  assert.equal(regions.polite.textContent, "Nova sessão");
});

test("AV3.3: delayed and unavailable statuses render clear labels while preserving confirmed text", () => {
  const delayed = livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      confirmed: "A reunião mudou",
      provisional: "para sexta",
      status: "delayed",
    },
  });
  assert.ok(delayed);
  assert.equal(delayed.dataset.previewStatus, "delayed");
  assert.equal(
    delayed.find(".live-preview-status")[0].textContent,
    "Prévia atrasada",
  );
  assert.equal(delayed.find(".confirmed")[0].textContent, "A reunião mudou");

  const unavailable = livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      confirmed: "A reunião mudou",
      provisional: "",
      status: "unavailable",
    },
  });
  assert.ok(unavailable);
  assert.equal(unavailable.dataset.previewStatus, "unavailable");
  assert.equal(
    unavailable.find(".live-preview-status")[0].textContent,
    "Prévia indisponível",
  );
  assert.equal(
    unavailable.find(".confirmed")[0].textContent,
    "A reunião mudou",
  );
});

test("status badges (Prévia atrasada / Prévia indisponível) announce politely even when confirmed deltas arrive in the same 600 ms window", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const regions = ensureLiveRegions(document);
  assert.ok(regions);

  // Initial confirmed delta commits immediately on the polite role="status" region.
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 20,
      seq: 1,
      confirmed: "Bom dia",
      provisional: "",
      status: "active",
    },
  });
  mock.timers.tick(50);
  assert.equal(regions.polite.textContent, "Bom dia");
  assert.equal(regions.polite.getAttribute("role"), "status");

  // Status badge arrives within the 600 ms throttle window, followed by rapid confirmed deltas.
  mock.timers.tick(100); // t = 150
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 20,
      seq: 2,
      confirmed: "Bom dia",
      provisional: "pessoal",
      status: "delayed",
    },
  });

  mock.timers.tick(100); // t = 250
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 20,
      seq: 3,
      confirmed: "Bom dia pessoal",
      provisional: "",
      status: "delayed",
    },
  });

  mock.timers.tick(100); // t = 350
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 20,
      seq: 4,
      confirmed: "Bom dia pessoal tudo bem",
      provisional: "",
      status: "delayed",
    },
  });

  // At t = 600, the throttle timer fires and clears the live region before the 50 ms settle commit.
  mock.timers.tick(250);
  assert.equal(regions.polite.textContent, "");
  mock.timers.tick(50);
  assert.equal(regions.polite.textContent, "Prévia atrasada");
  assert.equal(regions.assertive.textContent, "");

  // Next queued entry ("live-preview:delta") flushes after COMMIT_SETTLE_MS (50) + throttleMs (600) = 650 ms from clear.
  mock.timers.tick(600);
  assert.equal(regions.polite.textContent, "");
  mock.timers.tick(50);
  assert.equal(regions.polite.textContent, "tudo bem");

  // Status transition delayed -> unavailable within 600 ms replaces the stale badge while preserving deltas.
  mock.timers.tick(650);
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 21,
      seq: 1,
      confirmed: "Primeiro trecho",
      provisional: "",
      status: "active",
    },
  });
  mock.timers.tick(50);
  assert.equal(regions.polite.textContent, "Primeiro trecho");

  mock.timers.tick(100);
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 21,
      seq: 2,
      confirmed: "Primeiro trecho",
      provisional: "",
      status: "delayed",
    },
  });

  mock.timers.tick(100);
  livePreviewCard({
    phase: "listening",
    edge: "bottom",
    livePreview: {
      sessionId: 21,
      seq: 3,
      confirmed: "Primeiro trecho segundo",
      provisional: "",
      status: "unavailable",
    },
  });

  mock.timers.tick(350);
  assert.equal(regions.polite.textContent, "");
  mock.timers.tick(50);
  assert.equal(regions.polite.textContent, "Prévia indisponível");
  assert.equal(regions.assertive.textContent, "");

  mock.timers.tick(600);
  assert.equal(regions.polite.textContent, "");
  mock.timers.tick(50);
  assert.equal(regions.polite.textContent, "segundo");
});

test("AV3.3: pill.css defines WCAG AA (>= 4.5:1) dark and light contrast for confirmed and provisional text", () => {
  const css = readFileSync(
    new URL("../src/pill/pill.css", import.meta.url),
    "utf8",
  );
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const hexLum = (hex) => {
    const n = hex.replace("#", "");
    const r = parseInt(n.slice(0, 2), 16);
    const g = parseInt(n.slice(2, 4), 16);
    const b = parseInt(n.slice(4, 6), 16);
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  };
  const contrast = (h1, h2) => {
    const [l1, l2] = [hexLum(h1), hexLum(h2)].sort((a, b) => b - a);
    return (l1 + 0.05) / (l2 + 0.05);
  };

  // Os valores podem vir de var() encadeado (pill.css -> tokens.css).
  // Resolve cada propriedade até um hex literal, com profundidade máxima de 5.
  const tokensCss = readFileSync(
    new URL("../src/tokens.css", import.meta.url),
    "utf8",
  );
  const pillRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(";")
      .pop()
      .replace(/\s+/g, " ")
      .trim(),
    body: m[2],
  }));
  const declaredValue = (text, name) => {
    const m = text.match(new RegExp(`(?:^|[\\s{;])${name}:\\s*([^;]+);`, "m"));
    return m ? m[1].trim() : undefined;
  };
  const resolveVar = (name, scopeBody, depth = 0, chain = []) => {
    const path = [...chain, name].join(" -> ");
    if (chain.includes(name)) throw new Error(`var() cíclico: ${path}`);
    if (depth > 5) throw new Error(`var() acima de 5 níveis: ${path}`);
    const value =
      declaredValue(scopeBody, name) ?? declaredValue(tokensCss, name);
    if (value === undefined) throw new Error(`${name} não resolvido (${path})`);
    const ref = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
    return ref
      ? resolveVar(ref[1], scopeBody, depth + 1, [...chain, name])
      : value.toLowerCase();
  };
  const darkRule = pillRules.find(
    (r) => r.selector === "#pill" && r.body.includes("--pill-confirmed:"),
  );
  const lightRuleBody = css.match(
    /@media \(prefers-color-scheme: light\)\s*\{\s*#pill\[data-pill-theme="system"\]\s*\{([^}]*)\}/,
  )?.[1];
  assert.ok(darkRule, "pill.css: bloco #pill (escuro) não encontrado");
  assert.ok(
    lightRuleBody,
    'pill.css: bloco @media (prefers-color-scheme: light) #pill[data-pill-theme="system"] não encontrado',
  );

  assert.equal(resolveVar("--pill-confirmed", darkRule.body), "#f5f6f8");
  assert.equal(resolveVar("--pill-provisional", darkRule.body), "#a6abb4");
  assert.ok(contrast("#f5f6f8", "#0b0c0f") >= 4.5);
  assert.ok(contrast("#a6abb4", "#0b0c0f") >= 4.5);

  assert.equal(resolveVar("--pill-confirmed", lightRuleBody), "#151619");
  assert.equal(resolveVar("--pill-provisional", lightRuleBody), "#525866");
  assert.ok(contrast("#151619", "#ffffff") >= 4.5);
  assert.ok(contrast("#525866", "#ffffff") >= 4.5);
});
