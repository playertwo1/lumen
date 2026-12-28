// « OK Coucou »: say it, then ask anything. Turning it on, how Coucou answers
// out loud, and what leaves the computer. Port of the Mac's Settings → Voice.

import { h } from "../../views/dom";
import { redrawPreservingFocus } from "../../views/a11y";
import { PRODUCT_NAME, t, tl } from "../../i18n/runtime";
import { Bridge } from "../../core/bridge";
import { userErrorText } from "../../core/user-error";
import type { VoiceOutput } from "../../core/flow";
import { createPrefsSaver } from "../prefs-save";
import type { HubContext } from "../shell";
import {
  anchor,
  button,
  card,
  createAsyncActionGuard,
  divider,
  label,
  row,
  sectionNoticeSlot,
  segmented,
  syncSegmented,
  textInput,
  toggle,
} from "../ui";
import { modelsControl } from "./flowsettings";

const ELEVEN = "elevenlabs-api-key";
/** Where secrets.rs keeps the keys on this OS (same words as Notch → Chat). */
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

function tagSegmented(seg: HTMLElement, prefix: string): HTMLElement {
  for (const b of seg.querySelectorAll("button")) {
    const val = b.getAttribute("data-value");
    if (val !== null) b.setAttribute("data-focus-key", `${prefix}-${val}`);
  }
  return seg;
}

function elevenKey(): HTMLElement {
  const wrap = h("div", { class: "hub-control-stack" });
  const box = h("div", { class: "hub-control-row" });
  const notice = sectionNoticeSlot();
  const keyGuard = createAsyncActionGuard();
  wrap.append(box, notice.el);
  const draw = async () => {
    const present = (await Bridge.secretPresent(ELEVEN)) ?? false;
    notice.clear();
    redrawPreservingFocus(box, () => {
      if (present) {
        const removeBtn = button(
          t("Remove"),
          () => {
            if (keyGuard.busy) return;
            notice.clear();
            void keyGuard
              .run(
                async () => {
                  await Bridge.secretClear(ELEVEN);
                  await draw();
                },
                {
                  button: removeBtn,
                  pendingText: "Removendo…",
                },
              )
              .catch((err) => {
                notice.show(
                  userErrorText(
                    err,
                    "Não foi possível remover a chave da ElevenLabs.",
                    { context: "voice.elevenlabs.clear" },
                  ),
                  { controls: removeBtn, focusFirst: true, force: true },
                );
              });
          },
          "",
          true,
        );
        removeBtn.setAttribute("data-focus-key", "voice-elevenlabs-remove");
        box.append(
          h("span", {
            class: "hub-note is-ready",
            text: `✓ ${t("Key saved in the {store}.", { store: KEY_STORE })}`,
          }),
          removeBtn,
        );
        return;
      }
      const keyField = textInput(tl("ElevenLabs key"), {
        type: "password",
        placeholder: tl("ElevenLabs key"),
        autocomplete: "off",
        spellcheck: false,
        inputClass: "hub-key-input",
        visuallyHiddenLabel: true,
        onEnter: () => submitSave(),
        onInput: () => {
          input.classList.remove("err");
          notice.clear();
        },
      });
      const input = keyField.input;
      input.setAttribute("data-focus-key", "voice-elevenlabs-input");
      const submitSave = () => {
        if (keyGuard.busy) return;
        const value = input.value.trim();
        if (!value) {
          input.classList.add("err");
          notice.show("Informe a chave da ElevenLabs antes de salvar.", {
            controls: input,
            focusFirst: true,
            force: true,
          });
          return;
        }
        input.classList.remove("err");
        notice.clear();
        void keyGuard
          .run(
            async () => {
              await Bridge.secretSet(ELEVEN, value);
              await draw();
            },
            {
              button: save,
              controls: [input],
              pendingText: "Salvando…",
            },
          )
          .catch((err) => {
            input.classList.add("err");
            notice.show(
              userErrorText(
                err,
                "Não foi possível salvar a chave da ElevenLabs.",
                { context: "voice.elevenlabs.save" },
              ),
              { controls: input, focusFirst: true, force: true },
            );
          });
      };
      const save = button(t("Save key"), () => submitSave(), "primary", true);
      save.setAttribute("data-focus-key", "voice-elevenlabs-save");
      box.append(keyField.el, save);
    });
  };
  void draw();
  return wrap;
}

