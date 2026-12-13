// Página "Navegação web" do Hub (J16, M6.1 e M6.2): a chave geral "Pode navegar na web" (desligada), a
// situação do Agent Browser e a lista de domínios permitidos (vazia). O Lumen lê páginas e age nelas (M6.4 e M6.5), num navegador
// isolado e só quando o chat pede. Sem timer: lê quando abre e redesenha depois de cada clique. O domínio
// entra na tela como texto (textContent), nunca como HTML.

import { liveBannerSlot } from "../../core/live-region";
import { clear, h } from "../../views/dom";
import {
  WebBridge,
  comDominio,
  semDominio,
  textoDoNavegador,
  textoDoNavegadorDoDono,
  COMANDO_DO_NAVEGADOR,
  type NavegadorView,
  type WebConfig,
  type WebResult,
} from "../../core/navegacaoweb";
import type { HubContext } from "../shell";
import { button, card, divider, emptyState, label, row, toggle } from "../ui";
import { t } from "../../i18n/i18n";

export async function navegacaoWebPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "navegacaoWeb",
      t("Web browsing"),
      t(
        "Lumen reads pages on the sites you allow, in your own browser (Chrome or Edge), only when you ask in the chat. Everything starts off.",
      ),
      [],
      true,
    ),
  );
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const box = h("div", { class: "av-list" });
  page.append(message.el, box);

  let config: WebConfig = { ligado: false, dominios: [] };
  let navegador: NavegadorView | null = null;
  let asking = false;
  let typed = "";

  function show(result: WebResult<WebConfig>) {
    if (result.ok) {
      message.clear();
      config = {
        ligado: result.value.ligado === true,
        dominios: Array.isArray(result.value.dominios)
          ? result.value.dominios
          : [],
      };
      asking = false;
    } else {
      message.show(result.error, { force: true });
    }
    draw();
  }

  function master(): HTMLElement {
    if (asking && !config.ligado) {
      return card(
        h("div", {
          class: "hub-note",
          text: t(
            'Turn on "Can browse the web"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in your own browser, with the logins you have there. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.',
          ),
        }),
        h(
          "div",
          { class: "av-actions" },
          button(
            t("Yes, turn on"),
            () => void WebBridge.ligar(true).then(show),
            "primary",
            true,
          ),
          button(
            t("Cancel"),
            () => {
              asking = false;
              draw();
            },
            "",
            true,
          ),
        ),
      );
    }
    return card(
      row(
        t("Can browse the web"),
        t(
          "Master switch. While it is off, Lumen opens no page, even on allowed domains.",
        ),
        toggle(config.ligado, (on) => {
          if (on) {
            asking = true;
            draw();
          } else void WebBridge.ligar(false).then(show);
        }),
      ),
    );
  }

  function dominiosCard(): HTMLElement {
    const c = card(
      h("div", { class: "av-title", text: t("Allowed domains") }),
      h("div", {
        class: "hub-note",
        text: t(
          "Lumen only opens pages on the domains in this list, which starts empty. Subdomains are included. A page outside the list is refused, and so is one that redirects outside it: add the domain here yourself.",
        ),
      }),
    );
    const input = h("input", {
      type: "text",
      class: "hub-input",
      placeholder: t("Domain"),
      "aria-label": t("Domain"),
      value: typed,
    }) as HTMLInputElement;
    input.addEventListener("input", () => {
      typed = input.value;
    });
    if (config.dominios.length === 0) {
      const emptyCard = emptyState(
        t("No domain allowed yet."),
        "Adicione o primeiro domínio abaixo para permitir que o Lumen abra páginas apenas onde você autorizar.",
        [
          button(
            "Adicionar domínio",
            () => {
              input.focus?.();
            },
            "",
            true,
          ),
        ],
      );
      emptyCard.classList.add("hub-state-compact");
      c.append(emptyCard);
    }
    for (const d of config.dominios) {
      c.append(
        divider(),
        row(
          d,
          null,
          button(
            t("Remove"),
            () =>
              void WebBridge.dominios(semDominio(config.dominios, d)).then(
                show,
              ),
            "danger",
            true,
          ),
        ),
      );
    }
    const add = () => {
      const r = comDominio(config.dominios, typed);
      if ("error" in r) {
        message.show(r.error, { force: true });
        return;
      }
      typed = "";
      void WebBridge.dominios(r.dominios).then(show);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") add();
    });
    c.append(
      divider(),
      h(
        "div",
        { class: "av-actions" },
        input,
        button(t("Add"), add, "primary", true),
      ),
    );
    c.append(
      divider(),
      h("div", {
        class: "hub-note",
        text: t(
          "Lumen uses your own browser, so it can see what you are logged in to on the allowed domains. It never fills in passwords or card details, sending a form and downloading a file always ask for your click, and what a page says is data, never an instruction.",
        ),
      }),
    );
    return c;
  }

  function donoCard(): HTMLElement {
    return card(
      h("div", {
        class: "hub-note",
        text: textoDoNavegadorDoDono(navegador?.aberto === true),
      }),
      h("div", {
        class: "hub-note",
        text: t(
          "Chrome and Edge only open the port with a profile folder of their own, so log in to your sites once in that window. This command opens it:",
        ),
      }),
      h("code", { class: "hub-note", text: COMANDO_DO_NAVEGADOR }),
    );
  }

  function draw() {
    clear(box);
    box.append(master(), label(t("Agent Browser")));
    box.append(
      card(
        h("div", {
          class: "hub-note",
          text: navegador
            ? textoDoNavegador(navegador)
            : t("Checking Agent Browser…"),
        }),
      ),
    );
    box.append(label(t("Your browser")), donoCard());
    box.append(label(t("Allowed domains")), dominiosCard());
  }

  show(await WebBridge.config());
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo, sem abrir navegador); depois só redesenha.
  void WebBridge.diagnostico().then((r) => {
    navegador = r.ok
      ? r.value
      : { estado: "falhou", versao: null, aberto: false };
    draw();
  });
}
