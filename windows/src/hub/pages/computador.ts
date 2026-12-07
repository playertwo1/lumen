// Página "Controle do PC" do Hub (J15.0b, M5.1, M5.3, M5.7): a chave geral "Pode controlar este PC" (desligada),
// a situação do Agent Desktop, a lista de aplicativos autorizados (vazia) e o que o Lumen sempre recusa.
// Cada clique e digitação só acontece depois do clique do dono no cartão do chat. Sem timer: lê quando abre e redesenha depois de cada clique. O nome do
// aplicativo entra na tela como texto (textContent), nunca como HTML.

import { clear, h } from "../../views/dom";
import {
  ComputadorBridge,
  comApp,
  semApp,
  textoDoAgente,
  type AgenteView,
  type ComputadorConfig,
  type ComputadorResult,
} from "../../core/computador";
import type { HubContext } from "../shell";
import { button, card, divider, label, row, toggle } from "../ui";
import { t } from "../../i18n/i18n";

export async function computadorPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "computador",
      t("PC control"),
      t("Lumen reads, clicks and types in the apps you authorize, through accessibility, and only after you approve each request on the card. Everything starts off."),
      [],
      true,
    ),
  );
  const message = h("div", { class: "hub-note ac-error", role: "alert" });
  const box = h("div", { class: "av-list" });
  page.append(message, box);

  let config: ComputadorConfig = { ligado: false, apps: [] };
  let agente: AgenteView | null = null;
  let asking = false;
  let typed = "";

  function show(result: ComputadorResult<ComputadorConfig>) {
    message.textContent = result.ok ? "" : result.error;
    if (result.ok) {
      config = { ligado: result.value.ligado === true, apps: Array.isArray(result.value.apps) ? result.value.apps : [] };
      asking = false;
    }
    draw();
  }

  function master(): HTMLElement {
    if (asking && !config.ligado) {
      return card(
        h("div", { class: "hub-note", text: t("Turn on \"Can control this PC\"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.") }),
        h("div", { class: "av-actions" },
          button(t("Yes, turn on"), () => void ComputadorBridge.ligar(true).then(show), "primary", true),
          button(t("Cancel"), () => { asking = false; draw(); }, "", true)),
      );
    }
    return card(
      row(t("Can control this PC"), t("Master switch. While it is off, Lumen reads, clicks and types nothing, even in authorized apps."),
        toggle(config.ligado, (on) => {
          if (on) { asking = true; draw(); } else void ComputadorBridge.ligar(false).then(show);
        })),
    );
  }

  function appsCard(): HTMLElement {
    const c = card(
      h("div", { class: "av-title", text: t("Authorized apps") }),
      h("div", { class: "hub-note", text: t("Lumen only works in the apps on this list, which starts empty. Use the name the app has in Windows, for example Notepad.") }),
    );
    if (config.apps.length === 0) c.append(h("div", { class: "hub-note", text: t("No app authorized yet.") }));
    for (const nome of config.apps) {
      c.append(divider(), row(nome, null, button(t("Remove"), () => void ComputadorBridge.apps(semApp(config.apps, nome)).then(show), "danger", true)));
    }
    const input = h("input", { type: "text", class: "hub-input", placeholder: t("App name"), "aria-label": t("App name"), value: typed }) as HTMLInputElement;
    input.addEventListener("input", () => { typed = input.value; });
    const add = () => {
      const r = comApp(config.apps, typed);
      if ("error" in r) { message.textContent = r.error; return; }
      typed = "";
      void ComputadorBridge.apps(r.apps).then(show);
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    c.append(divider(), h("div", { class: "av-actions" }, input, button(t("Add"), add, "primary", true)));
    c.append(divider(), h("div", { class: "hub-note", text: t("Lumen always refuses password fields, credential dialogs, Windows elevation prompts, administrator windows and anything from its secrets vault, even in authorized apps.") }));
    return c;
  }

  function draw() {
    clear(box);
    box.append(master(), label(t("Agent Desktop")));
    box.append(card(h("div", { class: "hub-note", text: agente ? textoDoAgente(agente) : t("Checking Agent Desktop…") })));
    box.append(label(t("Authorized apps")), appsCard());
  }

  show(await ComputadorBridge.config());
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo); depois só redesenha.
  void ComputadorBridge.diagnostico().then((r) => {
    agente = r.ok ? r.value : { estado: "falhou", versao: null };
    draw();
  });
}
