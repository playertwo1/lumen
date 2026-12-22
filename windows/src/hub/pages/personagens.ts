import {
  ALL_MASCOT_IDS,
  MASCOT_REGISTRY,
  getMascotPreferences,
  resetMascotPreferences,
  resolveClipFrame,
  setMascotPreferences,
  subscribeMascotPreferences,
  type AraraStyle,
  type MascotMotionMode,
  type MascotPreferences,
  type MascotStyle,
} from "../../lumen/mascots/index";
import {
  liveBannerSlot,
  type LiveBannerShowOptions,
} from "../../core/live-region";
import { reducedMotion } from "../../core/motion";
import type { HubContext } from "../shell";
import { anchor, sectionHeading } from "../ui";

type PreviewClip = "idle" | "working" | "finished" | "error" | "characteristic";

const PREVIEW_CLIPS: { id: PreviewClip; label: string }[] = [
  { id: "idle", label: "Repouso" },
  { id: "working", label: "Trabalho" },
  { id: "finished", label: "Conclusão" },
  { id: "error", label: "Erro" },
  { id: "characteristic", label: "Característica" },
];

function bgPos(frameIndex: number): string {
  const safe = Math.max(0, Math.min(15, Math.floor(frameIndex)));
  const col = safe % 4;
  const row = Math.floor(safe / 4);
  const pct = (i: number) => `${((i / 3) * 100).toFixed(4)}%`;
  return `${pct(col)} ${pct(row)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function injectStyles(): void {
  if (document.getElementById?.("lumen-personagens-style")) return;
  const style = document.createElement("style");
  style.id = "lumen-personagens-style";
  style.textContent = `
    .mv3-page { display: flex; flex-direction: column; gap: 16px; }
    .mv3-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
    .mv3-field { display: flex; flex-direction: column; gap: 6px; }
    .mv3-field label { font-size: 12px; font-weight: 600; color: var(--hub-muted, #9b968e); }
    .mv3-select { background: var(--hub-surface-2, #1b1d28); color: var(--hub-text, #F3EEE6); border: 1px solid var(--control-border, #787d87); border-radius: 8px; padding: 7px 10px; font-size: 13px; }
    .mv3-toggles { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
    .mv3-toggle { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; cursor: pointer; }
    .mv3-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
    .mv3-clips { display: flex; flex-wrap: wrap; gap: 6px; }
    .mv3-chip { background: var(--hub-surface-2, #1b1d28); color: var(--hub-text, #F3EEE6); border: 1px solid var(--control-border, #787d87); border-radius: 999px; padding: 5px 11px; font-size: 12px; cursor: pointer; }
    .mv3-chip[aria-pressed="true"] { background: var(--hub-accent, #E99A3D); color: var(--hub-on-accent, #160D02); border-color: transparent; }
    .mv3-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
    .mv3-card { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px; border-radius: 12px; background: var(--hub-surface-2, #151722); border: 1px solid var(--hub-line, rgba(243, 238, 230, 0.08)); text-align: center; }
    .mv3-preview-row { display: flex; align-items: flex-end; justify-content: center; gap: 10px; min-height: 74px; }
    .mv3-sprite { display: inline-block; background-repeat: no-repeat; background-size: 400% 400%; background-position: 0% 0%; }
    .mv3-sprite--lg { width: 72px; height: 72px; }
    .mv3-sprite--sm { width: 22px; height: 22px; }
    .mv3-name { font-size: 13px; font-weight: 600; color: var(--hub-text, #F3EEE6); }
    .mv3-kind { font-size: 11px; color: var(--hub-muted, #9b968e); }
    .mv3-desc { font-size: 11px; line-height: 1.3; color: var(--hub-muted, #9b968e); }
    .mv3-sprite:focus-visible, .mv3-chip:focus-visible, .mv3-select:focus-visible { outline: 2px solid var(--hub-accent, #E99A3D); outline-offset: 2px; }
  `;
  if (!document.head) return;
  document.head.append(style);
}

const KIND_LABEL = {
  agent: "Agente",
  integration: "Integração",
  arara: "Arara de voz",
} as const;

const MOTION_LABEL: Record<MascotMotionMode, string> = {
  full: "Completo",
  subtle: "Discreto",
  reduced: "Reduzido",
  static: "Estático",
};

export function personagensPage(container: HTMLElement, ctx: HubContext): void {
  injectStyles();
  const page = el("div", "hub-page mv3-page");
  page.append(
    ctx.hero(
      "personagens",
      "Personagens",
      "Família Lumen V3 ilustrada (19 mascotes), estilo clássico e araras de voz.",
    ),
  );

  let activeClip: PreviewClip = "characteristic";
  let showCompact = true;
  let rafId: number | null = null;
  let startMs = performance.now();

  const stopLoop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  // ── Card de preferências ──
  const prefsCard = el("section", "hub-card");
  prefsCard.append(sectionHeading("Aparência e movimento"));

  const controls = el("div", "mv3-controls");

  const makeSelect = (
    id: string,
    labelText: string,
    options: readonly [string, string][],
    value: string,
    onChange: (next: string) => void,
  ) => {
    const field = el("div", "mv3-field");
    const label = el("label", "", labelText);
    label.htmlFor = id;
    const select = el("select", "mv3-select");
    select.id = id;
    for (const [val, text] of options) {
      const opt = el("option", "", text);
      opt.value = val;
      if (val === value) opt.selected = true;
      select.append(opt);
    }
    select.value = value;
    select.addEventListener("change", () => onChange(select.value));
    field.append(label, select);
    return { field, select };
  };

  const prefs = getMascotPreferences();
  const styleCtrl = makeSelect(
    "mv3-style",
    "Estilo dos personagens",
    [
      ["v3", "Lumen V3 — Ilustrado"],
      ["classic", "Clássico — Original"],
    ],
    prefs.style,
    (v) => {
      setMascotPreferences({ style: v as MascotStyle });
      updateGalleryNote();
    },
  );
  const araraCtrl = makeSelect(
    "mv3-arara-style",
    "Estilo das araras de voz",
    [
      ["v3", "Ilustrado V3"],
      ["pixel", "Pixel art original"],
      ["none", "Sem mascote"],
    ],
    prefs.araraStyle,
    (v) => {
      setMascotPreferences({ araraStyle: v as AraraStyle });
      updateGalleryNote();
    },
  );
  const motionCtrl = makeSelect(
    "mv3-motion",
    "Movimento",
    [
      ["full", "Completo"],
      ["subtle", "Discreto"],
      ["reduced", "Reduzido"],
      ["static", "Estático"],
    ],
    prefs.motion,
    (v) => {
      setMascotPreferences({ motion: v as MascotMotionMode });
      startMs = performance.now();
      updateGalleryNote();
      syncLoop();
    },
  );
  controls.append(styleCtrl.field, araraCtrl.field, motionCtrl.field);

  const toggles = el("div", "mv3-toggles");
  const makeToggle = (
    id: string,
    text: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ) => {
    const label = el("label", "mv3-toggle");
    const input = el("input");
    input.type = "checkbox";
    input.id = id;
    input.checked = checked;
    input.addEventListener("change", () => onChange(input.checked));
    label.append(input, el("span", "", text));
    return { label, input };
  };

  const idleToggle = makeToggle(
    "mv3-idle",
    "Animações de repouso",
    prefs.idleAnimations,
    (v) => setMascotPreferences({ idleAnimations: v }),
  );
  const doneToggle = makeToggle(
    "mv3-done",
    "Reações de conclusão",
    prefs.completionReactions,
    (v) => setMascotPreferences({ completionReactions: v }),
  );
  const mouseToggle = makeToggle(
    "mv3-mouse",
    "Reações ao mouse",
    prefs.mouseReactions,
    (v) => setMascotPreferences({ mouseReactions: v }),
  );
  const resetBtn = el("button", "mv3-chip", "Restaurar padrão");
  resetBtn.type = "button";
  resetBtn.addEventListener("click", () => {
    const next = resetMascotPreferences();
    syncControls(next, {
      force: true,
      announcement: `Padrão restaurado. ${formatGallerySummary(next)}`,
    });
  });

  toggles.append(
    idleToggle.label,
    doneToggle.label,
    mouseToggle.label,
    resetBtn,
  );
  const galleryNote = liveBannerSlot({
    tag: "p",
    class: "hub-note",
    politeness: "polite",
  });
  const formatGallerySummary = (cur = getMascotPreferences()): string =>
    `Ativo agora: personagens em ${cur.style === "v3" ? "Lumen V3 Ilustrado" : "Clássico Original"} · araras em ${cur.araraStyle === "v3" ? "Ilustrado V3" : cur.araraStyle === "pixel" ? "Pixel art original" : "Sem mascote"} · movimento ${MOTION_LABEL[cur.motion].toLowerCase()}.`;
  const updateGalleryNote = (opts?: LiveBannerShowOptions) => {
    galleryNote.show(formatGallerySummary(), opts);
  };
  updateGalleryNote({ silent: true });
  prefsCard.append(controls, toggles, galleryNote.el);

  // ── Galeria sob demanda dos 19 personagens ──
  const galleryCard = el("section", "hub-card");
  galleryCard.append(
    sectionHeading("Galeria da Família Lumen V3 (19 personagens)"),
  );

  const toolbar = el("div", "mv3-toolbar");
  const clipsRow = el("div", "mv3-clips");
  clipsRow.setAttribute("role", "group");
  clipsRow.setAttribute("aria-label", "Visualizar estado da animação");

  const clipButtons: HTMLButtonElement[] = [];
  for (const clip of PREVIEW_CLIPS) {
    const btn = el("button", "mv3-chip", clip.label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(clip.id === activeClip));
    btn.addEventListener("click", () => {
      activeClip = clip.id;
      startMs = performance.now();
      for (const b of clipButtons) {
        b.setAttribute("aria-pressed", String(b === btn));
      }
      renderFrames(startMs);
      syncLoop();
    });
    clipButtons.push(btn);
    clipsRow.append(btn);
  }

  const compactBtn = el("button", "mv3-chip", "Mostrar 22 px");
  compactBtn.type = "button";
  compactBtn.setAttribute("aria-pressed", String(showCompact));
  compactBtn.addEventListener("click", () => {
    showCompact = !showCompact;
    compactBtn.setAttribute("aria-pressed", String(showCompact));
    for (const s of compactSprites) {
      s.style.display = showCompact ? "inline-block" : "none";
    }
  });
  toolbar.append(clipsRow, compactBtn);

  const grid = el("div", "mv3-grid");
  const largeSprites: {
    id: (typeof ALL_MASCOT_IDS)[number];
    node: HTMLElement;
  }[] = [];
  const compactSprites: HTMLElement[] = [];

  for (const id of ALL_MASCOT_IDS) {
    const def = MASCOT_REGISTRY[id];
    const card = el("article", "mv3-card");
    const row = el("div", "mv3-preview-row");

    const lg = el("span", "mv3-sprite mv3-sprite--lg");
    lg.setAttribute("role", "img");
    lg.setAttribute("aria-label", `${def.name} (${KIND_LABEL[def.kind]})`);
    lg.style.backgroundImage = `url("${def.atlasUrl}")`;

    const sm = el("span", "mv3-sprite mv3-sprite--sm");
    sm.setAttribute("aria-hidden", "true");
    sm.title = "Prévia compacta 22 px";
    sm.style.backgroundImage = `url("${def.atlasUrl}")`;
    sm.style.display = showCompact ? "inline-block" : "none";

    row.append(lg, sm);
    card.append(
      row,
      el("div", "mv3-name", def.name),
      el("div", "mv3-kind", KIND_LABEL[def.kind]),
      el("div", "mv3-desc", def.personality),
    );
    grid.append(card);
    largeSprites.push({ id, node: lg });
    compactSprites.push(sm);
  }

  const lastFrameIdx = new Int16Array(largeSprites.length).fill(-1);

  const renderFrames = (now: number) => {
    const cur = getMascotPreferences();
    const isStatic = reducedMotion() || cur.motion === "static";
    const speed =
      cur.motion === "subtle" || cur.motion === "reduced" ? 0.72 : 1;
    const elapsed = Math.max(0, now - startMs);

    for (let i = 0; i < largeSprites.length; i++) {
      const { id, node } = largeSprites[i];
      const def = MASCOT_REGISTRY[id];
      const clip = def.clips[activeClip] ?? def.clips.idle;
      const frame = isStatic
        ? def.reducedMotionFrame
        : resolveClipFrame(clip, elapsed + i * 190, speed).frameIndex;
      if (lastFrameIdx[i] === frame) continue;
      lastFrameIdx[i] = frame;
      const pos = bgPos(frame);
      node.style.backgroundPosition = pos;
      compactSprites[i].style.backgroundPosition = pos;
    }
  };

  const isPageConnected = () =>
    typeof page.isConnected === "boolean"
      ? page.isConnected
      : page.parentNode !== null;

  let inLoop = false;
  const loop = (now: number) => {
    if (!page.isConnected || inLoop) {
      stopLoop();
      return;
    }
    inLoop = true;
    try {
      renderFrames(now);
      const cur = getMascotPreferences();
      if (reducedMotion() || cur.motion === "static" || activeClip === "idle") {
        stopLoop();
        return;
      }
      rafId = requestAnimationFrame(loop);
    } finally {
      inLoop = false;
    }
  };

  const syncLoop = () => {
    stopLoop();
    renderFrames(performance.now());
    const cur = getMascotPreferences();
    if (!reducedMotion() && cur.motion !== "static" && activeClip !== "idle") {
      rafId = requestAnimationFrame(loop);
    }
  };

  const syncControls = (
    next: MascotPreferences,
    noteOpts?: LiveBannerShowOptions,
  ) => {
    styleCtrl.select.value = next.style;
    araraCtrl.select.value = next.araraStyle;
    motionCtrl.select.value = next.motion;
    idleToggle.input.checked = next.idleAnimations;
    doneToggle.input.checked = next.completionReactions;
    mouseToggle.input.checked = next.mouseReactions;
    updateGalleryNote(noteOpts);
    syncLoop();
  };

  galleryCard.append(
    toolbar,
    grid,
    el(
      "p",
      "hub-note",
      "Nota: as 19 pranchas V3 possuem 16 quadros ilustrados da animação característica. Os estados de repouso, conclusão e erro usam quadros coerentes dessa mesma prancha com indicadores acessíveis.",
    ),
  );

  page.append(anchor("personagens", prefsCard), galleryCard);
  container.replaceChildren(page);
  let unsubscribePrefs: (() => void) | null = null;
  unsubscribePrefs = subscribeMascotPreferences((next) => {
    if (!isPageConnected()) {
      unsubscribePrefs?.();
      unsubscribePrefs = null;
      stopLoop();
      return;
    }
    syncControls(next);
  });
  syncLoop();
}
