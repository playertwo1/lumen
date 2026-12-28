// Notch Settings -> Shortcuts page (lazy-loaded).

import { Bridge, type ShortcutsReport } from "../core/bridge";
import { announce, statusBanner } from "../core/live-region";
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
import { t } from "../i18n/runtime";
import { redrawPreservingFocus } from "../views/a11y";
import { clear, h } from "../views/dom";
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
  get noDisplay() {
    return t("No display server was found, so global shortcuts are off.");
  },
};

function shortcutsSection(initial: ShortcutsReport | null): HTMLElement {
  let report = initial;
  const list = h("div", { class: "shortcut-list" });
  const feedback = h("div", {});
  const blockedNote = h("div", {});

  let recordingId: string | null = null;
  let recordingSeq = 0;
  let detachRecording: (() => void) | null = null;
  let stopRecording: (() => void) | null = null;

  function store(id: string, binding: Binding): Promise<void> {
    settingsState.settings.shortcuts = {
      ...settingsState.settings.shortcuts,
      [id]: binding,
    };
    return save();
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
      default:
        return null;
    }
  }

  function record(id: (typeof SHORTCUTS)[number]["id"], binding: Binding) {
    const actionName = t(SHORTCUT_TEXT[id]);
    if (recordingId === id) {
      stopRecording?.();
      announce(`Gravação do atalho ${actionName} cancelada.`, {
        politeness: "polite",
      });
      return;
    }
    const wasRecording = recordingId !== null;
    detachRecording?.();
    clear(feedback);
    recordingId = id;
    const seq = ++recordingSeq;
    if (!wasRecording) {
      void Bridge.shortcutsSuspend(true);
    }

    const onKey = (e: KeyboardEvent) => {
      if (!list.isConnected) {
        finish();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const result = recordPress(e);
      switch (result.kind) {
        case "pending":
          return;
        case "keys": {
          detach();
          const pending = store(id, { keys: result.keys, enabled: true });
          draw();
          announce(`Atalho ${actionName} salvo: ${displayKeys(result.keys)}.`, {
            politeness: "polite",
          });
          void pending.finally(() => {
            if (recordingId === null && seq === recordingSeq) {
              void Bridge.shortcutsSuspend(false);
            }
          });
          return;
        }
        case "clear": {
          detach();
          const pending = store(id, { keys: "", enabled: binding.enabled });
          draw();
          announce(`Atalho ${actionName} removido.`, { politeness: "polite" });
          void pending.finally(() => {
            if (recordingId === null && seq === recordingSeq) {
              void Bridge.shortcutsSuspend(false);
            }
          });
          return;
        }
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
          announce(`Gravação do atalho ${actionName} cancelada.`, {
            politeness: "polite",
          });
          return;
      }
    };
    const onBlur = () => finish();

    function detach() {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      recordingId = null;
      detachRecording = null;
      stopRecording = null;
    }

    function finish() {
      detach();
      // Takes the global shortcuts back, from what is saved by now.
      void Bridge.shortcutsSuspend(false);
      draw();
    }
    detachRecording = detach;
    stopRecording = finish;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    draw();
    announce(
      `Gravando atalho para ${actionName}. Pressione as novas teclas, Esc para cancelar ou Backspace para limpar.`,
      { politeness: "polite" },
    );
  }

  function draw() {
    redrawPreservingFocus(list, () => {
      const dups = duplicates(activeKeys(settingsState.settings.shortcuts));
      for (const d of SHORTCUTS) {
        if (!d.ported) continue;
        const binding = effective(d, settingsState.settings.shortcuts);
        const isRecording = recordingId === d.id;
        const nameId = `shortcut-${d.id}-name`;
        const keycapId = `shortcut-${d.id}-keycap`;
        const keycap = h("button", {
          id: keycapId,
          type: "button",
          class: isRecording ? "keycap recording" : "keycap",
          "data-focus-key": keycapId,
          "aria-labelledby": `${nameId} ${keycapId}`,
          text: isRecording
            ? SHORTCUTS_UI.recording
            : binding.keys
              ? displayKeys(binding.keys)
              : SHORTCUTS_UI.none,
        }) as HTMLButtonElement;
        keycap.disabled = !binding.enabled;
        keycap.addEventListener("click", () => record(d.id, binding));
        const sw = toggle(
          binding.enabled,
          (on) => {
            void store(d.id, { keys: binding.keys, enabled: on });
          },
          t(SHORTCUT_TEXT[d.id]),
        );
        sw.setAttribute("data-focus-key", `shortcut-${d.id}-switch`);
        const tag = binding.enabled ? tagFor(d.id, dups) : null;
        list.append(
          h(
            "div",
            { class: binding.enabled ? "row shortcut" : "row shortcut off" },
            sw,
            h("span", {
              id: nameId,
              class: "shortcut-name",
              text: t(SHORTCUT_TEXT[d.id]),
            }),
            ...(tag ? [tag] : []),
            keycap,
          ),
        );
      }
    });

    clear(blockedNote);
    if (report?.blocked) {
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
  settingsState.pageCleanups.push(() => {
    stopRecording?.();
  });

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
