// Notch Settings -> Shortcuts page (lazy-loaded).

import { Bridge, type ShortcutsReport } from "../core/bridge";
import { statusBanner } from "../core/live-region";
import {
  activeKeys,
  type Binding,
  displayKeys,
  duplicates,
  effective,
  ISLAND_SHORTCUTS,
  recordPress,
  SHORTCUT_TEXT,
  SHORTCUTS,
} from "../core/shortcuts";
import { anchor } from "../hub/ui";
import { t } from "../i18n/i18n";
import { clear, h, scrollableRegion } from "../views/dom";
import { save, settingsState, toggle } from "./context";

// ── Shortcuts section ─────────────────────────────────────────────────────────

const SHORTCUTS_UI = {
  get title() {
    return t("Shortcuts");
  },
  get hint() {
    return t(
      "Work from any app. Click a shortcut to change it, then press the new keys — Esc cancels, Backspace removes it.",
    );
  },
  get global() {
    return t("From anywhere");
  },
  get island() {
    return t("In the open island");
  },
  get recording() {
    return t("Press keys…");
  },
  get none() {
    return t("None");
  },
  get reset() {
    return t("Reset to defaults");
  },
  get inUse() {
    return t("In use by another app");
  },
  get duplicate() {
    return t("Used twice");
  },
  get invalid() {
    return t("Not a valid shortcut");
  },
  get unavailable() {
    return t("Not available");
  },
  types: (ch: string) => t("Types “{char}”", { char: ch }),
  typesNote: (keys: string, ch: string) =>
    t(
      "{keys} types “{char}” on your keyboard, so it can't be a shortcut. Pick another key.",
      { keys, char: ch },
    ),
  get needsModifier() {
    return t("Hold Ctrl, Alt or the Windows key with it.");
  },
  get unsupportedKey() {
    return t("That key can't be used in a shortcut.");
  },
  get wayland() {
    return t(
      "Your Wayland desktop doesn't let apps listen for keys outside their own windows. Add the shortcuts in your system's keyboard settings instead, with these commands:",
    );
  },
  get noDisplay() {
    return t("No display server was found, so global shortcuts are off.");
  },
  get portalPending() {
    return t(
      "Asking your desktop to register the shortcuts. It may show its own window to confirm them.",
    );
  },
  get portalActive() {
    return t(
      "These shortcuts are registered with your desktop. It may ask you to confirm them or to pick other keys; when it says which keys it uses, they show next to each shortcut.",
    );
  },
  get portalFallback() {
    return t(
      "If one doesn't work, you can also add it in your system's keyboard settings with these commands:",
    );
  },
  desktopKeys: (keys: string) => t("Desktop: {keys}", { keys }),
  get refused() {
    return t("Not set by your desktop");
  },
};

