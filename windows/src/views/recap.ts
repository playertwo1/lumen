// Weekly recap card and its share panel — port of WeeklyRecapCardView and
// RecapSharePanelView (WeeklyRecapView.swift). The Mac shares from a separate
// panel; here the card flips to a share mode inside the island, because a
// window created after launch comes up blank in WebView2 (see lib.rs).
//
// Nothing animates in this view: the image is drawn once, when share mode
// opens or the privacy toggle changes.

import { h, informativeCanvas } from "./dom";
import { redrawPreservingFocus } from "./a11y";
import { Bridge } from "../core/bridge";
import { liveBannerSlot, type Politeness } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { washRGBA } from "../core/layout";
import { Recap } from "../recap/recap";
import { renderShareImage, toPngBlob, toPngDataUrl } from "../recap/share";
import {
  dayKey,
  formatCount,
  formatDuration,
  weekRangeLabel,
  type WeeklySummary,
} from "../recap/summary";
import type { ViewActions, ViewHost } from "./views";
import { onLanguageChange, t, tl, type Msg } from "../i18n/runtime";

/** User-visible strings, in the current language (src/i18n). */
const T = {
  get title() {
    return t("Weekly recap");
  },
  get noActivity() {
    return t("No activity last week");
  },
  get noActivitySub() {
    return t(
      "Coucou counts your agent sessions as they happen — check back next Monday.",
    );
  },
  get coding() {
    return t("coding");
  },
  get session() {
    return t("session");
  },
  get sessions() {
    return t("sessions");
  },
  get file() {
    return t("file");
  },
  get files() {
    return t("files");
  },
  get lines() {
    return t("lines");
  },
  get commands() {
    return t("commands");
  },
  get topAgent() {
    return t("Top agent");
  },
  get topProject() {
    return t("Top project");
  },
  get busiestDay() {
    return t("Busiest day");
  },
  get longest() {
    return t("Longest session");
  },
  get permissions() {
    return t("Permissions");
  },
  allowedDenied: (allowed: number, denied: number) =>
    t("{allowed} allowed, {denied} denied", { allowed, denied }),
  get questions() {
    return t("Questions");
  },
  get shareImage() {
    return t("Share image");
  },
  get ok() {
    return t("OK");
  },
  get saving() {
    return t("Saving…");
  },
  savedAs: (name: string) => t("Saved as {name}", { name }),
  get copied() {
    return t("Copied — paste it anywhere.");
  },
  get copyUnavailable() {
    return t("Copying images isn't available here — use Save image.");
  },
};

function btn(
  label: string | Msg,
  kind: "primary" | "secondary",
  onClick: () => void,
  focusKey?: string,
): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: `btn ${kind}`,
      ...(focusKey ? { "data-focus-key": focusKey } : {}),
      onclick: onClick,
    },
    h("span", { text: label }),
  );
}

function chip(value: string, label: string): HTMLElement {
  return h(
    "div",
    { class: "recap-chip" },
    h("div", { class: "v", text: value }),
    h("div", { class: "l", text: label }),
  );
}