export async function voicePage(page: HTMLElement, ctx: HubContext) {
  await ctx.refresh();
  const prefsSaver = createPrefsSaver(ctx);
  page.append(
    ctx.hero(
      "voice",
      `OK ${PRODUCT_NAME}`,
      t(
        "Say « OK Coucou », then ask anything: add a pill, play music, the weather, an email to prepare.",
      ),
    ),
    prefsSaver.errorEl,
  );

  page.append(label(t("Listening")));
  const main = anchor("voice.wake", card());
  const whisperRow = row(
    t("Whisper, on your computer"),
    t("Hears « OK Coucou » here, without the internet."),
    modelsControl(ctx, () => drawListening(), "whisper"),
  );
  const drawListening = () => {
    const curStatus = ctx.status;
    const curPrefs = curStatus.prefs;
    const ready = curStatus.models.whisper?.state === "ready";
    redrawPreservingFocus(main, () => {
      const wakeToggle = toggle(
        curPrefs.voice,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.voice = on;
            },
            rollback: () => drawListening(),
            onSuccess: () => drawListening(),
          }),
        { labelledByRow: true },
      );
      wakeToggle.setAttribute("data-focus-key", "voice-wake-toggle");

      const viaChatToggle = toggle(
        curPrefs.voiceViaChat,
        (on) =>
          void prefsSaver.save({
            change: (p) => {
              p.voiceViaChat = on;
            },
            rollback: () => drawListening(),
            onSuccess: () => drawListening(),
          }),
        { labelledByRow: true },
      );
      viaChatToggle.setAttribute("data-focus-key", "voice-via-chat-toggle");

      main.append(
        row(
          t("Listen for « OK Coucou »"),
          t(
            "The microphone stays open; only what follows « OK Coucou » goes further.",
          ),
          wakeToggle,
        ),
        divider(),
        row(
          t("Spoken requests use the chat"),
          t(
            "What follows « OK Coucou » goes through the same chat as typed requests, with the same tools and permissions. Nothing is approved by voice: every approval stays a click on the card.",
          ),
          viaChatToggle,
        ),
        divider(),
        whisperRow,
      );
      if (curPrefs.voice && !curPrefs.voiceViaChat && !curStatus.hasClaudeKey) {
        const openChatBtn = button(
          t("Open Chat"),
          () => void ctx.navigate("chat"),
          "",
          true,
        );
        openChatBtn.setAttribute("data-focus-key", "voice-open-chat");
        main.append(
          h(
            "div",
            { class: "hub-warn hub-warn-action" },
            h("span", {
              text: t(
                "Coucou answers with Claude: add your Claude key in Agents and connections → Chat.",
              ),
            }),
            openChatBtn,
          ),
        );
      } else if (curPrefs.voice && !ready) {
        main.append(
          h("div", {
            class: "hub-warn",
            text: t("Download the voice model so Coucou can hear you."),
          }),
        );
      }
    });
  };
  drawListening();
  page.append(main);

  page.append(label(t("Answers")));
  const outputs: [VoiceOutput, string][] = [
    ["system", t("System voice")],
    ["elevenlabs", "ElevenLabs"],
    ["off", t("Text only")],
  ];
  const answers = anchor("voice.tts", card());
  const drawAnswers = () => {
    const curPrefs = ctx.status.prefs;
    redrawPreservingFocus(answers, () => {
      const outputControl = tagSegmented(
        segmented(outputs, curPrefs.voiceOutput, (v) => {
          void prefsSaver.save({
            change: (p) => {
              p.voiceOutput = v;
            },
            rollback: () => drawAnswers(),
            onSuccess: () => drawAnswers(),
          });
        }),
        "voice-output",
      );
      answers.append(row(t("Coucou answers out loud"), null, outputControl));
      if (curPrefs.voiceOutput === "elevenlabs") {
        const genderControl = tagSegmented(
          segmented(
            [
              ["female", t("Female")],
              ["male", t("Male")],
            ],
            curPrefs.voiceGender,
            (g) => {
              void prefsSaver.save({
                change: (p) => {
                  p.voiceGender = g;
                },
                rollback: (p) => syncSegmented(genderControl, p.voiceGender),
              });
            },
          ),
          "voice-gender",
        );
        answers.append(
          divider(),
          row(t("Voice"), null, genderControl),
          divider(),
          row(t("ElevenLabs key"), null, elevenKey()),
        );
      }
    });
  };
  drawAnswers();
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
