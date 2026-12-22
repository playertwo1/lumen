// Settings → General → Updates — port of UpdateSettingsSection
// (MacUpdateViews.swift): the toggle, what it does, "Check now" (a click, so
// it works with the toggle off), and "Install X" once a new version is out.

import { Bridge } from "../core/bridge";
import {
  NO_UPDATE,
  checkFeedback,
  isBusy,
  type UpdateStatus,
} from "../core/update";
import { userErrorBanner } from "../core/user-error";
import { h } from "../views/dom";
import { t } from "../i18n/i18n";
import { registerUpdatesListener } from "./update-slot";
import { labeledRow, setSwitch } from "./parts";

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;

export function updateRows(toggle: Toggle, version: string): HTMLElement[] {
  let status: UpdateStatus = { ...NO_UPDATE, current: version };
  const errorSlot = h("div", { style: "flex:1 1 0;min-width:0" });
  const errorRow = h("div", { class: "row" }, h("label", {}), errorSlot);
  errorRow.style.display = "none";

  function clearError() {
    errorSlot.replaceChildren();
    errorRow.style.display = "none";
  }

  function showError(err: unknown, fallback: string, context: string) {
    errorSlot.replaceChildren(
      userErrorBanner(err, {
        fallback,
        context,
      }),
    );
    errorRow.style.display = "";
  }

  const sw = toggle(false, (on) => {
    void (async () => {
      clearError();
      try {
        await Bridge.updateSetConsent(on);
        status = { ...status, consent: on };
        draw();
      } catch (err) {
        setSwitch(sw, status.consent === true);
        showError(
          err,
          "Não foi possível salvar a preferência de atualizações.",
          "settings.updates.consent",
        );
      }
    })();
  });
  const install = h("button", {
    onclick: () =>
      void (status.canInstall ? Bridge.updateShow() : Bridge.updateOpenPage()),
  }) as HTMLButtonElement;
  const check = h("button", {
    text: t("Check now"),
    onclick: async () => {
      check.disabled = true;
      feedback.textContent = "";
      clearError();
      try {
        const fresh = await Bridge.updateCheck();
        if (fresh) {
          status = fresh;
        } else {
          showError(
            null,
            "Não foi possível verificar atualizações agora.",
            "settings.updates.check",
          );
        }
      } catch (err) {
        showError(
          err,
          "Não foi possível verificar atualizações agora.",
          "settings.updates.check",
        );
      } finally {
        draw();
      }
    },
  }) as HTMLButtonElement;
  const feedback = h("span", { class: "hint" });
  const footer = h("span", { class: "hint", style: "flex:1 1 0;min-width:0" });
  const current = h("span", { class: "hint" });

  function draw() {
    setSwitch(sw, status.consent === true);
    const r = status.latest;
    install.style.display = r ? "" : "none";
    if (r) {
      install.textContent = status.canInstall
        ? t("Install {version}", { version: r.version })
        : t("Get {version} on GitHub", { version: r.version });
    }
    check.disabled = status.check === "checking" || isBusy(status.phase);
    feedback.textContent = checkFeedback(status, t);
    footer.textContent = t(
      "Coucou looks at its own releases on GitHub a few times a day. An update is installed only after your click, once its SHA-256 matches the one GitHub publishes.",
    );
    current.textContent = t("You have {version}", {
      version: status.current || version,
    });
  }

  const listener = (fresh: UpdateStatus) => {
    status = fresh;
    clearError();
    draw();
  };
  registerUpdatesListener(listener);
  void Bridge.updateStatus().then((fresh) => {
    if (fresh) listener(fresh);
  });
  draw();

  const consentHint = h("span", {
    class: "hint",
    text: t("Tell me when a new version is out"),
  });
  return [
    labeledRow(t("Updates"), sw, {
      describedBy: consentHint,
      extra: [consentHint],
    }),
    h("div", { class: "row" }, h("label", {}), install, check, feedback),
    errorRow,
    h("div", { class: "row" }, h("label", {}), footer),
    h("div", { class: "row" }, h("label", {}), current),
  ];
}
