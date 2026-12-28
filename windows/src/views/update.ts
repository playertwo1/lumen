// The update card — port of UpdateCardView (MacUpdateViews.swift): the
// one-time question, "Coucou X is out" with Update now · What's new · Later,
// then the download's progress, or what went wrong. Same green wash and the
// same left inset as the other cards, Mochi on the left.

import { h, clear } from "./dom";
import { preserveFocusAroundRedraw } from "./a11y";
import { washRGBA } from "../core/layout";
import { liveBannerSlot } from "../core/live-region";
import { createProgressBar } from "../core/progress";
import { headerLine, percent } from "../core/update";
import { Updates } from "../island/update";
import type { ViewHost } from "./views";
import { language, t } from "../i18n/runtime";

let updateTitleUid = 0;

function btn(
  label: string,
  kind: "primary" | "secondary",
  onClick: () => void,
  focusKey?: string,
): HTMLButtonElement {
  return h(
    "button",
    {
      class: `btn ${kind}`,
      onclick: onClick,
      ...(focusKey ? { "data-focus-key": focusKey } : {}),
    },
    h("span", { text: label }),
  );
}

export function buildUpdate(): ViewHost {
  const titleId = `update-title-${++updateTitleUid}`;
  const title = h("div", {
    class: "title one-line",
    id: titleId,
    tabindex: "-1",
  });
  const lineSlot = liveBannerSlot({
    class: "sub update-line",
    politeness: "polite",
    attrs: { tabindex: "-1" },
  });
  const fill = h("div", { class: "fill" });
  const bar = h("div", { class: "update-bar" }, fill);
  const progress = createProgressBar({
    track: bar,
    labelledBy: titleId,
  });
  const row = h("div", { class: "actions" });
  const stack = h("div", { class: "stack" }, title, lineSlot.el, bar, row);
  stack.style.padding = "4px 16px 4px 116px";
  const card = h("div", { class: "card wash" }, stack);
  card.style.setProperty("--wash", washRGBA("green"));
  const el = h("div", { class: "view" }, card);

  // The buttons are only rebuilt when what they offer changes: rebuilding them
  // between a mouse-down and a mouse-up would swallow the click.
  let rowKey = "";
  function buttons(state: string, make: () => HTMLElement[]) {
    const key = `${state}~${language()}`;
    if (key === rowKey) return;
    rowKey = key;
    preserveFocusAroundRedraw(
      row,
      () => {
        clear(row);
        row.append(...make());
      },
      { fallback: lineSlot.el },
    );
  }

  return {
    el,
    sync() {
      const s = Updates.status;
      const r = s.latest;
      const youHave = t("You have {version}", { version: s.current });
      bar.style.display = "none";
      title.title = "";

      if (Updates.asking) {
        progress.reset();
        title.textContent = t("Get new versions from the island?");
        lineSlot.show(
          t(
            "Mochi checks Coucou's releases on GitHub a few times a day and tells you when one is out. Nothing about you is sent.",
          ),
          { silent: true },
        );
        buttons("ask", () => [
          btn(
            t("Yes, tell me"),
            "primary",
            () => Updates.answer(true),
            "update-ask-yes",
          ),
          btn(
            t("No thanks"),
            "secondary",
            () => Updates.answer(false),
            "update-ask-no",
          ),
        ]);
        return;
      }

      const phase = s.phase;
      if (phase.kind === "error") {
        // O Lumen continua na versão atual; o download parado fica guardado e "Tentar de novo" continua dele.
        progress.reset();
        title.textContent = "A atualização não terminou";
        lineSlot.show(phase.message, { politeness: "assertive" });
        buttons("error", () => [
          ...(s.canInstall
            ? [
                btn(
                  "Tentar de novo",
                  "primary",
                  () => Updates.install(),
                  "update-error-retry",
                ),
              ]
            : []),
          btn(
            "Baixar pelo GitHub",
            s.canInstall ? "secondary" : "primary",
            () => Updates.openPage(),
            "update-error-github",
          ),
          btn(t("OK"), "secondary", () => Updates.dismiss(), "update-error-ok"),
        ]);
        return;
      }

      if (!r) {
        progress.reset();
        title.textContent = t("Coucou is up to date");
        lineSlot.show(youHave, { silent: true });
        buttons("none", () => [
          btn(t("OK"), "secondary", () => Updates.dismiss(), "update-none-ok"),
        ]);
        return;
      }

      title.textContent = t("Coucou {version} is out", { version: r.version });
      title.title = title.textContent;
      switch (phase.kind) {
        case "downloading": {
          const pct = percent(phase.fraction);
          const downloadingText = t("Downloading from GitHub… {percent} %", {
            percent: pct,
          });
          bar.style.display = "";
          fill.style.width = `${pct}%`;
          lineSlot.show(downloadingText, { silent: true });
          progress.start(downloadingText);
          progress.setValue(pct, {
            valueText: downloadingText,
            announcement: downloadingText,
          });
          buttons("busy", () => []);
          return;
        }
        case "verifying": {
          const verifyingText = t("Checking the download…");
          progress.setIndeterminate(verifyingText, { silent: true });
          lineSlot.show(verifyingText, { politeness: "polite" });
          buttons("busy", () => []);
          return;
        }
        case "installing": {
          const installingText = t(
            "Installing… Coucou closes and comes back by itself.",
          );
          progress.setIndeterminate(installingText, { silent: true });
          lineSlot.show(installingText, { politeness: "polite" });
          buttons("busy", () => []);
          return;
        }
        case "idle":
          progress.reset();
          lineSlot.show(headerLine(r.headline, youHave), { silent: true });
          // The portable exe and Linux update the way they were installed: the release page.
          buttons(s.canInstall ? "install" : "page", () =>
            s.canInstall
              ? [
                  btn(
                    t("Update now"),
                    "primary",
                    () => Updates.install(),
                    "update-install",
                  ),
                  btn(
                    t("What's new"),
                    "secondary",
                    () => Updates.openPage(),
                    "update-whats-new",
                  ),
                  btn(
                    t("Later"),
                    "secondary",
                    () => Updates.later(),
                    "update-later",
                  ),
                ]
              : [
                  btn(
                    t("Get it on GitHub"),
                    "primary",
                    () => Updates.openPage(),
                    "update-github",
                  ),
                  btn(
                    t("Later"),
                    "secondary",
                    () => Updates.later(),
                    "update-later",
                  ),
                ],
          );
          return;
      }
    },
  };
}
