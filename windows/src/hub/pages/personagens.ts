import { onEvent } from "../../core/bridge";
import {
  type LiveBannerShowOptions,
  liveBannerSlot,
} from "../../core/live-region";
import { onReducedMotionChange } from "../../core/motion";
import {
  ALL_MASCOT_IDS,
  type AraraStyle,
  getMascotPreferences,
  isMascotStaticMotion,
  MASCOT_REGISTRY,
  type MascotMotionMode,
  type MascotPreferences,
  type MascotStyle,
  resetMascotPreferences,
  resolveClipFrame,
  setMascotPreferences,
  subscribeMascotPreferences,
} from "../../lumen/mascots/index";
import type { HubContext } from "../shell";
import { anchor, emptyState, sectionHeading } from "../ui";

type PreviewClip = "idle" | "working" | "finished" | "error" | "characteristic";
type BadgeTone = "success" | "fail" | "pending" | "unknown";

const PREVIEW_CLIPS: { id: PreviewClip; label: string; tone: BadgeTone }[] = [
  { id: "idle", label: "Repouso", tone: "unknown" },
  { id: "working", label: "Trabalho", tone: "pending" },
  { id: "finished", label: "Conclusão", tone: "success" },
  { id: "error", label: "Erro", tone: "fail" },
  { id: "characteristic", label: "Característica", tone: "pending" },
];

