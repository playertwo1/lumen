// Shared on-demand action popover for both the Island companion and the
// Desktop companion (WCAG 2.2 SC 2.1.1, SC 2.4.7, SC 2.5.7, SC 2.5.8, SC 4.1.2).

import { trapFocus } from "./a11y";
import { h, svg } from "./dom";
import { ICONS } from "./icons";

export type IslandCornerId =
  | "top"
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"
  | "bottom@0.5"
  | "left@0.5"
  | "right@0.5";

export type DesktopCornerId =
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight";

export type NudgeDirection = "up" | "down" | "left" | "right";

export interface CompanionPopoverAction {
  id: string;
  label: string;
  icon: keyof typeof ICONS;
  accentIcon?: boolean;
  disabled?: boolean;
  closeOnSelect?: boolean;
  onSelect: () => void;
}

export interface CompanionActionPopoverOptions {
  /** Accessible dialog label (default: "Ações do Lumen"). */
  label?: string;
  /** Optional header title rendered at the top of the popover. */
  title?: string;
  /** Extra CSS class on the dialog root (e.g. "island" or "desktop"). */
  variant?: "island" | "desktop";
  /** Primary action buttons. */
  actions: CompanionPopoverAction[];
  /** Optional compass-style Island position selector, 3×3 (SC 2.5.7 single-pointer move). */
  islandPosition?: {
    getCorner: () => string;
    onSelect: (corner: IslandCornerId) => void;
  };
  /** Optional 4-way directional nudge pad (Desktop companion). */
  nudge?: {
    onNudge: (dir: NudgeDirection) => void;
  };
  /** Optional 4-corner quick presets (Desktop companion). */
  desktopCorners?: {
    onSelect: (corner: DesktopCornerId) => void;
  };
  /** Called whenever open state changes (e.g. hold Island open, expand Desktop window). */
  onOpenChange?: (open: boolean) => void | Promise<void>;
}

// The island positions as a 3×3 compass. Index 4 is the centre cell, which is
// left empty: the spacer is inserted just before it in the render loop, so the
// middle row reads left / spacer / right.
const ISLAND_CORNERS: readonly {
  id: IslandCornerId;
  shortLabel: string;
  fullLabel: string;
}[] = [
  { id: "topLeft", shortLabel: "Sup. esq.", fullLabel: "Superior esquerdo" },
  { id: "top", shortLabel: "Topo", fullLabel: "Topo" },
  { id: "topRight", shortLabel: "Sup. dir.", fullLabel: "Superior direito" },
  { id: "left@0.5", shortLabel: "Esquerda", fullLabel: "Esquerda (meio)" },
  { id: "right@0.5", shortLabel: "Direita", fullLabel: "Direita (meio)" },
  {
    id: "bottomLeft",
    shortLabel: "Inf. esq.",
    fullLabel: "Inferior esquerdo",
  },
  { id: "bottom@0.5", shortLabel: "Base", fullLabel: "Embaixo (centro)" },
  {
    id: "bottomRight",
    shortLabel: "Inf. dir.",
    fullLabel: "Inferior direito",
  },
];

const DESKTOP_CORNERS: readonly {
  id: DesktopCornerId;
  shortLabel: string;
  fullLabel: string;
}[] = [
  { id: "topLeft", shortLabel: "Sup. esq.", fullLabel: "Superior esquerdo" },
  { id: "topRight", shortLabel: "Sup. dir.", fullLabel: "Superior direito" },
  {
    id: "bottomLeft",
    shortLabel: "Inf. esq.",
    fullLabel: "Inferior esquerdo",
  },
  {
    id: "bottomRight",
    shortLabel: "Inf. dir.",
    fullLabel: "Inferior direito",
  },
];

export class CompanionActionPopover {
  readonly el: HTMLElement;
  private isOpen = false;
  private trigger: HTMLElement | null = null;
  private releaseTrap: (() => void) | null = null;
  private onOutsidePointerDown: ((e: Event) => void) | null = null;
  private onFocusIn: ((e: Event) => void) | null = null;
  private opts: CompanionActionPopoverOptions;
  private actionButtons = new Map<
    string,
    { btn: HTMLButtonElement; labelEl: HTMLElement }
  >();
  private cornerButtons = new Map<IslandCornerId, HTMLButtonElement>();

