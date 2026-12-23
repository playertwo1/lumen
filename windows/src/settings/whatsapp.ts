// Settings → Integrations → WhatsApp (experimental) — a port of WhatsAppSettingsSection
// (WhatsAppViews.swift). Off until turned on. "Install WhatsApp" downloads GOWA from its GitHub
// releases on that click only; the QR to link WhatsApp shows right here. The gateway's address and
// credential go to the credential store through Rust, which never hands the credential back.

import { Bridge, onEvent } from "../core/bridge";
import { userErrorBanner } from "../core/user-error";
import {
  DEFAULT_PORT,
  DEFAULT_URLS,
  SILENCE_OPTIONS,
  WHATSAPP_GREEN,
  installError,
  installStepLabel,
  isInstalling,
  linkColor,
  linkLabel,
  showsLinkState,
  silenceLabel,
  silenceUntil,
  testResultLabel,
  webhookLine,
  type WaPrefs,
  type WaSettingsView,
} from "../core/whatsapp";
import { clear, h } from "../views/dom";
import { errorState } from "../hub/ui";
import { alertBanner } from "../core/live-region";
import { t, tl } from "../i18n/i18n";
import {
  guardAsyncButton,
  labeledRow,
  selectField,
  setSwitch,
  textField,
  wireDestructiveAction,
} from "./parts";

type Gateway = WaPrefs["gateway"];

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;

export interface WhatsAppSettingsHost {
  toggle: Toggle;
  /** Whether the WhatsApp pill is among the active ones. */
  pillActive(): boolean;
  /** Turns the pill on (when a slot is free) or off, and saves. */
  setPill(on: boolean): void;
  /** How many pills may be active. */
  maxPills: number;
}