function shortcutsSection(initial: ShortcutsReport | null): HTMLElement {
  let report = initial;
  const list = h("div", { class: "shortcut-list" });
  const feedback = h("div", {});
  const blockedNote = h("div", {});

  let stopRecording: (() => void) | null = null;

  function store(id: string, binding: Binding) {
    settingsState.settings.shortcuts = {
      ...settingsState.settings.shortcuts,
      [id]: binding,
    };
    void save();
  }

  function tagFor(id: string, dups: Set<string>): HTMLElement | null {
    if (dups.has(id))
      return h("span", { class: "tag err", text: SHORTCUTS_UI.duplicate });
    const st = report?.actions.find((a) => a.id === id);
    switch (st?.status) {
      case "inUse":
        return h("span", { class: "tag warn", text: SHORTCUTS_UI.inUse });
      case "duplicate":
        return h("span", { class: "tag err", text: SHORTCUTS_UI.duplicate });
      case "invalid":
        return h("span", { class: "tag err", text: SHORTCUTS_UI.invalid });
      case "typesCharacter":
        return h("span", {
          class: "tag warn",
          text: SHORTCUTS_UI.types(st.typed ?? "?"),
        });
      case "unsupported":
        return h("span", { class: "tag", text: SHORTCUTS_UI.unavailable });
      case "refused":
        return h("span", { class: "tag warn", text: SHORTCUTS_UI.refused });
      // Wayland: the desktop may run it on other keys than the ones asked for.
      case "active":
        return st.trigger
          ? h("span", {
              class: "tag",
              text: SHORTCUTS_UI.desktopKeys(st.trigger),
            })
          : null;
      default:
        return null;
    }
  }

  function record(id: string, binding: Binding, button: HTMLButtonElement) {
    stopRecording?.();
    clear(feedback);
    button.classList.add("recording");
    button.textContent = SHORTCUTS_UI.recording;
    void Bridge.shortcutsSuspend(true);

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const result = recordPress(e);
      switch (result.kind) {
        case "pending":
          return;
        case "keys":
          finish();
          store(id, { keys: result.keys, enabled: true });
          return;
        case "clear":
          finish();
          store(id, { keys: "", enabled: binding.enabled });
          return;
        case "typesCharacter":
          finish();
          feedback.append(
            statusBanner({
              class: "notice warn",
              text: SHORTCUTS_UI.typesNote(
                displayKeys(result.keys),
                result.typed,
              ),
            }),
          );
          return;
        case "needsModifier":
          feedback.replaceChildren(
            statusBanner({
              class: "notice warn",
              text: SHORTCUTS_UI.needsModifier,
            }),
          );
          return;
        case "unsupported":
          feedback.replaceChildren(
            statusBanner({
              class: "notice warn",
              text: SHORTCUTS_UI.unsupportedKey,
            }),
          );
          return;
        case "cancel":
          finish();
          return;
      }
    };
    const onBlur = () => finish();

    function finish() {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      stopRecording = null;
      // Takes the global shortcuts back, from what is saved by now.
      void Bridge.shortcutsSuspend(false);
      draw();
    }
    stopRecording = finish;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
  }

  function draw() {
    clear(list);
    const dups = duplicates(activeKeys(settingsState.settings.shortcuts));
    for (const d of SHORTCUTS) {
      if (!d.ported) continue;
      const binding = effective(d, settingsState.settings.shortcuts);
      const keycap = h("button", {
        class: "keycap",
        text: binding.keys ? displayKeys(binding.keys) : SHORTCUTS_UI.none,
      }) as HTMLButtonElement;
      keycap.disabled = !binding.enabled;
      keycap.addEventListener("click", () => record(d.id, binding, keycap));
      const sw = toggle(
        binding.enabled,
        (on) => store(d.id, { keys: binding.keys, enabled: on }),
        t(SHORTCUT_TEXT[d.id]),
      );
      const tag = binding.enabled ? tagFor(d.id, dups) : null;
      list.append(
        h(
          "div",
          { class: binding.enabled ? "row shortcut" : "row shortcut off" },
          sw,
          h("span", { class: "shortcut-name", text: t(SHORTCUT_TEXT[d.id]) }),
          ...(tag ? [tag] : []),
          keycap,
        ),
      );
    }

    clear(blockedNote);
    const commands = (command: string) => {
      const list = scrollableRegion(
        h("div", { class: "diff" }),
        "Comandos de atalhos",
      );
      for (const d of SHORTCUTS) {
        if (d.ported)
          list.append(h("div", { class: "ctx", text: `${command} ${d.id}` }));
      }
      return list;
    };
    if (report?.portal) {
      // Wayland, through the desktop's GlobalShortcuts portal; the commands
      // stay as a way around a shortcut the desktop didn't take.
      const active = report.portal === "active";
      blockedNote.append(
        statusBanner({
          class: active ? "notice ok" : "notice",
          text: active ? SHORTCUTS_UI.portalActive : SHORTCUTS_UI.portalPending,
        }),
        h("div", { class: "hint", text: SHORTCUTS_UI.portalFallback }),
        commands(report.command),
      );
    } else if (report?.blocked === "wayland") {
      blockedNote.append(
        statusBanner({ class: "notice warn", text: SHORTCUTS_UI.wayland }),
        commands(report.command),
      );
    } else if (report?.blocked) {
      blockedNote.append(
        statusBanner({ class: "notice warn", text: SHORTCUTS_UI.noDisplay }),
      );
    }
  }

  const islandList = h("div", { class: "shortcut-list" });
  for (const row of ISLAND_SHORTCUTS) {
    islandList.append(
      h(
        "div",
        { class: "row shortcut" },
        h("span", { class: "shortcut-name", text: t(row.description) }),
        h("span", { class: "keycap static", text: row.keys }),
      ),
    );
  }

  const reset = h("button", {
    text: SHORTCUTS_UI.reset,
    onclick: () => {
      stopRecording?.();
      settingsState.settings.shortcuts = {};
      clear(feedback);
      void save();
      draw();
    },
  });

  // The events are listened to once (see main); only the section on screen redraws.
  settingsState.shortcutsListener = {
    report(fresh) {
      report = fresh;
      if (!stopRecording) draw();
    },
    settingsChanged() {
      if (!stopRecording) draw();
    },
  };

  draw();
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: SHORTCUTS_UI.title })),
    h("div", { class: "hint", text: SHORTCUTS_UI.hint }),
    anchor(
      "shortcuts.global",
      h(
        "div",
        { class: "settings-anchor-group" },
        h("div", { class: "subhead", text: SHORTCUTS_UI.global }),
        list,
        blockedNote,
        feedback,
        h("div", { class: "row" }, reset),
      ),
    ),
    anchor(
      "shortcuts.island",
      h(
        "div",
        { class: "settings-anchor-group" },
        h("div", { class: "subhead", text: SHORTCUTS_UI.island }),
        islandList,
      ),
    ),
  );
}

export async function buildShortcutsPage(
  container: HTMLElement,
): Promise<(() => HTMLElement[]) | null> {
  const shortcutReport = await Bridge.shortcutsStatus();
  if (settingsState.root !== container) return null;
  return () => [shortcutsSection(shortcutReport)];
}
