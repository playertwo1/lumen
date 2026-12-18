// « OK Coucou »: say it, then ask anything. Turning it on, how Coucou answers
// out loud, and what leaves the computer. Port of the Mac's Settings → Voice.

import { h, clear } from "../../views/dom";
import { PRODUCT_NAME, t, tl } from "../../i18n/i18n";
import { Bridge } from "../../core/bridge";
import type { VoiceOutput } from "../../core/flow";
import type { HubContext } from "../shell";
import {
  anchor,
  button,
  card,
  divider,
  label,
  row,
  segmented,
  textInput,
  toggle,
} from "../ui";
import { modelsControl } from "./flowsettings";

const ELEVEN = "elevenlabs-api-key";
/** Where secrets.rs keeps the keys on this OS (same words as Notch → Chat). */
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

function elevenKey(): HTMLElement {
  const box = h("div", { style: "display:flex;align-items:center;gap:8px" });
  const draw = async () => {
    const present = (await Bridge.secretPresent(ELEVEN)) ?? false;
    clear(box);
    if (present) {
      box.append(
        h("span", {
          class: "hub-note",
          style: "color:var(--hub-green)",
          text: `✓ ${t("Key saved in the {store}.", { store: KEY_STORE })}`,
        }),
        button(
          t("Remove"),
          () => void Bridge.secretClear(ELEVEN).then(draw),
          "",
          true,
        ),
      );
      return;
    }
    const keyField = textInput(tl("ElevenLabs key"), {
      type: "password",
      placeholder: tl("ElevenLabs key"),
      autocomplete: "off",
      spellcheck: false,
      inputStyle: "width:220px",
      visuallyHiddenLabel: true,
      onEnter: () => save.click(),
    });
    const input = keyField.input;
    const save = button(
      t("Save key"),
      () => {
        const value = input.value.trim();
        if (!value) return;
        void Bridge.secretSet(ELEVEN, value).then(draw, () =>
          input.classList.add("err"),
        );
      },
      "primary",
      true,
    );
    box.append(keyField.el, save);
  };
  void draw();
  return box;
}

export async function voicePage(page: HTMLElement, ctx: HubContext) {
  const status = await ctx.refresh();
  const prefs = status.prefs;
  page.append(
    ctx.hero(
      "voice",
      `OK ${PRODUCT_NAME}`,
      t(
        "Say « OK Coucou », then ask anything: add a pill, play music, the weather, an email to prepare.",
      ),
    ),
  );

  const ready = status.models.whisper?.state === "ready";
  page.append(label(t("Listening")));
  const main = anchor(
    "voice.wake",
    card(
      row(
        t("Listen for « OK Coucou »"),
        t(
          "The microphone stays open; only what follows « OK Coucou » goes further.",
        ),
        toggle(
          prefs.voice,
          (on) =>
            void ctx
              .setPrefs((p) => (p.voice = on))
              .then(() => ctx.navigate("voice")),
          { labelledByRow: true },
        ),
      ),
      divider(),
      row(
        t("Spoken requests use the chat"),
        t(
          "What follows « OK Coucou » goes through the same chat as typed requests, with the same tools and permissions. Nothing is approved by voice: every approval stays a click on the card.",
        ),
        toggle(
          prefs.voiceViaChat,
          (on) =>
            void ctx
              .setPrefs((p) => (p.voiceViaChat = on))
              .then(() => ctx.navigate("voice")),
          { labelledByRow: true },
        ),
      ),
      divider(),
      row(
        t("Whisper, on your computer"),
        t("Hears « OK Coucou » here, without the internet."),
        modelsControl(ctx, () => ctx.navigate("voice"), "whisper"),
      ),
    ),
  );
  if (prefs.voice && !prefs.voiceViaChat && !status.hasClaudeKey) {
    main.append(
      h(
        "div",
        { class: "hub-warn hub-warn-action" },
        h("span", {
          text: t(
            "Coucou answers with Claude: add your Claude key in Agents and connections → Chat.",
          ),
        }),
        button(t("Open Chat"), () => void ctx.navigate("chat"), "", true),
      ),
    );
  } else if (prefs.voice && !ready) {
    main.append(
      h("div", {
        class: "hub-warn",
        text: t("Download the voice model so Coucou can hear you."),
      }),
    );
  }
  page.append(main);

  page.append(label(t("Answers")));
  const outputs: [VoiceOutput, string][] = [
    ["system", t("System voice")],
    ["elevenlabs", "ElevenLabs"],
    ["off", t("Text only")],
  ];
  const answers = anchor(
    "voice.tts",
    card(
      row(
        t("Coucou answers out loud"),
        null,
        segmented(
          outputs,
          prefs.voiceOutput,
          (v) =>
            void ctx
              .setPrefs((p) => (p.voiceOutput = v))
              .then(() => ctx.navigate("voice")),
        ),
      ),
    ),
  );
  if (prefs.voiceOutput === "elevenlabs") {
    answers.append(
      divider(),
      row(
        t("Voice"),
        null,
        segmented(
          [
            ["female", t("Female")],
            ["male", t("Male")],
          ],
          prefs.voiceGender,
          (g) => void ctx.setPrefs((p) => (p.voiceGender = g)),
        ),
      ),
      divider(),
      row(t("ElevenLabs key"), null, elevenKey()),
    );
  }
  page.append(answers);

  page.append(label(t("Privacy")));
  page.append(
    card(
      h("div", {
        class: "hub-note",
        text: t(
          "Your voice never leaves this computer: Whisper turns it into text here. Only the words after « OK Coucou » go to Anthropic with your Claude key, and to ElevenLabs if you picked it for the answers.",
        ),
      }),
      divider(),
      h("div", {
        class: "hub-note",
        text: t(
          "An email is never sent by Coucou: your mail app opens with it written, and you send it.",
        ),
      }),
    ),
  );
}