export function whatsappSection(host: WhatsAppSettingsHost): HTMLElement {
  let view: WaSettingsView | null = null;
  let showAdvanced = false;
  /** The advanced fields are filled from Rust once, then left to the user while they type. */
  let fieldsFilled = false;
  let testing = false;
  let testResult = "";
  let lastInstall = "";

  // ── Built once ──
  const enableSwitch = host.toggle(false, (on) => void setEnabled(on));
  const muteSwitch = host.toggle(
    true,
    (on) => void setOptions({ muteGroups: on }),
  );
  const readSwitch = host.toggle(
    true,
    (on) => void setOptions({ markReadOnOpen: on }),
  );
  const body = h("div", { class: "stack-10" });
  const dynamic = h("div", { class: "stack-10" });
  // Silêncio do WhatsApp inteiro: quatro prazos, e a dica com "Reativar agora" enquanto vale.
  const silenceRow = h(
    "div",
    { class: "row" },
    h("label", { text: "Silenciar o WhatsApp" }),
    h(
      "div",
      { class: "row-gap-6" },
      ...SILENCE_OPTIONS.map(({ option, label }) =>
        h("button", {
          text: label,
          onclick: () =>
            void Bridge.whatsappSetSilence(silenceUntil(option, Date.now())),
        }),
      ),
    ),
  );
  const silenceNote = h("div", { class: "hint" });
  const silenceResume = h("button", {
    text: "Reativar agora",
    onclick: () => void Bridge.whatsappSetSilence(0),
  });
  const silenceNoteRow = h(
    "div",
    { class: "row row-tight" },
    silenceNote,
    silenceResume,
  );
  // Silenciar uma pessoa ou grupo: escolhe-se pelo nome entre as conversas recentes.
  const recentField = selectField(
    "Conversa",
    [["", "Escolha uma conversa"]],
    "",
    { selectClass: "field-grow" },
  );
  const recentSelect = recentField.select;
  const silenceChatBtn = h("button", {
    text: "Silenciar",
    onclick: () => {
      const id = recentSelect.value;
      if (id) void Bridge.whatsappIgnore(id);
    },
  });
  recentField.row.append(silenceChatBtn);
  const ignoredList = h("div", { class: "stack-4" });
  const addBtn = h("button", { text: t("Add") });
  const ignoreField = textField("Ignorar", {
    placeholder: tl("Phone number or chat id to ignore"),
    autocomplete: "off",
    spellcheck: false,
    inputClass: "field-grow",
    extra: [addBtn],
  });
  const ignoreInput = ignoreField.input;

  // Advanced
  const advancedBtn = h("button", { text: t("Advanced: your own gateway") });
  const advanced = h("div", { class: "stack-10" });
  const gatewayField = selectField<Gateway>(
    tl("Gateway"),
    [
      ["gowa", "GOWA"],
      ["openwa", "OpenWA"],
      ["orbit", "Usar a ponte do Orbit"],
    ],
    "gowa",
  );
  const gatewaySelect = gatewayField.select;
  const urlField = textField("Endereço", {
    autocomplete: "off",
    spellcheck: false,
    inputClass: "field-grow",
  });
  const urlInput = urlField.input;
  const credentialRemove = h("button", { class: "danger", text: t("Remove") });
  // The Orbit bridge takes no token: this row is for GOWA and OpenWA only.
  const credentialField = textField("Credencial", {
    type: "password",
    autocomplete: "off",
    spellcheck: false,
    inputClass: "field-grow",
    extra: [credentialRemove],
  });
  const credentialInput = credentialField.input;
  const credentialRow = credentialField.row;
  const orbitHint = h("div", {
    class: "hint",
    text: "Lê as conversas da ponte do Orbit neste computador (127.0.0.1). Nada é enviado por aqui: responda pelo Orbit. Não precisa instalar nada.",
  });
  let autoStart = false;
  const autoStartSwitch = host.toggle(false, (on) => {
    autoStart = on;
    drawAdvanced();
  });
  const pathInput = h("input", {
    type: "text",
    class: "field-grow",
    placeholder: t("Path to the GOWA binary (whatsapp)"),
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const autoStartHint = h("div", { class: "hint" });
  const autoStartBlock = h("div", { class: "stack-8" });
  const portInput = h("input", {
    type: "number",
    class: "field-w-90",
    min: "1024",
    max: "65535",
  }) as HTMLInputElement;
  const saveBtn = h("button", { class: "primary", text: t("Save WhatsApp") });
  const testBtn = h("button", { text: t("Test connection") });
  const testNote = h("div", { class: "hint" });
  const saveNote = h("div", {});

  const switchState = setSwitch;

  async function setOptions(
    change: Partial<{
      enabled: boolean;
      muteGroups: boolean;
      markReadOnOpen: boolean;
    }>,
  ) {
    const p = view?.prefs;
    if (!p) return;
    const next = {
      enabled: p.enabled,
      muteGroups: p.muteGroups,
      markReadOnOpen: p.markReadOnOpen,
      ...change,
    };
    try {
      await Bridge.whatsappSetOptions(
        next.enabled,
        next.muteGroups,
        next.markReadOnOpen,
      );
    } catch {
      // The next report puts the switches back as they are.
    }
  }

  /** WhatsAppController.setEnabled: on also makes room for its pill when a slot is free. */
  async function setEnabled(on: boolean) {
    await setOptions({ enabled: on });
    host.setPill(on);
    draw();
  }

  function addIgnored() {
    const raw = ignoreInput.value.trim();
    if (!raw) return;
    ignoreInput.value = "";
    void Bridge.whatsappIgnore(raw);
  }
  addBtn.addEventListener("click", addIgnored);
  ignoreInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addIgnored();
  });

  advancedBtn.addEventListener("click", () => {
    showAdvanced = !showAdvanced;
    drawAdvanced();
  });

  gatewaySelect.addEventListener("change", () => {
    const kind = selectedGateway();
    const typed = urlInput.value.trim();
    // Still on another gateway's default address: follow the switch.
    if (
      Object.entries(DEFAULT_URLS).some(
        ([name, url]) => name !== kind && url === typed,
      )
    )
      urlInput.value = "";
    drawAdvanced();
  });

  function selectedGateway(): Gateway {
    const value = gatewaySelect.value;
    return value === "openwa" || value === "orbit" ? value : "gowa";
  }

  async function saveGateway(credential: string | null) {
    const port = Number(portInput.value);
    saveNote.replaceChildren();
    try {
      await Bridge.whatsappSaveGateway({
        gateway: selectedGateway(),
        url: urlInput.value.trim(),
        credential,
        port:
          Number.isInteger(port) && port >= 1024 && port <= 65535
            ? port
            : (view?.prefs.port ?? DEFAULT_PORT),
        autoStart,
        gowaPath: pathInput.value.trim(),
      });
      credentialInput.value = "";
      return true;
    } catch (err) {
      saveNote.append(
        userErrorBanner(err, {
          fallback: "Não foi possível salvar a configuração do WhatsApp.",
          context: "settings.whatsapp",
        }),
      );
      return false;
    }
  }

  const credConfirmHost = h("div", {});
  saveBtn.addEventListener(
    "click",
    guardAsyncButton(saveBtn as HTMLButtonElement, async () => {
      const typed = credentialInput.value.trim();
      await saveGateway(typed ? typed : null);
    }),
  );
  wireDestructiveAction(credentialRemove as HTMLButtonElement, {
    host: credConfirmHost,
    message: t("Remove the saved WhatsApp gateway credential?"),
    confirmLabel: t("Remove"),
    onConfirm: async () => {
      await saveGateway("");
    },
  });
  testBtn.addEventListener(
    "click",
    guardAsyncButton(testBtn as HTMLButtonElement, async () => {
      const typed = credentialInput.value.trim();
      if (!(await saveGateway(typed ? typed : null))) return;
      testing = true;
      testResult = "";
      drawAdvanced();
      try {
        const result = await Bridge.whatsappTest();
        testResult = result ? testResultLabel(result, selectedGateway()) : "";
      } catch (err) {
        testResult = "";
        clear(saveNote);
        saveNote.append(
          userErrorBanner(err, {
            fallback: "Não foi possível testar a conexão do WhatsApp.",
            context: "settings.whatsapp.test",
          }),
        );
      } finally {
        testing = false;
        drawAdvanced();
      }
    }),
  );

  // ── Drawn from each report ──

  function drawAdvanced() {
    const v = view;
    advanced.style.display = showAdvanced ? "" : "none";
    if (!v) return;
    const kind = selectedGateway();
    urlInput.placeholder = DEFAULT_URLS[kind];
    credentialInput.placeholder = v.hasCredential
      ? `••••••••  ${t("(stored)")}`
      : kind === "gowa"
        ? t("Basic auth  (user:password, if set)")
        : t("API key  (owa_k1_…)");
    credentialRemove.style.display = v.hasCredential ? "" : "none";
    credentialRow.style.display = kind === "orbit" ? "none" : "";
    orbitHint.style.display = kind === "orbit" ? "" : "none";
    switchState(autoStartSwitch, autoStart);
    autoStartBlock.replaceChildren();
    if (kind === "gowa") {
      autoStartBlock.append(
        labeledRow(tl("Start GOWA automatically"), autoStartSwitch),
      );
      if (autoStart) {
        autoStartHint.textContent = t(
          "Coucou runs it on this computer only (127.0.0.1, the URL’s port), without downloading media, and stops it when Coucou quits. Its WhatsApp session stays in {path}.",
          { path: v.gowaDir },
        );
        autoStartBlock.append(
          labeledRow("Binário GOWA", pathInput, { describedBy: autoStartHint }),
          autoStartHint,
        );
      }
    }
    testBtn.disabled = testing;
    testNote.textContent = testing ? "…" : testResult;
  }

  function fillFields(v: WaSettingsView) {
    gatewaySelect.value = v.prefs.gateway;
    urlInput.value = v.url;
    portInput.value = String(v.prefs.port);
    autoStart = v.prefs.autoStart;
    pathInput.value = v.prefs.gowaPath;
    fieldsFilled = true;
  }

  function installBlock(v: WaSettingsView): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (isInstalling(v.install)) {
      out.push(h("div", { class: "hint", text: installStepLabel(v.install) }));
      return out;
    }
    if (v.installed) {
      const update = h("button", {
        text: t("Update"),
        onclick: () => void Bridge.whatsappInstall(),
      });
      const text = v.prefs.gowaVersion
        ? t("Gateway GOWA {version} installed, started by Coucou", {
            version: v.prefs.gowaVersion,
          })
        : t("Your GOWA gateway is set up");
      out.push(
        h(
          "div",
          { class: "row" },
          h("span", { style: `color:${WHATSAPP_GREEN}`, text: "✓" }),
          h("span", { class: "item-label", text }),
          h("span", { class: "spacer" }),
          update,
        ),
      );
    } else {
      out.push(
        h(
          "div",
          { class: "row" },
          h("button", {
            class: "primary",
            text: t("Install WhatsApp"),
            onclick: () => void Bridge.whatsappInstall(),
          }),
        ),
        h("div", {
          class: "hint",
          text: t(
            "Coucou downloads GOWA, the open-source gateway, from its GitHub page (about 15 MB, once), checks it and starts it. Then scan the QR code with your phone. No command line needed.",
          ),
        }),
      );
    }
    const failed = installError(v.install);
    if (failed) out.push(alertBanner({ class: "notice err", text: failed }));
    return out;
  }

  function linkState(v: WaSettingsView): HTMLElement[] {
    const out: HTMLElement[] = [];
    const orbit = v.prefs.gateway === "orbit";
    const text =
      v.link.state === "connected" && v.me
        ? t("Connected as {number}", { number: v.me })
        : linkLabel(v.link, v.prefs.gateway);
    out.push(
      h(
        "div",
        { class: "row row-tight" },
        h("i", { class: "dot", style: `background:${linkColor(v.link)}` }),
        h("span", { class: "item-label", text }),
      ),
    );
    if (v.link.state === "connected")
      out.push(h("div", { class: "hint", text: webhookLine(v.webhook) }));
    // The bridge's QR is scanned in Orbit: nothing to show here.
    if (v.link.state === "needsQr" && !orbit) {
      if (v.qr) {
        out.push(
          h(
            "div",
            { class: "row row-top" },
            h("img", {
              class: "qr wa-qr",
              src: v.qr,
              width: "168",
              height: "168",
              alt: t("QR code to link your phone"),
            }),
            h("div", {
              class: "hint wa-qr-copy",
              text: t(
                "On your phone: WhatsApp › Settings › Linked devices › Link a device, then scan this code.",
              ),
            }),
          ),
        );
      } else {
        out.push(
          h(
            "div",
            { class: "row row-tight" },
            h("span", {
              class: "hint",
              text: "Gerando código QR do WhatsApp…",
            }),
            h("button", {
              text: "Atualizar QR",
              onclick: () => void loadSettings(),
            }),
          ),
        );
      }
    }
    return out;
  }

  function draw() {
    const v = view;
    if (!v) return;
    // Installed by Coucou just now: the fields follow what it set.
    const install = JSON.stringify(v.install);
    if (!fieldsFilled || (install !== lastInstall && v.install.step === "done"))
      fillFields(v);
    lastInstall = install;
    switchState(enableSwitch, v.prefs.enabled);
    switchState(muteSwitch, v.prefs.muteGroups);
    switchState(readSwitch, v.prefs.markReadOnOpen);
    body.style.display = v.prefs.enabled ? "" : "none";
    const silenced = silenceLabel(v.prefs.silencedUntil, Date.now());
    silenceNote.textContent = silenced ?? "";
    silenceNoteRow.style.display = silenced ? "" : "none";
    // The picker keeps what was chosen while the list is redrawn.
    const chosen = recentSelect.value;
    recentSelect.replaceChildren(
      h("option", { value: "", text: "Escolha uma conversa" }),
      ...v.recent.map((c) => h("option", { value: c.id, text: c.name })),
    );
    recentSelect.value = v.recent.some((c) => c.id === chosen) ? chosen : "";

    const parts: HTMLElement[] = [];
    if (v.prefs.enabled && !host.pillActive()) {
      parts.push(
        h("div", {
          class: "hint hint-err",
          text: t(
            "Turn off another pill to make room for WhatsApp ({max} at most).",
            { max: host.maxPills },
          ),
        }),
      );
    }
    // One click: Coucou downloads GOWA, checks it and starts it. No command line.
    if (v.prefs.gateway === "gowa") parts.push(...installBlock(v));
    if (showsLinkState(v)) parts.push(...linkState(v));
    dynamic.replaceChildren(...parts);

    ignoredList.replaceChildren(
      ...v.ignored.map((chat) =>
        h(
          "div",
          { class: "row row-tight" },
          h("span", { class: "item-label", text: chat.name }),
          h("span", { class: "spacer" }),
          h("button", {
            text: "Reativar",
            onclick: () => void Bridge.whatsappUnignore(chat.id),
          }),
        ),
      ),
    );
    drawAdvanced();
  }

  advanced.append(
    gatewayField.row,
    orbitHint,
    urlField.row,
    credentialRow,
    credConfirmHost,
    autoStartBlock,
    labeledRow(t("Coucou’s webhook port"), portInput),
    h("div", { class: "row" }, saveBtn, testBtn),
    testNote,
    saveNote,
  );

  body.append(
    dynamic,
    silenceRow,
    silenceNoteRow,
    labeledRow(t("Mute groups (unless I’m mentioned)"), muteSwitch),
    labeledRow(t("Mark as read when I open a conversation"), readSwitch),
    h("div", {
      class: "hint",
      text: t(
        "Off: marked read only when you reply. Never when a message just arrives.",
      ),
    }),
    h("div", { class: "subhead", text: "Silenciar pessoa ou grupo" }),
    recentField.row,
    ignoreField.row,
    h("div", { class: "subhead", text: "Silenciados" }),
    ignoredList,
    h("div", {
      class: "hint",
      text: t(
        "Coucou only talks to the gateway on this computer. Messages stay in memory, are never logged or saved, and are forgotten when Coucou quits. No photo or media is ever downloaded.",
      ),
    }),
    h("div", { class: "row" }, advancedBtn),
    advanced,
  );

  const stateBox = h("div", { class: "hub-state-slot" });
  const enableRow = labeledRow(t("Show my WhatsApp messages"), enableSwitch);
  const section = h(
    "section",
    {},
    h(
      "h2",
      {},
      h("i", { class: "dot", style: `background:${WHATSAPP_GREEN}` }),
      h("span", { text: t("WhatsApp (experimental)") }),
    ),
    h("div", {
      class: "hint hint-warn",
      text: t(
        "Unofficial integration: it goes through a gateway you run on this computer. Use it on your own account only. WhatsApp may restrict accounts that abuse it.",
      ),
    }),
    stateBox,
    enableRow,
    body,
  );
  body.style.display = "none";
  advanced.style.display = "none";

  let loadingSettings = false;

  const showLoadError = () => {
    if (view) return;
    enableRow.style.display = "none";
    body.style.display = "none";
    clear(stateBox);
    stateBox.append(
      errorState(
        "Não foi possível carregar o WhatsApp",
        "Não foi possível ler as configurações do WhatsApp agora. Tente novamente.",
        () => void loadSettings(),
        "Tentar de novo",
      ),
    );
  };

  const apply = (v: WaSettingsView | null) => {
    if (!v) {
      showLoadError();
      return;
    }
    clear(stateBox);
    enableRow.style.display = "";
    view = v;
    draw();
  };

  const loadSettings = async () => {
    if (loadingSettings) return;
    loadingSettings = true;
    try {
      const v = await Bridge.whatsappSettings();
      apply(v);
    } catch {
      showLoadError();
    } finally {
      loadingSettings = false;
    }
  };

  void loadSettings();
  let off: (() => void) | null = null;
  void onEvent<WaSettingsView>("whatsapp-settings", (v) => {
    // A section drawn again (another page, a language change) leaves this one behind.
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