/** "Label value · Label value" — values in white, like the who-row. */
function metaLine(pairs: [string, string][]): HTMLElement | null {
  if (pairs.length === 0) return null;
  const el = h("div", { class: "recap-meta" });
  pairs.forEach(([label, value], i) => {
    if (i > 0) el.append(h("span", { class: "sep", text: "·" }));
    el.append(
      h("span", { text: label }),
      h("span", { class: "n", text: value }),
    );
  });
  return el;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function buildRecap(actions: ViewActions): ViewHost {
  const card = h("div", { class: "card wash recap-card" });
  card.style.setProperty("--wash", washRGBA("indigo"));
  const el = h("div", { class: "view" }, card);

  let built = -1;
  let shareCanvas: HTMLCanvasElement | null = null;
  /** Share mode's redraw, while it is open: a language change redraws the image. */
  let redrawShare: (() => void) | null = null;

  // In place: the summary is redrawn in the new language, share mode keeps
  // its state (its labels follow by themselves) and only redraws the image.
  onLanguageChange(() => {
    if (built === -1) return;
    if (redrawShare) redrawShare();
    else showSummary();
  });

  function summaryBody(s: WeeklySummary): HTMLElement {
    const chips = h(
      "div",
      { class: "recap-chips" },
      chip(formatDuration(s.totalMinutes), T.coding),
      chip(
        formatCount(s.sessionCount),
        plural(s.sessionCount, T.session, T.sessions),
      ),
      chip(
        formatCount(s.filesChanged),
        plural(s.filesChanged, T.file, T.files),
      ),
    );
    if (s.linesAdded + s.linesRemoved > 0) {
      chips.append(
        chip(
          `+${formatCount(s.linesAdded)} / −${formatCount(s.linesRemoved)}`,
          T.lines,
        ),
      );
    }
    if (s.commandsRun > 0)
      chips.append(chip(formatCount(s.commandsRun), T.commands));

    const first: [string, string][] = [];
    if (s.topAgent) first.push([T.topAgent, s.topAgent]);
    if (s.topProject) first.push([T.topProject, s.topProject]);
    if (s.busiestDay) first.push([T.busiestDay, t(s.busiestDay)]);
    const second: [string, string][] = [];
    if (s.longestSessionMinutes > 1)
      second.push([T.longest, formatDuration(s.longestSessionMinutes)]);
    if (s.permissionsAllowed + s.permissionsDenied > 0) {
      second.push([
        T.permissions,
        T.allowedDenied(s.permissionsAllowed, s.permissionsDenied),
      ]);
    }
    if (s.questions > 0) second.push([T.questions, formatCount(s.questions)]);

    return h(
      "div",
      { class: "stack recap-stack" },
      h(
        "div",
        { class: "recap-head" },
        h("h3", { class: "recap-title", text: T.title }),
        h("span", { class: "grow" }),
        h("span", { class: "recap-range", text: weekRangeLabel(s) }),
      ),
      chips,
      metaLine(first),
      metaLine(second),
      h(
        "div",
        { class: "actions" },
        btn(T.shareImage, "primary", () => showShare(s), "recap:share"),
        btn(T.ok, "secondary", () => actions.collapse(), "recap:ok"),
      ),
    );
  }

  function emptyBody(): HTMLElement {
    return h(
      "div",
      { class: "stack recap-stack" },
      h("h3", { class: "title", text: T.noActivity }),
      h("div", { class: "sub", text: T.noActivitySub }),
      h(
        "div",
        { class: "actions" },
        btn(T.ok, "secondary", () => actions.collapse(), "recap:ok"),
      ),
    );
  }

  function showSummary(focusShare = false) {
    redrawShare = null;
    const active = document.activeElement as HTMLElement | null;
    const hadFocus = Boolean(active && card.contains(active));
    redrawPreservingFocus(
      card,
      () => {
        const content = Recap.summary
          ? summaryBody(Recap.summary)
          : emptyBody();
        card.append(content);
        if (focusShare && hadFocus) {
          const target =
            content.querySelector<HTMLElement>(
              '[data-focus-key="recap:share"]',
            ) ??
            content.querySelector<HTMLElement>('[data-focus-key="recap:ok"]');
          target?.focus();
        }
      },
      {
        fallback: () =>
          card.querySelector<HTMLElement>('[data-focus-key="recap:share"]') ??
          card.querySelector<HTMLElement>('[data-focus-key="recap:ok"]'),
      },
    );
  }

  function showShare(s: WeeklySummary) {
    const thumb = informativeCanvas(tl("Weekly recap preview"), {
      class: "recap-thumb",
    });
    const status = liveBannerSlot({ class: "recap-status" });
    const sw = h("button", {
      type: "button",
      role: "switch",
      class: Recap.prefs.hideProjects ? "switch on" : "switch",
      "aria-checked": Recap.prefs.hideProjects,
      "aria-label": tl("Hide project names"),
      "data-focus-key": "recap:hide-projects",
    });

    const draw = () => {
      shareCanvas = renderShareImage(s, Recap.prefs.hideProjects);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      thumb.width = Math.round(64 * dpr);
      thumb.height = Math.round(114 * dpr);
      const ctx = thumb.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(shareCanvas, 0, 0, thumb.width, thumb.height);
      }
    };

    const say = (
      text: string,
      extra?: HTMLElement,
      politeness: Politeness = "polite",
    ) => {
      status.show(text, {
        politeness,
        children: extra ? [extra] : undefined,
        force: true,
      });
    };

    sw.addEventListener("click", () => {
      const next = !Recap.prefs.hideProjects;
      sw.classList.toggle("on", next);
      sw.setAttribute("aria-checked", String(next));
      void Recap.setHideProjects(next);
      draw();
      status.clear();
    });

    const save = btn(
      tl("Save image"),
      "primary",
      async () => {
        if (!shareCanvas) return;
        save.disabled = true;
        say(T.saving);
        try {
          const path = await Bridge.recapSavePng(
            toPngDataUrl(shareCanvas),
            dayKey(s.weekStart),
          );
          const name = path.split(/[\\/]/).pop() ?? path;
          say(
            T.savedAs(name),
            h("button", {
              class: "link-btn recap-link",
              text: tl("Show in folder"),
              onclick: () => void Bridge.recapRevealSaved(),
            }),
          );
        } catch (err) {
          say(
            userErrorText(err, "Não foi possível salvar a imagem do resumo.", {
              context: "views.recap.save",
            }),
            undefined,
            "assertive",
          );
        } finally {
          save.disabled = false;
        }
      },
      "recap:save",
    );

    const copy = btn(
      tl("Copy"),
      "secondary",
      async () => {
        if (!shareCanvas) return;
        const ok = await copyImage(shareCanvas);
        say(
          ok ? T.copied : T.copyUnavailable,
          undefined,
          ok ? "polite" : "assertive",
        );
      },
      "recap:copy",
    );

    const active = document.activeElement as HTMLElement | null;
    const hadFocus = Boolean(active && card.contains(active));
    redrawPreservingFocus(
      card,
      () => {
        card.append(
          h(
            "div",
            { class: "stack recap-share" },
            thumb,
            h(
              "div",
              { class: "recap-share-side" },
              h("h3", { class: "recap-title", text: tl("Share your week") }),
              h(
                "div",
                { class: "settings-row" },
                sw,
                h("span", { text: tl("Hide project names") }),
              ),
              h(
                "div",
                { class: "actions" },
                save,
                copy,
                btn(
                  tl("Back"),
                  "secondary",
                  () => showSummary(true),
                  "recap:back",
                ),
              ),
              status.el,
            ),
          ),
        );
        draw();
        redrawShare = draw;
        if (hadFocus) sw.focus();
      },
      { fallback: () => sw },
    );
  }

  return {
    el,
    sync() {
      // Rebuilt only when the recap was (re)loaded, never on every state change:
      // that would reset share mode under the user's cursor.
      if (built === Recap.version) return;
      built = Recap.version;
      shareCanvas = null;
      showSummary();
    },
  };
}

/**
 * Puts the PNG on the clipboard through the web Clipboard API — no new
 * dependency. It needs the document focused, and the island never takes focus
 * on its own, so it is lent focus for the duration. WebKitGTK builds without
 * image clipboard support say no, and the caller offers Save instead.
 */
async function copyImage(canvas: HTMLCanvasElement): Promise<boolean> {
  const Item = (window as { ClipboardItem?: typeof ClipboardItem })
    .ClipboardItem;
  if (!Item || !navigator.clipboard?.write) return false;
  await Bridge.focusWindow(true);
  try {
    const blob = await toPngBlob(canvas);
    if (!blob) return false;
    await navigator.clipboard.write([new Item({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  } finally {
    void Bridge.focusWindow(false);
  }
}