const CLIP_META: Record<PreviewClip, { label: string; tone: BadgeTone }> = {
  idle: { label: "Repouso", tone: "unknown" },
  working: { label: "Trabalho", tone: "pending" },
  finished: { label: "Conclusão", tone: "success" },
  error: { label: "Erro", tone: "fail" },
  characteristic: { label: "Característica", tone: "pending" },
};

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
  const page = el("div", "mv3-page");
  page.append(
    ctx.hero(
      "personagens",
      "Personagens",
      "Família Lumen V3 ilustrada (19 mascotes), estilo clássico e araras de voz.",
    ),
  );

  let activeClip: PreviewClip = "characteristic";
  let lastBadgeClip: PreviewClip | null = null;
  let showCompact = true;
  let rafId: number | null = null;
  let startMs = performance.now();
  let hubVisible = true;
  let left = false;
  let unlistenHubVisible: (() => void) | null = null;

  const stopLoop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const canAnimate = () =>
    !left &&
    isPageConnected() &&
    hubVisible &&
    document.visibilityState === "visible";

  // ── Card de preferências ──
  const prefsCard = anchor("personagens", el("section", "hub-card"));
  prefsCard.append(sectionHeading("Aparência e movimento", "hub-card-heading"));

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
  const resetBtn = el("button", "mv3-chip mv3-reset-btn", "Restaurar padrão");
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
    sectionHeading(
      "Galeria da Família Lumen V3 (19 personagens)",
      "hub-card-heading",
    ),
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
      syncLoop();
    });
    clipButtons.push(btn);
    clipsRow.append(btn);
  }

  const compactBtn = el("button", "mv3-chip mv3-chip--subtle", "Mostrar 22 px");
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
    badge: HTMLElement;
  }[] = [];
  const compactSprites: HTMLElement[] = [];

  for (const id of ALL_MASCOT_IDS) {
    const def = MASCOT_REGISTRY[id];
    const card = el("article", "mv3-card");
    const row = el("div", "mv3-preview-row");

    const lg = el("span", "mv3-sprite mv3-sprite--lg");
    lg.setAttribute("role", "img");
    lg.setAttribute(
      "aria-label",
      `${def.name} (${KIND_LABEL[def.kind]}) — ${CLIP_META[activeClip].label}`,
    );
    lg.style.backgroundImage = `url("${def.atlasUrl}")`;

    const sm = el("span", "mv3-sprite mv3-sprite--sm");
    sm.setAttribute("aria-hidden", "true");
    sm.title = "Prévia compacta 22 px";
    sm.style.backgroundImage = `url("${def.atlasUrl}")`;
    sm.style.display = showCompact ? "inline-block" : "none";

    const badge = el(
      "span",
      `mv3-state-badge mv3-state-badge--${CLIP_META[activeClip].tone}`,
      CLIP_META[activeClip].label,
    );
    badge.dataset.state = activeClip;

    row.append(lg, sm);
    card.append(
      row,
      badge,
      el("div", "mv3-name", def.name),
      el("div", "mv3-kind", KIND_LABEL[def.kind]),
      el("div", "mv3-desc", def.personality),
    );
    grid.append(card);
    largeSprites.push({ id, node: lg, badge });
    compactSprites.push(sm);
  }

  const lastFrameIdx = new Int16Array(largeSprites.length).fill(-1);

  const updateStateBadges = () => {
    if (lastBadgeClip === activeClip) return;
    lastBadgeClip = activeClip;
    const meta = CLIP_META[activeClip];
    for (let i = 0; i < largeSprites.length; i++) {
      const { id, node, badge } = largeSprites[i];
      const def = MASCOT_REGISTRY[id];
      badge.textContent = meta.label;
      badge.className = `mv3-state-badge mv3-state-badge--${meta.tone}`;
      badge.dataset.state = activeClip;
      node.setAttribute(
        "aria-label",
        `${def.name} (${KIND_LABEL[def.kind]}) — ${meta.label}`,
      );
    }
  };

  const renderFrames = (now: number): boolean => {
    updateStateBadges();
    const cur = getMascotPreferences();
    const isStatic = isMascotStaticMotion(cur);
    const speed =
      cur.motion === "subtle" || cur.motion === "reduced" ? 0.72 : 1;
    const elapsed = Math.max(0, now - startMs);
    let hasActive = false;

    for (let i = 0; i < largeSprites.length; i++) {
      const { id, node } = largeSprites[i];
      const def = MASCOT_REGISTRY[id];
      let frame: number;
      if (isStatic) {
        frame = def.reducedMotionFrame;
      } else {
        const clip = def.clips[activeClip] ?? def.clips.idle;
        const resolved = resolveClipFrame(clip, elapsed + i * 190, speed);
        if (!resolved.finished) hasActive = true;
        frame = resolved.frameIndex;
      }
      if (lastFrameIdx[i] === frame) continue;
      lastFrameIdx[i] = frame;
      const pos = bgPos(frame);
      node.style.backgroundPosition = pos;
      compactSprites[i].style.backgroundPosition = pos;
    }

    return hasActive;
  };

  let hasConnected = false;
  const isPageConnected = () => {
    const connected =
      typeof page.isConnected === "boolean"
        ? page.isConnected
        : page.parentNode !== null;
    if (connected) hasConnected = true;
    return connected;
  };

  let inLoop = false;
  const loop = (now: number) => {
    rafId = null;
    if (!canAnimate() || inLoop) {
      stopLoop();
      return;
    }
    inLoop = true;
    try {
      const hasActive = renderFrames(now);
      const cur = getMascotPreferences();
      if (!hasActive || isMascotStaticMotion(cur) || activeClip === "idle") {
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
    const hasActive = renderFrames(performance.now());
    if (!canAnimate()) return;
    const cur = getMascotPreferences();
    if (hasActive && !isMascotStaticMotion(cur) && activeClip !== "idle") {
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

  const onVisibilityChange = () => {
    if (canAnimate()) {
      syncLoop();
    } else {
      stopLoop();
    }
  };
  document.addEventListener?.("visibilitychange", onVisibilityChange);

  void onEvent<boolean>("hub-visible", (shown) => {
    if (left) return;
    hubVisible = Boolean(shown);
    if (canAnimate()) {
      syncLoop();
    } else {
      stopLoop();
    }
  }).then((unlisten) => {
    if (left) {
      unlisten();
    } else {
      unlistenHubVisible = unlisten;
    }
  });

  const unlistenReducedMotion = onReducedMotionChange(() => {
    if (left) return;
    startMs = performance.now();
    syncLoop();
  });

  let unsubscribePrefs: (() => void) | null = null;
  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    left = true;
    stopLoop();
    unlistenReducedMotion();
    document.removeEventListener?.("visibilitychange", onVisibilityChange);
    if (unlistenHubVisible) {
      const off = unlistenHubVisible;
      unlistenHubVisible = null;
      off();
    }
    if (unsubscribePrefs) {
      const off = unsubscribePrefs;
      unsubscribePrefs = null;
      off();
    }
    prevLeave?.();
  };

  galleryCard.append(toolbar);
  if (ALL_MASCOT_IDS.length === 0) {
    const emptyCard = emptyState(
      "Nenhum personagem disponível",
      "A galeria será exibida quando os mascotes estiverem carregados.",
    );
    emptyCard.classList.add("hub-state-compact");
    galleryCard.append(emptyCard);
  } else {
    galleryCard.append(grid);
  }
  galleryCard.append(
    el(
      "p",
      "hub-note",
      "Nota: as 19 pranchas V3 possuem 16 quadros ilustrados da animação característica. Os estados de repouso, conclusão e erro usam quadros coerentes dessa mesma prancha com indicadores acessíveis.",
    ),
  );

  page.append(prefsCard, galleryCard);
  container.replaceChildren(page);
  unsubscribePrefs = subscribeMascotPreferences((next) => {
    if (left || (hasConnected && !isPageConnected())) {
      unsubscribePrefs?.();
      unsubscribePrefs = null;
      stopLoop();
      return;
    }
    syncControls(next);
  });
  const prevMount = ctx.onMount;
  ctx.onMount = () => {
    prevMount?.();
    if (left) return;
    startMs = performance.now();
    syncLoop();
  };
  syncLoop();
}
