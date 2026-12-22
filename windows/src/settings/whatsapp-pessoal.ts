// Ajustes → Integrações → WhatsApp pessoal (somente leitura), J1. Uma segunda instância da ponte
// `whatsapp-pj-mcp`, vinculada ao número pessoal, que o Lumen só lê: conversas individuais e os
// grupos que o dono ligar, com "não ler esta conversa" por conversa. O texto lido fica no
// armazenamento cifrado do Rust; esta tela só vê códigos, nomes de conversa e contagens.

import { Bridge, onEvent } from "../core/bridge";
import { statusBanner } from "../core/live-region";
import { userErrorBanner } from "../core/user-error";
import { createInlineConfirmScope } from "../hub/ui";
import {
  pessoalAudioLine,
  pessoalLinkColor,
  pessoalLinkLabel,
  pessoalMoreLabel,
  pessoalQrDelay,
  pessoalQrSrc,
  pessoalQrWanted,
  pessoalReasonLabel,
  pessoalStoreLine,
  sortChats,
  type PessoalChat,
  type PessoalLink,
  type PessoalView,
} from "../core/whatsapp-pessoal";
import { WHATSAPP_GREEN } from "../core/whatsapp";
import { chatProprioSection } from "./chat-proprio";
import { h } from "../views/dom";
import { t, tl } from "../i18n/i18n";
import { labeledRow, setSwitch } from "./parts";

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;

export interface PessoalSettingsHost {
  toggle: Toggle;
}

