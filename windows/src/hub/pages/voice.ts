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
} from "../ui";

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
      t("Voice"),
      `Escolha como o ${PRODUCT_NAME} lê avisos e falas em voz alta.`,
    ),
    prefsSaver.errorEl,
  );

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
        text: `Os comandos de voz « OK ${PRODUCT_NAME} » foram removidos. O texto só sai deste computador para a ElevenLabs se você escolher essa saída para leitura em voz alta.`,
      }),
    ),
  );
}
