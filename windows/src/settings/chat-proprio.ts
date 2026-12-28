// Ajustes → WhatsApp pessoal → "Mensagem para você mesmo" (J7): liga o painel do ajudante no chat
// do próprio dono, cria ou troca o PIN do risco alto e desbloqueia depois de 3 erros. O PIN só é
// criado aqui, no PC; esta tela o manda ao Rust e não o guarda nem o mostra.

import { Bridge } from "../core/bridge";
import {
  chatProprioProblem,
  isValidPin,
  pinLine,
  type ChatProprioView,
} from "../core/chat-proprio";
import { h } from "../views/dom";
import { alertBanner, announce, statusBanner } from "../core/live-region";
import { userErrorBanner } from "../core/user-error";
import { t } from "../i18n/runtime";
import {
  guardAsyncButton,
  labeledRow,
  setSwitch,
  wireDestructiveAction,
} from "./parts";

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;

export function chatProprioSection(host: { toggle: Toggle }): HTMLElement {
  let view: ChatProprioView | null = null;

  const enableSwitch = host.toggle(
    false,
    (on) => void act(() => Bridge.chatProprioSetEnabled(on)),
  );
  const problem = alertBanner({ class: "notice err", style: "display:none" });
  let lastProblem = "";
  const pinState = h("div", { class: "hint" });
  const pinInput = h("input", {
    type: "password",
    inputmode: "numeric",
    maxlength: "4",
    autocomplete: "off",
    spellcheck: "false",
    placeholder: t("New PIN (4 digits)"),
    "aria-label": t("New PIN (4 digits)"),
    class: "field-w-130",
  }) as HTMLInputElement;
  const pinBtn = h("button", {
    class: "primary",
    text: t("Save PIN"),
  }) as HTMLButtonElement;
  const clearBtn = h("button", {
    class: "danger",
    text: t("Remove PIN"),
  }) as HTMLButtonElement;
  const unlockBtn = h("button", {
    text: t("Unblock high-risk approval"),
  }) as HTMLButtonElement;
  const confirmHost = h("div", {});
  const note = h("div", {});
  const body = h("div", { class: "stack-10" });

  async function act(run: () => Promise<ChatProprioView | undefined>) {
    note.replaceChildren();
    try {
      const next = await run();
      if (next) {
        view = next;
        draw();
      }
    } catch (err) {
      setSwitch(enableSwitch, view?.enabled ?? false);
      note.append(
        userErrorBanner(err, {
          fallback: "Não foi possível salvar a configuração do chat próprio.",
          context: "settings.chatProprio",
        }),
      );
    }
  }

  pinBtn.addEventListener(
    "click",
    guardAsyncButton(pinBtn, async () => {
      const pin = pinInput.value;
      if (!isValidPin(pin)) {
        note.replaceChildren(
          alertBanner({
            class: "notice err",
            text: t("The PIN must have exactly 4 digits."),
          }),
        );
        return;
      }
      pinInput.value = "";
      await act(async () => {
        const next = await Bridge.chatProprioSetPin(pin);
        note.append(statusBanner({ class: "hint", text: t("PIN saved.") }));
        return next;
      });
    }),
  );
  wireDestructiveAction(clearBtn, {
    host: confirmHost,
    message: t("Remove the PIN for high-risk actions?"),
    confirmLabel: t("Remove PIN"),
    onConfirm: () => act(() => Bridge.chatProprioClearPin()),
  });
  unlockBtn.addEventListener(
    "click",
    guardAsyncButton(unlockBtn, () => act(() => Bridge.chatProprioUnlock())),
  );

  function draw() {
    const v = view;
    if (!v) return;
    setSwitch(enableSwitch, v.enabled);
    body.style.display = v.enabled ? "" : "none";
    const text = chatProprioProblem(v);
    problem.textContent = text;
    problem.style.display = text ? "" : "none";
    if (text && text !== lastProblem) {
      lastProblem = text;
      announce(text, { politeness: "assertive" });
    } else if (!text) {
      lastProblem = "";
    }
    pinState.textContent = pinLine(v);
    pinBtn.textContent = v.hasPin ? t("Change PIN") : t("Create PIN");
    clearBtn.style.display = v.hasPin ? "" : "none";
    unlockBtn.style.display = v.locked ? "" : "none";
  }

  body.append(
    problem,
    h("div", { class: "subhead", text: t("PIN for high-risk actions") }),
    pinState,
    h("div", { class: "row row-tight" }, pinInput, pinBtn, clearBtn, unlockBtn),
    confirmHost,
    h("div", {
      class: "hint",
      text: t(
        "The PIN is only created or changed here, on this computer. It is kept as a salted hash in the system vault and never appears in logs or in the chat. 1 allows and 2 denies low and medium risk; high risk needs 1 and then the PIN.",
      ),
    }),
  );
  body.style.display = "none";
  problem.style.display = "none";

  const section = h(
    "div",
    { class: "stack-10" },
    h("div", { class: "subhead", text: t("“Message yourself” chat") }),
    h("div", {
      class: "hint",
      text: t(
        "Lumen sends its notices to your own number and you can reply there: “what is waiting for me?”, “summarize the conversation with NAME”, 1 to allow and 2 to deny an action. Only to your own number; to anyone else nothing leaves without your click.",
      ),
    }),
    labeledRow(t("Use the “Message yourself” chat"), enableSwitch),
    body,
    note,
  );
  void Bridge.chatProprioSettings().then((v) => {
    if (v) {
      view = v;
      draw();
    }
  });
  return section;
}
