// Semantic HTML landmarks, heading hierarchy, QR alt text, and shared canvas/SVG accessibility helpers.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeDom } from "./fakedom.mjs";
import { flush, makeCtxFor } from "./helpers.mjs";
import { internals, resetCalls } from "./tauri.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WINDOWS = join(here, "..");

const dom = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener ??= () => {};
document.documentElement = { lang: "en", dataset: {} };
document.visibilityState = "hidden";
window.addEventListener = () => {};
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

const { srOnly, statusBadge } = await import("../src/views/a11y.ts");
const { decorativeCanvas, h, informativeCanvas, labelCanvas } = await import(
  "../src/views/dom.ts"
);
const {
  decorativeCanvas: hubDecorativeCanvas,
  icon,
  informativeCanvas: hubInformativeCanvas,
  label,
  srOnly: hubSrOnly,
  statusBadge: hubStatusBadge,
} = await import("../src/hub/ui.ts");
const { setLanguage, t, tl } = await import("../src/i18n/i18n.ts");
const { buildHeader } = await import("../src/views/views.ts");
const { buildPainel } = await import("../src/painel/painel.ts");
const { diaTab } = await import("../src/painel/aba-dia.ts");
const { glowCard, hero } = await import("../src/hub/hero.ts");
const { buildUpload } = await import("../src/views/upload.ts");
const { UploadCanvas } = await import("../src/upload/canvas.ts");
const { ensureLiveRegions } = await import("../src/core/live-region.ts");
const { resetMascotPreferences } = await import(
  "../src/lumen/mascots/index.ts"
);
const { ajudantesPage } = await import("../src/hub/pages/ajudantes.ts");
const { insightsPage } = await import("../src/hub/pages/insights.ts");
const { personagensPage } = await import("../src/hub/pages/personagens.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const { whatsappSection } = await import("../src/settings/whatsapp.ts");

const makeCtx = () => ({ ...makeCtxFor(dom.root)(), hero });

const originalInvoke = internals.invoke;

beforeEach(() => {
  resetCalls();
  internals.invoke = originalInvoke;
  setLanguage("en");
});

test("shared canvas helpers set ARIA attributes and support live language updates", () => {
  assert.equal(hubDecorativeCanvas, decorativeCanvas);
  assert.equal(hubInformativeCanvas, informativeCanvas);

  const dec = decorativeCanvas({ id: "dec-canvas", class: "bg" });
  assert.equal(dec.tagName, "CANVAS");
  assert.equal(dec.getAttribute("aria-hidden"), "true");
  assert.equal(dec.getAttribute("role"), null);

  const info = informativeCanvas(tl("Lumen companion"), { id: "bot-canvas" });
  assert.equal(info.tagName, "CANVAS");
  assert.equal(info.getAttribute("role"), "img");
  assert.equal(info.getAttribute("aria-label"), "Lumen companion");

  const existing = h("canvas", { id: "compass" });
  labelCanvas(existing, tl("Lumen compass"));
  assert.equal(existing.getAttribute("role"), "img");
  assert.equal(existing.getAttribute("aria-label"), "Lumen compass");

  setLanguage("pt-BR");
  assert.equal(info.getAttribute("aria-label"), t("Lumen companion"));
  assert.equal(existing.getAttribute("aria-label"), t("Lumen compass"));
});

test("srOnly and statusBadge helpers expose accessible text via .sr-only and support live Msg switching", () => {
  assert.equal(hubSrOnly, srOnly);
  assert.equal(hubStatusBadge, statusBadge);

  const hidden = srOnly("Não lida");
  assert.equal(hidden.tagName, "SPAN");
  assert.equal(hidden.className, "sr-only");
  assert.equal(hidden.textContent, "Não lida");
  assert.equal(hidden.getAttribute("aria-label"), null);
  assert.equal(hidden.getAttribute("role"), null);

  const liveHidden = srOnly(tl("Lumen companion"));
  assert.equal(liveHidden.textContent, "Lumen companion");

  const dotBadge = statusBadge({
    class: "mail-triage-unread-dot",
    label: "Não lida",
  });
  assert.equal(dotBadge.tagName, "SPAN");
  assert.equal(dotBadge.className, "mail-triage-unread-dot");
  assert.equal(dotBadge.getAttribute("aria-label"), null);
  assert.equal(dotBadge.getAttribute("role"), null);
  assert.equal(dotBadge.querySelector('[aria-hidden="true"]'), null);
  const dotSr = dotBadge.querySelector(".sr-only");
  assert.ok(dotSr);
  assert.equal(dotSr.textContent, "Não lida");

  const glyphBadge = statusBadge({
    class: "mail-triage-flag-badge",
    visual: "★",
    label: tl("Lumen companion"),
    title: tl("Lumen compass"),
  });
  assert.equal(glyphBadge.tagName, "SPAN");
  assert.equal(glyphBadge.className, "mail-triage-flag-badge");
  assert.equal(glyphBadge.getAttribute("aria-label"), null);
  assert.equal(glyphBadge.getAttribute("role"), null);
  assert.equal(glyphBadge.getAttribute("title"), "Lumen compass");
  const visual = glyphBadge.querySelector('[aria-hidden="true"]');
  assert.ok(visual);
  assert.equal(visual.tagName, "SPAN");
  assert.equal(visual.textContent, "★");
  const glyphSr = glyphBadge.querySelector(".sr-only");
  assert.ok(glyphSr);
  assert.equal(glyphSr.textContent, "Lumen companion");

  setLanguage("pt-BR");
  assert.equal(liveHidden.textContent, t("Lumen companion"));
  assert.equal(glyphSr.textContent, t("Lumen companion"));
  assert.equal(glyphBadge.getAttribute("title"), t("Lumen compass"));
});

test("Hub sources never set aria-label on roleless h('div', ...) or h('span', ...) elements", () => {
  const hubDir = join(WINDOWS, "src/hub");
  const collectTsFiles = (dir) => {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collectTsFiles(full));
      else if (entry.name.endsWith(".ts")) out.push(full);
    }
    return out;
  };

  const extractObjectLiteral = (src, openBraceIdx) => {
    let depth = 0;
    let quote = null;
    for (let i = openBraceIdx; i < src.length; i++) {
      const ch = src[i];
      if (quote) {
        if (ch === "\\") {
          i++;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) return src.slice(openBraceIdx, i + 1);
      }
    }
    return src.slice(openBraceIdx);
  };

  const offenders = [];
  const callRe = /\bh\(\s*["'](div|span)["']\s*,\s*\{/g;
  for (const file of collectTsFiles(hubDir)) {
    const src = readFileSync(file, "utf8");
    for (const match of src.matchAll(callRe)) {
      const openBraceIdx = match.index + match[0].length - 1;
      const attrsObj = extractObjectLiteral(src, openBraceIdx);
      if (
        /["']aria-label["']\s*:/.test(attrsObj) &&
        !/(?:\brole|["']role["'])\s*:/.test(attrsObj)
      ) {
        const line = src.slice(0, match.index).split("\n").length;
        const rel = file.slice(WINDOWS.length + 1).replace(/\\/g, "/");
        offenders.push(`${rel}:${line} <${match[1]}>`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found roleless div/span with aria-label in windows/src/hub/: ${offenders.join(", ")}`,
  );
});

test("Hub label() renders h2 with .hub-label and hub.css resets heading margins", () => {
  const el = label("General");
  assert.equal(el.tagName, "H2");
  assert.equal(el.className, "hub-label");
  assert.equal(el.textContent, "General");

  const hubCss = readFileSync(join(WINDOWS, "src/hub/hub.css"), "utf8");
  assert.match(hubCss, /\.hub-label\s*\{[^}]*margin:\s*0;/);
  assert.match(hubCss, /\.tasks-google-title-wrap\s+h2\s*\{/);
  assert.doesNotMatch(hubCss, /\.tasks-google-title-wrap\s+h3\s*\{/);
});

test("Tasks page labels tasks-inspector aside and keeps h1 -> h2 heading hierarchy without h3 skip", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "tasks_state") {
      return {
        items: [
          {
            id: "t-1",
            title: "Revisar acessibilidade",
            notes: "",
            done: false,
            priority: "normal",
            dueDate: "2099-01-01",
            dueTimeMinutes: null,
            recurrence: null,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000,
            completedAt: null,
            subtasks: [],
          },
        ],
        sync: { status: "local", lastSyncAt: null, pending: 0, error: null },
        shortcuts: { morningHour: 9, afternoonHour: 14, eveningHour: 19 },
      };
    }
    if (cmd === "google_status")
      return {
        configured: true,
        connected: false,
        email: null,
        lastBackupAt: null,
      };
    return null;
  };

  const container = dom.root();
  const cleanups = [];
  await tasksPage(container, {
    onLeave(fn) {
      cleanups.push(fn);
    },
  });
  await flush();

  try {
    const aside = container.querySelector(".tasks-inspector");
    assert.ok(aside, "tasks-inspector aside should exist");
    assert.equal(aside.tagName, "ASIDE");
    assert.equal(aside.getAttribute("aria-label"), t("Task details"));

    const googleHeading = container
      .querySelector(".tasks-google-title-wrap")
      .find("H2")[0];
    assert.ok(googleHeading, "Google Calendar heading should be H2");
    assert.equal(
      container.find("H3").length,
      0,
      "Tasks page should not skip to H3",
    );

    const sectionHeadings = container.find(".tasks-sec-title");
    assert.ok(
      sectionHeadings.length > 0,
      "at least one task section heading should render",
    );
    for (const h2 of sectionHeadings) {
      assert.equal(h2.tagName, "H2");
    }
  } finally {
    for (const fn of cleanups) fn();
  }
});

test("Statistics page exposes continuous h1-h4 heading hierarchy and accessible daily chart label", async () => {
  const dailyEntries = Array.from({ length: 10 }, (_, idx) => {
    const day = String(idx + 1).padStart(2, "0");
    return [`2026-04-${day}`, (idx + 1) * 10];
  });
  internals.invoke = async (cmd) => {
    if (cmd === "flow_stats") {
      return {
        week: {
          words: 490,
          seconds: 300,
          dictations: 12,
          wordsPerMinute: 98,
          minutesSaved: 8,
        },
        month: {
          words: 550,
          seconds: 360,
          dictations: 15,
          wordsPerMinute: 92,
          minutesSaved: 10,
        },
        all: {
          words: 1200,
          seconds: 720,
          dictations: 30,
          wordsPerMinute: 100,
          minutesSaved: 20,
        },
        daily: dailyEntries,
        apps: { Code: 400, Browser: 150 },
      };
    }
    if (cmd === "agent_usage_read") {
      return {
        sourceAvailable: true,
        partial: false,
        daily: [{ date: "2026-04-10", tokens: 1200 }],
        projects: [{ project: "lumen", tokens: 1200 }],
        sessions: [
          {
            sessionId: "sess-1",
            date: "2026-04-10",
            project: "lumen",
            tokens: 1200,
          },
        ],
        history: [
          {
            sessionId: "sess-1",
            agent: "codex",
            project: "lumen",
            state: "done",
            lastActiveAt: "2026-04-10T12:00:00Z",
          },
        ],
      };
    }
    return null;
  };

  const container = dom.root();
  await insightsPage(container, makeCtx());
  await flush();

  const allTimeBtn = container
    .find("BUTTON")
    .find((b) => b.textContent === "All time");
  assert.ok(allTimeBtn, "All time history filter button should exist");
  allTimeBtn.fire("click");

  const headings = [...container.walk()].filter((el) =>
    /^H[1-6]$/.test(el.tagName),
  );
  assert.deepEqual(
    headings.map((el) => [el.tagName, el.textContent]),
    [
      ["H1", "Statistics"],
      ["H2", "Words per day"],
      ["H2", "Where you dictate"],
      ["H2", "Agent usage"],
      ["H3", "By day"],
      ["H3", "By project"],
      ["H3", "Recent sessions"],
      ["H3", "History"],
      ["H4", "lumen · 1"],
    ],
  );
  let prevLevel = 0;
  for (const el of headings) {
    const level = Number(el.tagName.slice(1));
    if (prevLevel > 0) {
      assert.ok(
        level <= prevLevel + 1,
        `Statistics page must not skip from H${prevLevel} to H${level}`,
      );
    }
    prevLevel = level;
  }

  const h4 = container.find("H4")[0];
  assert.ok(h4.classList.contains("hub-sub-heading"));
  assert.equal(h4.getAttribute("style"), null);

  const divTitles = container
    .find("DIV")
    .filter(
      (el) =>
        el.classList.contains("title") &&
        !(el.getAttribute("id") ?? "").startsWith("hub-row-title-"),
    );
  assert.equal(
    divTitles.length,
    0,
    "Statistics page must not use div.title for section or card headers",
  );

  const checkChart = (expectedPeriod, expectedTotal, expectedPeak) => {
    const bars = container.querySelector(".hub-bars");
    assert.ok(bars, "div.hub-bars should render");
    assert.equal(bars.getAttribute("role"), "img");
    const labelText = bars.getAttribute("aria-label") ?? "";
    assert.ok(labelText.includes(expectedPeriod), labelText);
    assert.ok(labelText.includes(expectedTotal), labelText);
    assert.ok(labelText.includes(expectedPeak), labelText);
    assert.doesNotMatch(labelText, /NaN/);

    const barEls = bars.find("I");
    assert.ok(barEls.length > 0, "visual bar elements should render");
    for (const bar of barEls) {
      assert.equal(bar.getAttribute("aria-hidden"), "true");
      assert.ok(bar.getAttribute("title"), "hover title tooltip must remain");
    }
    const axis = container.querySelector(".hub-axis");
    assert.ok(axis, "div.hub-axis should render");
    assert.equal(axis.getAttribute("aria-hidden"), "true");
  };

  // Default period is Month (all 10 entries: sum 550, peak 100)
  checkChart("Month", "550", "100");

  // Switch to Week (last 7 entries: 40..100 -> sum 490, peak 100)
  const weekBtn = container
    .find("BUTTON")
    .find((b) => b.textContent === "Week");
  assert.ok(weekBtn, "Week period button should exist");
  weekBtn.fire("click");
  checkChart("Week", "490", "100");

  // Switch to All (last 30 entries: sum 550, peak 100)
  const allBtn = container.find("BUTTON").find((b) => b.textContent === "All");
  assert.ok(allBtn, "All period button should exist");
  allBtn.fire("click");
  checkChart("All", "550", "100");

  // Empty / all-zero daily data reports no dictations without NaN
  internals.invoke = async (cmd) => {
    if (cmd === "flow_stats") {
      return {
        week: {
          words: 0,
          seconds: 0,
          dictations: 0,
          wordsPerMinute: 0,
          minutesSaved: 0,
        },
        month: {
          words: 0,
          seconds: 0,
          dictations: 0,
          wordsPerMinute: 0,
          minutesSaved: 0,
        },
        all: {
          words: 0,
          seconds: 0,
          dictations: 0,
          wordsPerMinute: 0,
          minutesSaved: 0,
        },
        daily: [
          ["2026-04-01", 0],
          ["2026-04-02", 0],
        ],
        apps: {},
      };
    }
    return null;
  };
  const emptyContainer = dom.root();
  await insightsPage(emptyContainer, makeCtx());
  await flush();
  const emptyBars = emptyContainer.querySelector(".hub-bars");
  assert.equal(emptyBars.getAttribute("role"), "img");
  assert.equal(
    emptyBars.getAttribute("aria-label"),
    "Words per day (Month): no dictations recorded.",
  );
});

test("Repository helpers page renders Repositories and Add a repository as h2 so expanded h3 nests cleanly", async () => {
  internals.invoke = async (cmd) => {
    if (cmd.startsWith("plugin:")) return undefined;
    if (cmd === "github_conta_estado") {
      return { fonte: "nenhuma", gh: "ausente", login: null, erro: null };
    }
    if (cmd === "github_conta_repos") return [];
    if (cmd === "ajudantes_listar") {
      return [
        {
          repo: "dono/repo",
          revisor: true,
          triagem: false,
          consertaCi: false,
          autonomo: false,
        },
      ];
    }
    if (cmd === "ajudantes_pastas") {
      return { sessoes: [], associacoes: [], semPasta: [] };
    }
    if (cmd === "ajudantes_atividade") {
      return { rodando: false, pendentes: 0, recentes: [] };
    }
    return null;
  };

  const container = dom.root();
  const ctx = makeCtx();
  await ajudantesPage(container, ctx);
  await flush();

  try {
    const expandBtn = container.querySelector(".aj-repo-header");
    assert.ok(expandBtn, "repository card header button should render");
    expandBtn.fire("click");
    await flush();

    const divAvTitles = container
      .find("DIV")
      .filter((el) => el.classList.contains("av-title"));
    assert.equal(
      divAvTitles.length,
      0,
      "Repository helpers page must not use div.av-title",
    );

    const headings = [...container.walk()].filter((el) =>
      /^H[1-6]$/.test(el.tagName),
    );
    assert.deepEqual(
      headings.map((el) => [el.tagName, el.textContent]),
      [
        ["H1", "Repository helpers"],
        ["H2", "Pull requests abertas"],
        ["H2", "Conectar com o GitHub"],
        ["H2", "Repositories"],
        ["H3", "Andamento das atividades"],
        ["H2", "Add a repository"],
      ],
    );

    const h2AvTitles = container
      .find("H2")
      .filter((el) => el.classList.contains("av-title"));
    assert.deepEqual(
      h2AvTitles.map((el) => el.textContent),
      ["Pull requests abertas", "Repositories", "Add a repository"],
    );

    let prevLevel = 0;
    for (const el of headings) {
      const level = Number(el.tagName.slice(1));
      if (prevLevel > 0) {
        assert.ok(
          level <= prevLevel + 1,
          `Repository helpers page must not skip from H${prevLevel} to H${level}`,
        );
      }
      prevLevel = level;
    }
  } finally {
    ctx.onLeave?.();
  }
});

test("Island header renders native header and labeled nav landmarks", () => {
  const header = buildHeader({
    setView() {},
    collapse() {},
    blip() {},
    toggleSound() {},
    openSettingsWindow() {},
    approve() {},
    deny() {},
    answerQuestion() {},
    sendPrompt() {},
    pickPill() {},
    previewOutfit() {},
    chooseOutfit() {},
    dismissRecap() {},
    keyboard() {},
    holdOpen() {},
  });

  assert.equal(header.el.tagName, "HEADER");
  assert.equal(header.el.getAttribute("id"), "header");

  const nav = header.el.querySelector(".tabs");
  assert.ok(nav);
  assert.equal(nav.tagName, "NAV");
  assert.equal(nav.getAttribute("aria-label"), "Island navigation");

  setLanguage("pt-BR");
  assert.equal(nav.getAttribute("aria-label"), t("Island navigation"));
});

test("Big Panel renders header, main, labeled aside, h1, and h2 section titles", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "painel_board") {
      return {
        columns: {},
        cards: [
          {
            id: "mail-1",
            kind: "email",
            column: "precisa",
            title: "Bruno Sintetico",
            group: false,
            summary: "Resumo do e-mail.",
            summaryParts: [{ kind: "text", text: "Resumo do e-mail." }],
            sources: [],
            draft: null,
            draftExpiresAt: null,
            receipt: null,
            lastTs: 1_700_000_000_000,
            status: "ready",
            moveToken: "tok-m",
            mail: { sender: "Bruno Sintetico", subject: "Assunto sintético" },
          },
        ],
      };
    }
    if (cmd === "painel_mail_state") return "ok";
    if (cmd === "painel_mail_inbox") return [];
    if (cmd === "ajudantes_propostas") return [];
    if (cmd === "whatsapp_chats") return [];
    if (cmd === "whatsapp_ignored") return [];
    return null;
  };

  const panel = buildPainel({ close() {} });
  const root = dom.root();
  root.append(panel.el);
  panel.setShown(true);
  try {
    await flush();

    const header = panel.el.querySelector(".pn-top");
    const main = panel.el.querySelector(".pn-main");
    const body = panel.el.querySelector(".pn-body");
    const tablist = panel.el.querySelector(".pn-tabs");
    const h1 = panel.el.find("H1")[0];

    assert.equal(header.tagName, "HEADER");
    assert.ok(
      main,
      'Big Panel should expose a <main class="pn-main"> landmark',
    );
    assert.equal(main.tagName, "MAIN");
    assert.notEqual(
      main.getAttribute("role"),
      "tabpanel",
      "<main> landmark must not be overwritten with role=tabpanel",
    );
    assert.ok(body, "Big Panel should expose #pn-body tabpanel");
    assert.equal(body.tagName, "DIV");
    assert.equal(body.getAttribute("role"), "tabpanel");
    assert.ok(main.contains(body), "<main> should wrap #pn-body tabpanel");
    assert.equal(tablist.getAttribute("role"), "tablist");
    assert.equal(tablist.getAttribute("aria-label"), t("Big panel tabs"));
    assert.ok(h1, "Big Panel should expose an h1 heading");
    assert.equal(h1.textContent, t("My day"));

    panel.select("whatsapp");
    await flush();
    const aside = panel.el.querySelector(".pn-list");
    assert.equal(aside.tagName, "ASIDE");
    assert.equal(aside.getAttribute("aria-label"), "WhatsApp");
    assert.equal(h1.textContent, t("Conversations"));

    panel.select("email");
    await flush();
    assert.equal(h1.textContent, t("E-mails"));
    const emailAside = panel.el.querySelector(".pn-list");
    assert.ok(emailAside, "Email view should render list aside");
    assert.equal(emailAside.tagName, "ASIDE");
    assert.equal(emailAside.getAttribute("aria-label"), t("Inbox"));

    const titles = panel.el.find(".pn-title");
    assert.ok(titles.length > 0, "Email view should render .pn-title heading");
    for (const title of titles) {
      assert.equal(title.tagName, "H2");
    }
  } finally {
    panel.setShown(false);
  }
});

test("WhatsApp pairing QR code exposes localized non-empty alt text", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "whatsapp_settings") {
      return {
        prefs: {
          enabled: true,
          gateway: "gowa",
          url: "http://127.0.0.1:3000",
          muteGroups: false,
          markReadOnOpen: false,
          silencedUntil: null,
        },
        link: { state: "needsQr" },
        qr: "data:image/png;base64,AAAA",
        me: null,
        webhook: null,
        install: { step: "done" },
        recent: [],
        ignored: [],
      };
    }
    return null;
  };

  const section = whatsappSection({
    toggle: (on) => h("button", { class: on ? "switch on" : "switch" }),
    pillActive: () => false,
    setPill: () => {},
    maxPills: 4,
  });
  await flush();
  const qr = section.find("IMG").find((img) => img.classList.contains("qr"));
  assert.ok(qr, "QR image should render when link needs QR");
  assert.equal(qr.getAttribute("alt"), t("QR code to link your phone"));
  assert.ok(qr.getAttribute("alt").length > 0);
});

test("decorative canvases and inline SVGs expose aria-hidden='true'", () => {
  const heroEl = hero("general", "General", "Subtitle");
  const heroCanvases = heroEl.find("CANVAS");
  assert.equal(heroCanvases.length, 2);
  for (const c of heroCanvases)
    assert.equal(c.getAttribute("aria-hidden"), "true");

  const glowEl = glowCard("#4F8EF7", h("div", { text: "Hi" }));
  assert.equal(glowEl.find("CANVAS")[0].getAttribute("aria-hidden"), "true");

  const uploadView = buildUpload();
  const frameSvg = uploadView.el.find("SVG")[0];
  assert.ok(frameSvg);
  assert.equal(frameSvg.getAttribute("aria-hidden"), "true");

  const proto = Object.getPrototypeOf(h("canvas"));
  const hadGetContext = "getContext" in proto;
  if (!hadGetContext) proto.getContext = () => null;
  try {
    const uploadCanvas = new UploadCanvas({
      ask() {},
      cancel() {},
      draft() {},
    });
    assert.equal(
      uploadCanvas.el.find("CANVAS")[0].getAttribute("aria-hidden"),
      "true",
    );
  } finally {
    if (!hadGetContext) delete proto.getContext;
  }

  assert.equal(icon("mic").getAttribute("aria-hidden"), "true");
});

test("lumen.html #compass canvas is aria-hidden='true' (wrapped by interactive companion button)", () => {
  const html = readFileSync(join(WINDOWS, "lumen.html"), "utf8");
  assert.match(html, /<canvas\s+id="compass"[^>]*aria-hidden="true"/);
  assert.doesNotMatch(html, /<canvas\s+id="compass"[^>]*role="img"/);
});

test("Meu Dia tab renders h2/h3 headings and contextual aria-labels with empty-title fallback", () => {
  const now = new Date("2026-12-12T10:00:00Z").getTime();

  const view = diaTab({
    now,
    agendaState: "ligada",
    agenda: {
      destaque: null,
      lista: [
        {
          id: "ev1",
          source: "google",
          title: "Revisão da oficina",
          startMs: now + 15 * 60_000,
          endMs: now + 45 * 60_000,
          allDay: false,
          tz: null,
          link: "https://meet.example.test/oficina",
        },
        {
          id: "ev2",
          source: "google",
          title: "   ",
          startMs: now + 60 * 60_000,
          endMs: now + 90 * 60_000,
          allDay: false,
          tz: null,
          link: "https://meet.example.test/blank",
        },
      ],
    },
    permissaoCard: null,
    precisa: [
      {
        id: "wa:c1",
        kind: "conversa",
        title: "Maria Silva",
        sub: `${t("Conversation")} · ${t("Draft ready")}`,
        actionLabel: t("Open"),
        target: { area: "whatsapp", id: "c1" },
        priority: 20,
        ts: now,
      },
      {
        id: "mail:m1",
        kind: "email",
        title: "Maria Silva",
        sub: `${t("E-mail")} · Contrato Q4`,
        actionLabel: t("Open"),
        target: { area: "email", id: "m1" },
        priority: 25,
        ts: now,
      },
      {
        id: "mail:m2",
        kind: "email",
        title: "Maria Silva",
        sub: `${t("E-mail")} · Nota fiscal`,
        actionLabel: t("Open"),
        target: { area: "email", id: "m2" },
        priority: 45,
        ts: now,
      },
      {
        id: "quadro:p1",
        kind: "quadro",
        title: "Enviar a proposta",
        sub: "Quadro · A fazer",
        actionLabel: t("Board"),
        target: { area: "quadro", id: "p1" },
        priority: 30,
        ts: now,
      },
      {
        id: "quadro:p2",
        kind: "quadro",
        title: "",
        sub: "Quadro · Precisa de você",
        actionLabel: t("Board"),
        target: { area: "quadro", id: "p2" },
        priority: 35,
        ts: now,
      },
    ],
    agentes: [],
    // Mostra a lista inteira: sem isso o limite de 3 itens esconde os cartões do quadro.
    needsExpanded: true,
    openPrecisa() {},
    openAgente() {},
  });

  // Semantic h2 headings inside .pn-pane-head (with SVG and "See all" outside h2).
  // Tasks moved to the Quadro tab, so Meu Dia renders two pane h2 headings when Esperando is omitted.
  const h2s = view.find("H2");
  assert.equal(h2s.length, 2, "Meu Dia renders two pane h2 headings");
  for (const h2 of h2s) {
    assert.equal(h2.className, "pn-pane-title");
    assert.equal(h2.find("SVG").length, 0, "SVG icon stays outside h2");
    assert.equal(h2.find("BUTTON").length, 0, "Action buttons stay outside h2");
  }

  // Semantic h3 heading for Today's agenda (task groups now live in Quadro).
  const h3s = view.find("H3");
  assert.equal(h3s.length, 1, "Meu Dia renders h3 for Today's agenda");
  assert.deepEqual(
    h3s.map((el) => el.textContent),
    [t("Today's agenda")],
  );

  // Contextual aria-labels on all repeated button types (+ empty-title fallback)
  const buttons = view.find("BUTTON");
  const byText = (txt) => buttons.filter((b) => b.textContent === txt);

  const joinBtns = byText(t("Join"));
  assert.deepEqual(
    joinBtns.map((b) => b.getAttribute("aria-label")),
    [`${t("Join")}: Revisão da oficina`, t("Join")],
  );

  const needsOpenBtns = byText(t("Open"));
  const needsOpenLabels = needsOpenBtns.map((b) =>
    b.getAttribute("aria-label"),
  );
  assert.deepEqual(needsOpenLabels, [
    `${t("Open")}: Maria Silva, ${t("Conversation")} · ${t("Draft ready")}`,
    `${t("Open")}: Maria Silva, ${t("E-mail")} · Contrato Q4`,
    `${t("Open")}: Maria Silva, ${t("E-mail")} · Nota fiscal`,
  ]);
  assert.equal(
    new Set(needsOpenLabels).size,
    needsOpenLabels.length,
    "Needs you Open buttons for the same person have unique aria-labels",
  );

  // O chip de categoria "Quadro" tem o mesmo texto: só interessam os botões das linhas.
  const openBtns = byText(t("Board")).filter(
    (b) => !b.className.includes("pn-dia-filter"),
  );
  assert.deepEqual(
    openBtns.map((b) => b.getAttribute("aria-label")),
    [
      `${t("Open on the board")}: Enviar a proposta, Quadro · A fazer`,
      t("Open on the board"),
    ],
  );
});

test("Personagens page emits H2 headings without H3 skips, uses shared contrast tokens, and announces updates via role='status'", async () => {
  resetMascotPreferences();

  const wait = (ms = 65) => new Promise((resolve) => setTimeout(resolve, ms));
  const ctx = { hero };

  try {
    const regions = ensureLiveRegions(document);
    assert.ok(regions, "shared live regions should mount");
    regions.polite.textContent = "";

    const container = dom.root();
    personagensPage(container, ctx);

    // 1. Semantic heading hierarchy: h1 -> h2, zero h3 skips
    const h1s = container.find("H1");
    assert.equal(h1s.length, 1, "Personagens hero should render one h1");
    const h2s = container.find("H2");
    assert.deepEqual(
      h2s.map((node) => node.textContent),
      ["Aparência e movimento", "Galeria da Família Lumen V3 (19 personagens)"],
    );
    for (const h2 of h2s) {
      assert.ok(
        h2.classList.contains("hub-section-heading"),
        "Personagens section headings should use .hub-section-heading",
      );
      assert.ok(
        h2.classList.contains("hub-card-heading"),
        "Personagens section headings should preserve .hub-card-heading styling",
      );
    }
    assert.equal(
      container.find("H3").length,
      0,
      "Personagens page must not skip from h1 to h3",
    );

    // 2. Styles live in hub.css using shared contrast-verified tokens from tokens.css
    const hubCss = readFileSync(
      new URL("../src/hub/hub.css", import.meta.url),
      "utf8",
    );
    const mv3Css = hubCss.slice(hubCss.indexOf(".mv3-page"));
    assert.match(
      mv3Css,
      /\.mv3-chip\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--hub-accent\)[^}]*color:\s*var\(--hub-on-accent\)/s,
    );
    assert.match(
      mv3Css,
      /\.mv3-select\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
    );
    assert.match(
      mv3Css,
      /\.mv3-chip\s*\{[^}]*border:\s*1px solid var\(--control-border\)/s,
    );
    assert.match(mv3Css, /var\(--hub-text\)/);
    assert.match(mv3Css, /var\(--hub-muted\)/);
    assert.doesNotMatch(mv3Css, /--hub-border\b/);
    assert.doesNotMatch(mv3Css, /--hub-ink\b/);
    assert.doesNotMatch(mv3Css, /--hub-ink-muted\b/);
    assert.doesNotMatch(
      mv3Css,
      /\.mv3-chip\[aria-pressed="true"\][^}]*color:\s*#fff/i,
    );

    // 3. Live status banner: role="status", silent on initial load, announces on changes & reset
    const statusNote = container.querySelector('[role="status"]');
    assert.ok(statusNote, "status summary should expose role='status'");
    assert.equal(statusNote.tagName, "P");
    assert.equal(statusNote.getAttribute("aria-live"), "off");
    assert.match(statusNote.textContent, /^Ativo agora:/);

    await wait();
    assert.equal(
      regions.polite.textContent,
      "",
      "initial render must stay silent and not announce unsolicited text",
    );

    const styleSelect = container.querySelector("#mv3-style");
    styleSelect.value = "classic";
    styleSelect.fire("change");
    await wait();
    assert.match(statusNote.textContent, /Clássico Original/);
    assert.equal(regions.polite.textContent, statusNote.textContent);

    const araraSelect = container.querySelector("#mv3-arara-style");
    araraSelect.value = "pixel";
    araraSelect.fire("change");
    await wait();
    assert.match(statusNote.textContent, /Pixel art original/);
    assert.equal(regions.polite.textContent, statusNote.textContent);

    const motionSelect = container.querySelector("#mv3-motion");
    motionSelect.value = "static";
    motionSelect.fire("change");
    await wait();
    assert.match(statusNote.textContent, /movimento estático/);
    assert.equal(regions.polite.textContent, statusNote.textContent);

    const resetBtn = container
      .find("BUTTON")
      .find((b) => b.textContent === "Restaurar padrão");
    assert.ok(resetBtn, "Restaurar padrão button should exist");
    resetBtn.fire("click");
    await wait();
    assert.match(statusNote.textContent, /Lumen V3 Ilustrado/);
    assert.match(regions.polite.textContent, /^Padrão restaurado\./);

    // Clicking reset again when already at defaults still announces feedback
    regions.polite.textContent = "";
    resetBtn.fire("click");
    await wait();
    assert.match(regions.polite.textContent, /^Padrão restaurado\./);
  } finally {
    ctx.onLeave?.();
    resetMascotPreferences();
  }
});
