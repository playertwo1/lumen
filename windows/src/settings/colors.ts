// The colour dot at the start of a pill's row, and the palette it opens — the
// Mac's dot in Settings → Active pills does the same. The dot looks exactly as
// it always did; what is new is that it can be clicked.

import {
  PILL_PALETTE,
  pillColor,
  pillColorName,
  withPillColor,
} from "../core/pill-colors";
import { trapFocus } from "../views/a11y";
import { h } from "../views/dom";
import { t } from "../i18n/runtime";

/** The palette on screen, if any: there is never more than one. */
let closeOpen: ((restoreFocus?: boolean) => void) | null = null;
/** The dot trigger that owns the currently open palette, if any. */
let openOwner: HTMLElement | null = null;

/** Closes any open pill color palette without restoring focus (used by settings lifecycle). */
export function closeColorPalette(): void {
  closeOpen?.(false);
}

/**
 * `colors` reads the preference as it is now, `pick` is given the next one.
 * `size` is the dot's own inline style, as each row had it.
 */
export function colorDot(
  def: { id: string; name: string; color: string },
  size: string,
  colors: () => unknown,
  pick: (next: Record<string, string>) => void,
): HTMLElement {
  const current = () => pillColor(def.id, def.color, colors());
  const dot = h("i", {
    class: "dot color-dot",
    role: "button",
    tabindex: "0",
    style: `background:${current()};${size}`,
    title: t("Color"),
    "aria-label": `${def.name} · ${t("Color")}`,
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
  });

  const open = () => {
    closeOpen?.(false);
    const palette = h("div", {
      class: "palette",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": t("Color"),
    });

    let closed = false;
    let releaseTrap: ((opts?: { restoreFocus?: boolean }) => void) | null =
      null;

    const close = (restoreFocus = false) => {
      if (closed) return;
      closed = true;
      palette.remove();
      document.removeEventListener?.("mousedown", outside, true);
      window.removeEventListener?.("resize", onResize);
      window.removeEventListener?.("scroll", onScroll, true);
      if (closeOpen === close) {
        closeOpen = null;
        openOwner = null;
      }
      const canRestore =
        restoreFocus &&
        (typeof dot.isConnected === "boolean"
          ? dot.isConnected
          : dot.parentNode !== null);
      releaseTrap?.({ restoreFocus: canRestore });
      releaseTrap = null;
    };
    const outside = (e: Event) => {
      const at = e.target as Node;
      if (!palette.contains(at) && at !== dot) close(false);
    };
    const onResize = () => close(false);
    const onScroll = () => close(false);
    const choose = (hex: string | null) => {
      pick(withPillColor(colors(), def.id, hex, def.color));
      dot.style.background = current();
      close(true);
    };

    const now = current();
    for (const hex of PILL_PALETTE) {
      const name = pillColorName(hex);
      const swatch = h("button", {
        class: hex === now ? "swatch on" : "swatch",
        style: `background:${hex}`,
        title: name,
        "aria-label": name,
        "aria-pressed": hex === now,
      });
      swatch.addEventListener("click", () => choose(hex));
      palette.append(swatch);
    }
    // Back to the catalog's colour: only offered once it has been changed.
    if (now !== pillColor(def.id, def.color, null)) {
      const reset = h("button", { class: "reset", text: t("Default") });
      reset.addEventListener("click", () => choose(null));
      palette.append(reset);
    }

    document.body.append(palette);
    // Under the dot, kept inside the window whichever way the text runs;
    // flip above when space below is too small and clamp inside the viewport.
    const at = dot.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(at.left - 10, window.innerWidth - palette.offsetWidth - 8),
    );
    const paletteHeight = palette.offsetHeight;
    const belowTop = at.bottom + 8;
    const fitsBelow = belowTop + paletteHeight <= window.innerHeight - 8;
    const rawTop = fitsBelow ? belowTop : at.top - paletteHeight - 8;
    const maxTop = Math.max(8, window.innerHeight - paletteHeight - 8);
    const top = Math.max(8, Math.min(rawTop, maxTop));
    palette.style.left = `${left}px`;
    palette.style.top = `${top}px`;

    const initialFocus =
      palette.querySelector<HTMLElement>(".swatch.on") ??
      palette.querySelector<HTMLElement>(".swatch");
    const inertTargets = Array.from(document.body.children).filter(
      (child) => child !== palette,
    ) as HTMLElement[];

    document.addEventListener("mousedown", outside, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    closeOpen = close;
    openOwner = dot;
    releaseTrap = trapFocus(palette, {
      initialFocus,
      onEscape: () => close(true),
      trigger: dot,
      restoreFocus: dot,
      inertTargets,
    });
  };

  const toggle = (restoreFocusOnClose: boolean) => {
    if (openOwner === dot && closeOpen) {
      closeOpen(restoreFocusOnClose);
      return;
    }
    open();
  };

  dot.addEventListener("click", () => toggle(false));
  dot.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key !== "Enter" && key !== " ") return;
    e.preventDefault();
    toggle(true);
  });
  return dot;
}