export function whatsappPessoalSection(host: PessoalSettingsHost): HTMLElement {
  let view: PessoalView | null = null;
  let showAdvanced = false;
  let fieldsFilled = false;
  let testing = false;
  let erasing = false;
  let testResult: PessoalLink | null = null;
  let autoStart = false;
  // O QR de pareamento: só enquanto o bloco está aberto, a página visível e sem aparelho vinculado.
  let qrTimer: ReturnType<typeof setTimeout> | null = null;
  let qrBusy = false;
  let qrSrc: string | null = null;

  const enableSwitch = host.toggle(false, (on) => void save({ enabled: on }));
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const dynamic = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const chatList = h("div", {
    style: "display:flex;flex-direction:column;gap:4px",
  });
  const storeLine = h("div", { class: "hint" });
  const audioLine = h("div", { class: "hint" });
  const eraseBtn = h("button", {
    class: "danger",
    text: t("Erase all copies"),
  }) as HTMLButtonElement;
  const eraseConfirmSlot = h("div", { class: "hub-confirm-slot" });
  const eraseNote = h("div", {});
  const eraseConfirm = createInlineConfirmScope();
  const testBtn = h("button", { text: t("Test connection") });
  const testNote = h("div", { class: "hint" });
  const qrBox = h("div", {
    style: "display:flex;flex-direction:column;gap:6px;align-items:flex-start",
  });

  const advancedBtn = h("button", {
    text: t("Advanced: bridge program and ports"),
  });
  const advanced = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const portInput = h("input", {
    type: "number",
    min: "1024",
    max: "65535",
    style: "width:90px",
  }) as HTMLInputElement;
  const approvalInput = h("input", {
    type: "number",
    min: "1024",
    max: "65535",
    style: "width:90px",
  }) as HTMLInputElement;
  const pathInput = h("input", {
    type: "text",
    placeholder: tl("Path to the bridge program (whatsapp-bridge.exe)"),
    autocomplete: "off",
    spellcheck: "false",
    style: "flex:1 1 auto;min-width:0",
  }) as HTMLInputElement;
  const autoStartSwitch = host.toggle(false, (on) => {
    autoStart = on;
    drawAdvanced();
  });
  const autoStartHint = h("div", { class: "hint" });
  const saveBtn = h("button", {
    class: "primary",
    text: t("Save personal WhatsApp"),
  });
  const saveNote = h("div", {});

  const switchState = setSwitch;

  async function save(change: Partial<{ enabled: boolean }> = {}) {
    const p = view?.prefs;
    if (!p) {
      if (change.enabled !== undefined) switchState(enableSwitch, false);
      return false;
    }
    const port = Number(portInput.value);
    const approvalPort = Number(approvalInput.value);
    const valid = (n: number, fallback: number) =>
      Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : fallback;
    saveNote.replaceChildren();
    try {
      await Bridge.pessoalSave({
        enabled: change.enabled ?? p.enabled,
        autoStart,
        bridgePath: pathInput.value.trim(),
        port: valid(port, p.port),
        approvalPort: valid(approvalPort, p.approvalPort),
      });
      return true;
    } catch (err) {
      if (change.enabled !== undefined) switchState(enableSwitch, p.enabled);
      saveNote.append(
        userErrorBanner(err, {
          fallback:
            "Não foi possível salvar as configurações do WhatsApp pessoal.",
          context: "settings.whatsappPessoal",
        }),
      );
      return false;
    }
  }

  advancedBtn.addEventListener("click", () => {
    showAdvanced = !showAdvanced;
    drawAdvanced();
  });
  saveBtn.addEventListener("click", () => void save());
  eraseBtn.addEventListener("click", () => {
    if (erasing) return;
    eraseConfirm.open({
      message:
        "Apagar todas as cópias locais do WhatsApp pessoal? As mensagens no aparelho não são alteradas.",
      trigger: eraseBtn,
      host: eraseConfirmSlot,
      confirmLabel: t("Erase all copies"),
      onConfirm: async () => {
        if (erasing) return;
        erasing = true;
        eraseBtn.disabled = true;
        eraseNote.replaceChildren();
        try {
          await Bridge.pessoalEraseAll();
          eraseNote.append(
            statusBanner({
              class: "notice ok",
              text: "Todas as cópias locais foram apagadas.",
            }),
          );
        } catch (err) {
          eraseNote.append(
            userErrorBanner(err, {
              fallback:
                "Não foi possível apagar as cópias do WhatsApp pessoal.",
              context: "settings.whatsappPessoal.eraseAll",
            }),
          );
        } finally {
          erasing = false;
          eraseBtn.disabled = false;
        }
      },
    });
  });
  testBtn.addEventListener("click", async () => {
    testing = true;
    testResult = null;
    drawAdvanced();
    testResult = (await Bridge.pessoalTest()) ?? null;
    testing = false;
    drawAdvanced();
  });

  const pageHidden = () => document.visibilityState === "hidden";

  function stopQr() {
    if (qrTimer) clearTimeout(qrTimer);
    qrTimer = null;
    qrSrc = null;
    qrBox.replaceChildren();
  }

  function drawQr() {
    qrBox.replaceChildren(
      ...(qrSrc
        ? [
            h("img", {
              src: qrSrc,
              alt: t("QR code to link your phone"),
              width: "200",
              height: "200",
              style: "background:#fff;border-radius:6px",
            }),
            h("div", {
              class: "hint",
              text: t(
                "On your phone: WhatsApp › Linked devices › Link a device",
              ),
            }),
          ]
        : []),
    );
  }

  /** Pede o QR e marca o próximo pedido para pouco antes de ele expirar. Sem timer fora do bloco aberto. */
  async function refreshQr() {
    qrTimer = null;
    if (
      qrBusy ||
      !section.isConnected ||
      pageHidden() ||
      !pessoalQrWanted(view)
    )
      return;
    qrBusy = true;
    let next = 20_000;
    try {
      const qr = await Bridge.pessoalQr();
      if (!pessoalQrWanted(view)) return;
      qrSrc = qr ? pessoalQrSrc(qr.svg) : null;
      next = pessoalQrDelay(qr?.expiresAt, Date.now());
      drawQr();
    } finally {
      qrBusy = false;
      if (pessoalQrWanted(view) && section.isConnected && !pageHidden()) {
        qrTimer = setTimeout(() => void refreshQr(), next);
      }
    }
  }

  function syncQr() {
    if (!pessoalQrWanted(view)) {
      stopQr();
    } else if (!qrTimer && !qrBusy) {
      void refreshQr();
    }
  }

  const onVisibility = () => {
    if (!section.isConnected) {
      document.removeEventListener("visibilitychange", onVisibility);
      stopQr();
    } else if (pageHidden()) {
      if (qrTimer) clearTimeout(qrTimer);
      qrTimer = null;
    } else {
      syncQr();
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  function chatRow(chat: PessoalChat): HTMLElement {
    const reads = chat.reason === "individual" || chat.reason === "groupOn";
    const buttons: HTMLElement[] = [];
    if (chat.group && chat.reason !== "noRead") {
      buttons.push(
        h("button", {
          text:
            chat.reason === "groupOn"
              ? t("Stop reading this group")
              : t("Read this group"),
          onclick: () =>
            void Bridge.pessoalSetGroup(chat.id, chat.reason !== "groupOn"),
        }),
      );
    }
    if (reads || chat.reason === "groupOff") {
      if (reads) {
        buttons.push(
          h("button", {
            text: t("Don’t read this chat"),
            onclick: () => void Bridge.pessoalSetNoRead(chat.id, true),
          }),
        );
      }
    } else if (chat.reason === "noRead") {
      buttons.push(
        h("button", {
          text: t("Read this chat again"),
          onclick: () => void Bridge.pessoalSetNoRead(chat.id, false),
        }),
      );
    }
    const kept =
      chat.copied > 0
        ? ` · ${t("Messages kept: {count}", { count: chat.copied })}`
        : "";
    const left = pessoalMoreLabel(chat.more);
    const outside = left ? ` · ${left}` : "";
    return h(
      "div",
      { class: "row", style: "gap:8px;align-items:center" },
      h("span", { style: "font-size:12.5px", text: chat.name || chat.id }),
      h("span", {
        class: "hint",
        text: `${pessoalReasonLabel(chat.reason)}${kept}${outside}`,
      }),
      h("span", { class: "spacer" }),
      ...buttons,
    );
  }

  function drawAdvanced() {
    advanced.style.display = showAdvanced ? "" : "none";
    const v = view;
    if (!v) return;
    switchState(autoStartSwitch, autoStart);
    autoStartHint.style.display = autoStart ? "" : "none";
    autoStartHint.textContent = t(
      "Lumen starts it on this computer only (127.0.0.1), with its own data folder at {path}. A bridge you started yourself is never stopped by Lumen.",
      { path: v.bridgeDir },
    );
    testBtn.disabled = testing;
    testNote.textContent = testing
      ? "…"
      : testResult
        ? pessoalLinkLabel(testResult, v.me)
        : "";
  }

  function fillFields(v: PessoalView) {
    portInput.value = String(v.prefs.port);
    approvalInput.value = String(v.prefs.approvalPort);
    pathInput.value = v.prefs.bridgePath;
    autoStart = v.prefs.autoStart;
    fieldsFilled = true;
  }

  function draw() {
    const v = view;
    if (!v) return;
    if (!fieldsFilled) fillFields(v);
    switchState(enableSwitch, v.prefs.enabled);
    body.style.display = v.prefs.enabled ? "" : "none";

    const parts: HTMLElement[] = [
      h(
        "div",
        { class: "row", style: "gap:8px" },
        h("i", {
          class: "dot",
          style: `background:${pessoalLinkColor(v.link)}`,
        }),
        h("span", {
          style: "font-size:12.5px",
          text: pessoalLinkLabel(v.link, v.me),
        }),
      ),
    ];
    if (v.link.state === "noDevice" || v.link.state === "down") {
      parts.push(
        h("div", {
          class: "hint",
          text: t(
            "When Lumen starts the bridge, the QR code to link your number appears here. If you start the bridge by hand, scan its QR code or use --pair-phone, and link it in WhatsApp › Linked devices. Nothing from the Orbit bridge is touched.",
          ),
        }),
      );
    }
    if (pessoalQrWanted(v)) parts.push(qrBox);
    dynamic.replaceChildren(...parts);
    syncQr();

    const chats = sortChats(v.chats);
    chatList.replaceChildren(
      ...(chats.length
        ? chats.map(chatRow)
        : [
            h("div", {
              class: "hint",
              text: t(
                "No conversations listed yet. They appear once the bridge is connected.",
              ),
            }),
          ]),
    );
    eraseConfirm.close(false);
    storeLine.textContent = pessoalStoreLine(v);
    audioLine.textContent = pessoalAudioLine(v.audioQueued);
    audioLine.style.display = v.audioQueued > 0 ? "" : "none";
    eraseBtn.style.display = v.storedChats > 0 ? "" : "none";
    eraseBtn.disabled = erasing;
    drawAdvanced();
  }

  advanced.append(
    labeledRow(t("Bridge port"), portInput),
    labeledRow(t("Approval Gate port"), approvalInput),
    labeledRow(t("Start the bridge automatically"), autoStartSwitch),
    labeledRow(tl("Bridge program"), pathInput, { describedBy: autoStartHint }),
    autoStartHint,
    h("div", { class: "row" }, saveBtn),
  );

  body.append(
    dynamic,
    h("div", { class: "row" }, testBtn),
    testNote,
    h("div", { class: "subhead", text: t("Conversations Lumen reads") }),
    h("div", {
      class: "hint",
      text: t(
        "Individual chats are read. Groups only when you turn them on. “Don’t read this chat” skips it and erases its copy.",
      ),
    }),
    chatList,
    h("div", {
      class: "hint",
      text: t(
        "Only the last 48 hours, up to 50 messages per chat, are read; the rest shows as “and N more messages”. Voice notes are transcribed on this computer with the dictation model, without internet. If the model isn’t installed, or ffmpeg is missing for a voice note, they stay as “[áudio]”.",
      ),
    }),
    storeLine,
    audioLine,
    h("div", { class: "row" }, eraseBtn),
    eraseConfirmSlot,
    eraseNote,
    h("div", {
      class: "hint",
      text: t(
        "Nothing is sent from here: this bridge is only read. Text is kept only in the encrypted copy and never written to logs.",
      ),
    }),
    chatProprioSection(host),
    h("div", { class: "row" }, advancedBtn),
    advanced,
  );

  const section = h(
    "section",
    {},
    h(
      "h2",
      {},
      h("i", { class: "dot", style: `background:${WHATSAPP_GREEN}` }),
      h("span", { text: t("Personal WhatsApp (read-only)") }),
    ),
    h("div", {
      class: "hint",
      text: t(
        "Lumen reads your personal WhatsApp through a second instance of the bridge, with its own port, folder and linked phone, apart from Orbit’s.",
      ),
    }),
    labeledRow(t("Read my personal WhatsApp"), enableSwitch),
    body,
    saveNote,
  );
  body.style.display = "none";
  advanced.style.display = "none";

  const apply = (v: PessoalView | null) => {
    if (!v) return;
    view = v;
    draw();
  };
  void Bridge.pessoalSettings().then(apply);
  let off: (() => void) | null = null;
  void onEvent<PessoalView>("whatsapp-pessoal", (v) => {
    // Uma seção desenhada de novo (outra página, troca de idioma) deixa esta para trás.
    if (!section.isConnected && view) {
      off?.();
      return;
    }
    apply(v);
  }).then((unlisten) => {
    off = unlisten;
  });
  return section;
}