  constructor(opts: CompanionActionPopoverOptions) {
    this.opts = opts;
    const cls = opts.variant
      ? `companion-popover companion-popover--${opts.variant}`
      : "companion-popover";

    this.el = h("div", {
      class: cls,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": opts.label ?? "Ações do Lumen",
      hidden: true,
    });

    // Prevent clicks/mousedowns inside the popover from bubbling to Island/Desktop drag handlers.
    const stop = (e: Event) => e.stopPropagation();
    this.el.addEventListener("mousedown", stop);
    this.el.addEventListener("pointerdown", stop);

    if (opts.title) {
      this.el.append(
        h(
          "div",
          { class: "companion-popover-head" },
          h("span", { class: "companion-popover-title", text: opts.title }),
          h("span", {
            class: "companion-popover-dot",
            "aria-hidden": "true",
          }),
        ),
      );
    }

    const list = h("div", { class: "companion-popover-actions" });
    for (const action of opts.actions) {
      const icon = svg(ICONS[action.icon], 16, { stroke: 1.7 });
      icon.classList.add("companion-popover-icon");
      if (action.accentIcon) icon.classList.add("accent");
      const labelEl = h("span", {
        class: "companion-popover-label",
        text: action.label,
      });
      const btn = h(
        "button",
        {
          type: "button",
          class: "companion-popover-item hit-target",
          "data-action": action.id,
          disabled: action.disabled ? true : undefined,
          onclick: (e) => {
            e.stopPropagation();
            if (btn.disabled) return;
            action.onSelect();
            if (action.closeOnSelect !== false) this.close(true);
          },
        },
        icon,
        labelEl,
      );
      this.actionButtons.set(action.id, { btn, labelEl });
      list.append(btn);
    }
    this.el.append(list);

    if (opts.islandPosition) {
      const posOpts = opts.islandPosition;
      const grid = h("div", {
        class: "companion-pos-grid",
        role: "group",
        "aria-label": "Posição da Ilha",
      });
      for (let i = 0; i < ISLAND_CORNERS.length; i++) {
        const corner = ISLAND_CORNERS[i];
        // Centre of the compass (row 2): the empty cell between left and right.
        if (i === 4) {
          grid.append(
            h("span", {
              class: "companion-pos-spacer",
              "aria-hidden": "true",
            }),
          );
        }
        const btn = h("button", {
          type: "button",
          class: "companion-pos-btn hit-target",
          "data-corner": corner.id,
          "aria-label": corner.fullLabel,
          "aria-pressed": "false",
          title: corner.fullLabel,
          text: corner.shortLabel,
          onclick: (e) => {
            e.stopPropagation();
            posOpts.onSelect(corner.id);
            this.sync();
          },
        });
        this.cornerButtons.set(corner.id, btn);
        grid.append(btn);
      }
      this.el.append(
        h(
          "div",
          { class: "companion-popover-section" },
          h("div", {
            class: "companion-popover-section-label",
            text: "Posição da Ilha",
          }),
          grid,
        ),
      );
    }

    if (opts.nudge) {
      const nudgeOpts = opts.nudge;
      const mkNudge = (dir: NudgeDirection, label: string, iconPath: string) =>
        h(
          "button",
          {
            type: "button",
            class: "companion-nudge-btn hit-target",
            "data-nudge": dir,
            "aria-label": label,
            title: label,
            onclick: (e) => {
              e.stopPropagation();
              nudgeOpts.onNudge(dir);
            },
          },
          svg(iconPath, 14, { stroke: 2 }),
        );

      const pad = h(
        "div",
        {
          class: "companion-nudge-grid",
          role: "group",
          "aria-label": "Mover companheiro",
        },
        h("span", { "aria-hidden": "true" }),
        mkNudge("up", "Mover para cima", ICONS.chevronUp),
        h("span", { "aria-hidden": "true" }),
        mkNudge("left", "Mover para esquerda", ICONS.chevronLeft),
        mkNudge("down", "Mover para baixo", ICONS.chevronDown),
        mkNudge("right", "Mover para direita", ICONS.chevronRight),
      );
      this.el.append(
        h(
          "div",
          { class: "companion-popover-section companion-nudge-row" },
          h("span", {
            class: "companion-popover-section-label",
            text: "Mover",
          }),
          pad,
        ),
      );
    }

    if (opts.desktopCorners) {
      const cornerOpts = opts.desktopCorners;
      const grid = h("div", {
        class: "companion-corner-grid",
        role: "group",
        "aria-label": "Cantos da tela",
      });
      for (const corner of DESKTOP_CORNERS) {
        grid.append(
          h("button", {
            type: "button",
            class: "companion-pos-btn hit-target",
            "data-desktop-corner": corner.id,
            "aria-label": corner.fullLabel,
            title: corner.fullLabel,
            text: corner.shortLabel,
            onclick: (e) => {
              e.stopPropagation();
              cornerOpts.onSelect(corner.id);
            },
          }),
        );
      }
      this.el.append(
        h(
          "div",
          { class: "companion-popover-section" },
          h("div", {
            class: "companion-popover-section-label",
            text: "Cantos",
          }),
          grid,
        ),
      );
    }

    this.sync();
  }

  get open(): boolean {
    return this.isOpen;
  }

  updateAction(
    id: string,
    patch: { label?: string; disabled?: boolean; hidden?: boolean },
  ) {
    const entry = this.actionButtons.get(id);
    if (!entry) return;
    if (patch.label !== undefined) entry.labelEl.textContent = patch.label;
    if (patch.disabled !== undefined) {
      entry.btn.disabled = patch.disabled;
      if (patch.disabled) entry.btn.setAttribute("disabled", "");
      else entry.btn.removeAttribute("disabled");
    }
    if (patch.hidden !== undefined) {
      entry.btn.hidden = patch.hidden;
      if (patch.hidden) entry.btn.setAttribute("hidden", "");
      else entry.btn.removeAttribute("hidden");
    }
  }

  sync() {
    if (this.opts.islandPosition) {
      const active = this.opts.islandPosition.getCorner();
      for (const [id, btn] of this.cornerButtons) {
        const selected = active === id;
        btn.classList.toggle("active", selected);
        btn.setAttribute("aria-pressed", selected ? "true" : "false");
      }
    }
  }

  show(trigger: HTMLElement | null = null) {
    if (this.isOpen) return;
    this.isOpen = true;
    this.trigger =
      trigger ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    this.trigger?.setAttribute("aria-expanded", "true");
    this.sync();
    this.el.hidden = false;
    this.el.removeAttribute("hidden");
    void this.opts.onOpenChange?.(true);

    this.releaseTrap = trapFocus(this.el, {
      onEscape: () => this.close(true),
    });

    this.onOutsidePointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (this.el.contains(target)) return;
      if (this.trigger?.contains(target)) return;
      this.close(false);
    };
    this.onFocusIn = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (this.el.contains(target)) return;
      if (this.trigger?.contains(target)) return;
      this.close(false);
    };
    if (typeof document.addEventListener === "function") {
      document.addEventListener("pointerdown", this.onOutsidePointerDown, true);
      document.addEventListener("focusin", this.onFocusIn, true);
    }
  }

  close(restoreFocus = true) {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.releaseTrap?.();
    this.releaseTrap = null;
    if (this.onOutsidePointerDown) {
      if (typeof document.removeEventListener === "function") {
        document.removeEventListener(
          "pointerdown",
          this.onOutsidePointerDown,
          true,
        );
      }
      this.onOutsidePointerDown = null;
    }
    if (this.onFocusIn) {
      if (typeof document.removeEventListener === "function") {
        document.removeEventListener("focusin", this.onFocusIn, true);
      }
      this.onFocusIn = null;
    }
    this.el.hidden = true;
    this.el.setAttribute("hidden", "");
    const trigger = this.trigger;
    this.trigger = null;
    trigger?.setAttribute("aria-expanded", "false");
    void this.opts.onOpenChange?.(false);
    if (restoreFocus && trigger) trigger.focus();
  }

  toggle(trigger: HTMLElement | null = null) {
    if (this.isOpen) this.close(true);
    else this.show(trigger);
  }
}
