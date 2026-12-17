// Página "Navegação web" do Hub (J16, M6.1 e M6.2): a chave geral "Pode navegar na web" (desligada), "Quais sites"
// (só a lista, ou todos os sites: pede confirmação), a situação do Agent Browser e a lista de domínios permitidos
// (vazia). O Lumen lê páginas e age nelas (M6.4 e M6.5), num navegador isolado e só quando o chat pede. Sem timer:
// lê quando abre e redesenha depois de cada clique. O domínio entra na tela como texto (textContent), nunca como HTML.

import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
} from "../../core/live-region";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { opcoesDeModo, type ModoAgente } from "../../core/computador";
import {
  WebBridge,
  comDominio,
  configDaWeb,
  semDominio,
  textoDoNavegador,
  textoDoNavegadorDoDono,
  COMANDO_DO_NAVEGADOR,
  nomeDoNavegador,
  textoDaDepuracao,
  type NavegadorEscolha,
  type NavegadorEscolhido,
  type NavegadorView,
  type WebConfig,
  type WebResult,
} from "../../core/navegacaoweb";
import type { HubContext } from "../shell";
import {
  isShortcutRecording,
  onShortcutRecordingEnd,
  shortcutRecorder,
  stopActiveShortcutRecorder,
} from "../shortcut-recorder";
import {
  allowListCard,
  anchor,
  button,
  card,
  confirmSwitchCard,
  divider,
  label,
  row,
  select,
} from "../ui";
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
  const box = anchor("navegacaoWeb.browser", h("div", { class: "av-list" }));
  page.append(message.el, box);

  let config: WebConfig = {
    ligado: false,
    dominios: [],
    todosSites: false,
    navegador: "janela_propria",
    atalhoWeb: [],
    modoWeb: "segurar",
  };
  /** "Todos os sites" escolhido e à espera da confirmação curta. */
  let confirmandoSites = false;
  let navegador: NavegadorView | null = null;
  /** Em qual navegador o Lumen age, e se a depuração do Edge ou do Chrome escolhido está ligada. */
  let escolha: NavegadorEscolha | null = null;
  let abrindoInspecao = false;
  let asking = false;
  let pendingMasterFocus: "cancel" | "switch" | null = null;
  let typed = "";

  function show(result: WebResult<WebConfig>) {
    if (result.ok) {
      message.clear();
      config = configDaWeb(result.value);
      asking = false;
    } else {
      message.show(result.error, { force: true });
    }
    draw();
  }

  function master(): HTMLElement {
    return confirmSwitchCard({
      title: t("Can browse the web"),
      detail: t(
        "Master switch. While it is off, Lumen opens no page, even on allowed domains.",
      ),
      confirmText: t(
        'Turn on "Can browse the web"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in your own browser, with the logins you have there. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.',
      ),
      on: config.ligado,
      asking,
      dedupeKey: "navegacaoweb-master-confirm",
      onAsk: () => {
        asking = true;
        pendingMasterFocus = "cancel";
        draw();
      },
      onConfirm: () => {
        pendingMasterFocus = "switch";
        void WebBridge.ligar(true).then(show);
      },
      onCancel: () => {
        asking = false;
        pendingMasterFocus = "switch";
        draw();
      },
      onTurnOff: () => void WebBridge.ligar(false).then(show),
    });
  }

  /** "Quais sites": só a lista (padrão) ou todos os sites públicos; escolher "Todos" pede confirmação antes. */
  function sitesCard(): HTMLElement {
    const c = card(
      row(
        t("Which sites"),
        t(
          "Only the sites on the list below, or any public site (http or https). Sending a form and downloading a file still ask for your click, passwords and card details stay refused, and local addresses stay blocked either way.",
        ),
        select<"lista" | "todos">(
          [
            ["lista", t("Only the ones on the list")],
            ["todos", t("All sites")],
          ],
          config.todosSites ? "todos" : "lista",
          (v) => {
            if (v === "todos") {
              confirmandoSites = true;
              draw();
            } else {
              void WebBridge.todosSites(false).then(show);
            }
          },
          { labelledByRow: true },
        ),
      ),
    );
    if (config.todosSites) {
      c.append(
        divider(),
        h("div", {
          class: "hub-note",
          text: t("All sites access is on"),
        }),
        h("div", {
          class: "hub-note",
          text: t(
            "With All sites on, the list below no longer limits Lumen. Local addresses stay refused.",
          ),
        }),
      );
    } else if (confirmandoSites) {
      c.append(
        divider(),
        alertBanner({
          class: "hub-note",
          text: t(
            'Let Lumen use all sites? With "All sites" Lumen can read pages, click and fill in fields on any public site (http or https), in your own browser, with the logins you have there. The list stops limiting it. Sending a form and downloading a file still ask for your click, and passwords and card details stay refused. You can go back to "Only the ones on the list" at any time.',
          ),
          dedupeKey: "navegacaoweb-sites-confirm",
        }),
        h(
          "div",
          { class: "av-actions" },
          button(
            t("Yes, allow"),
            () => {
              confirmandoSites = false;
              void WebBridge.todosSites(true).then(show);
            },
            "primary",
            true,
          ),
          button(
            t("Cancel"),
            () => {
              confirmandoSites = false;
              draw();
            },
            "",
            true,
          ),
        ),
      );
    } else {
      resetBannerDedupe("navegacaoweb-sites-confirm", "assertive");
    }
    return c;
  }

  function dominiosCard(): HTMLElement {
    return allowListCard({
      title: t("Allowed domains"),
      intro: t(
        "Lumen only opens pages on the domains in this list, which starts empty. Subdomains are included. A page outside the list is refused, and so is one that redirects outside it: add the domain here yourself.",
      ),
      emptyText: t("No domain allowed yet."),
      emptyDetail:
        "Adicione o primeiro domínio abaixo para permitir que o Lumen abra páginas apenas onde você autorizar.",
      emptyActionLabel: "Adicionar domínio",
      items: config.dominios,
      placeholder: t("Domain"),
      value: typed,
      onInput: (value) => {
        typed = value;
      },
      onAdd: () => {
        const r = comDominio(config.dominios, typed);
        if ("error" in r) {
          message.show(r.error, { force: true });
          return;
        }
        typed = "";
        void WebBridge.dominios(r.dominios).then(show);
      },
      onRemove: (d) =>
        void WebBridge.dominios(semDominio(config.dominios, d)).then(show),
      footer: t(
        "Lumen uses your own browser, so it can see what you are logged in to on the allowed domains. It never fills in passwords or card details, sending a form and downloading a file always ask for your click, and what a page says is data, never an instruction.",
      ),
    });
  }

  /** "Atalho da navegação web": gravado apertando as teclas, com o modo e "Desligar", como o do Controle do PC. */
  function atalhoCard(): HTMLElement {
    const c = card(
      row(
        t("Web browsing shortcut"),
        t(
          "Press the keys you want, together, and let go. A shortcut that clashes with dictation, the cancel key or another Lumen shortcut is refused and nothing is saved.",
        ),
        shortcutRecorder(
          config.atalhoWeb,
          "windows",
          (combo) => void WebBridge.atalhoDefinir(combo).then(show),
          t("Change shortcut"),
          { signal: recorderCleanup.signal },
        ),
      ),
    );
    if (config.atalhoWeb.length > 0) {
      c.append(
        divider(),
        h(
          "div",
          { class: "av-actions" },
          button(
            t("Turn off shortcut"),
            () => void WebBridge.atalhoDefinir([]).then(show),
            "",
            true,
          ),
        ),
      );
    }
    c.append(
      divider(),
      row(
        t("Shortcut mode"),
        t(
          "Hold to talk sends the request when you let go. Tap to start and tap to stop: Esc cancels.",
        ),
        select<ModoAgente>(
          opcoesDeModo(),
          config.modoWeb,
          (v) => void WebBridge.modoAtalhoDefinir(v).then(show),
          { labelledByRow: true },
        ),
      ),
    );
    if (!config.ligado)
      c.append(
        h("div", {
          class: "hub-note",
          text: t("While Web browsing is off, this shortcut does nothing."),
        }),
      );
    return c;
  }

  let abrindo = false;

  async function abrirNavegador() {
    abrindo = true;
    draw();
    const r = await WebBridge.abrirNavegador();
    if (!r.ok) {
      abrindo = false;
      message.show(r.error, { force: true });
      draw();
      return;
    }
    message.clear();
    if (r.value)
      navegador = navegador
        ? { ...navegador, aberto: true }
        : { estado: "falhou", versao: null, aberto: true };
    abrindo = false;
    draw();
  }

  function donoCard(): HTMLElement {
    const aberto = navegador?.aberto === true;
    return card(
      h("div", {
        class: "hub-note",
        text: textoDoNavegadorDoDono(aberto),
      }),
      ...(aberto
        ? []
        : [
            h(
              "div",
              { class: "av-actions" },
              h("button", {
                type: "button",
                class: "hub-btn primary",
                disabled: abrindo,
                text: abrindo
                  ? t("Opening the browser…")
                  : t("Open the browser for Lumen"),
                onclick: () => void abrirNavegador(),
              }),
            ),
            h("div", {
              class: "hub-note",
              text: t(
                "It opens Chrome (or Edge, if Chrome is missing) in a window of its own for Lumen. Log in to your sites once in that window; it remembers them next time.",
              ),
            }),
          ]),
      h(
        "details",
        { class: "hub-note" },
        h("summary", { text: t("Prefer to open it yourself?") }),
        h("code", { text: COMANDO_DO_NAVEGADOR }),
      ),
    );
  }

  /** "Em qual navegador o Lumen age": o seletor, a situação da depuração e a página de inspeção (Edge ou Chrome). */
  function navegadorCard(): HTMLElement {
    const c = card(
      row(
        t("Which browser Lumen acts in"),
        t(
          "Edge and Chrome act in the browser you already have open, with your tabs and logins. Lumen's own window is the fallback.",
        ),
        select<NavegadorEscolhido>(
          [
            ["edge", "Edge"],
            ["chrome", "Chrome"],
            ["janela_propria", t("Lumen's own window")],
          ],
          config.navegador,
          (v) => void navegadorDefinir(v),
          { labelledByRow: true },
        ),
      ),
    );
    const n = config.navegador;
    if (n !== "janela_propria" && escolha) {
      const instalado = escolha.instalados.includes(n);
      c.append(
        divider(),
        h("div", {
          class: "hub-note",
          text: textoDaDepuracao(escolha.depuracao),
        }),
        ...(instalado
          ? []
          : [
              h("div", {
                class: "hub-note",
                text: t("{browser} was not found on this PC.", {
                  browser: nomeDoNavegador(n),
                }),
              }),
            ]),
        h(
          "div",
          { class: "av-actions" },
          h("button", {
            type: "button",
            class: "hub-btn primary",
            disabled: abrindoInspecao,
            text: t("Open the browser's debugging page"),
            onclick: () => void abrirInspecao(n),
          }),
          h("button", {
            type: "button",
            class: "hub-btn",
            text: t("Check again"),
            onclick: () => void verificarNavegador(),
          }),
        ),
        h("div", {
          class: "hub-note",
          text: t(
            "On that page, turn on the remote debugging option once and come back here. Lumen never asks for a port or a file path.",
          ),
        }),
      );
    }
    return c;
  }

  function aplicarEscolha(r: WebResult<NavegadorEscolha>) {
    if (r.ok) {
      message.clear();
      escolha = r.value;
      config = { ...config, navegador: r.value.escolhido };
    } else {
      message.show(r.error, { force: true });
    }
    draw();
  }

  async function navegadorDefinir(v: NavegadorEscolhido) {
    aplicarEscolha(await WebBridge.navegadorDefinir(v));
  }

  async function verificarNavegador() {
    aplicarEscolha(await WebBridge.navegador());
  }

  /** Só pelo clique do dono: abre a página de inspeção no navegador escolhido (nunca com a porta de depuração). */
  async function abrirInspecao(n: NavegadorEscolhido) {
    if (n === "janela_propria") return;
    abrindoInspecao = true;
    draw();
    const r = await WebBridge.abrirInspecao(n);
    abrindoInspecao = false;
    if (r.ok) message.clear();
    else message.show(r.error, { force: true });
    draw();
  }

  let left = false;
  let pendingRedraw = false;
  let recorderCleanup = new AbortController();

  function draw() {
    recorderCleanup.abort();
    if (left) return;
    recorderCleanup = new AbortController();
    pendingRedraw = false;
    preserveFocusAroundRedraw(box, () => {
      clear(box);
      box.append(
        master(),
        label(t("Access")),
        sitesCard(),
        label(t("Agent Browser")),
      );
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
      box.append(label(t("Your browser")), navegadorCard());
      if (config.navegador === "janela_propria") box.append(donoCard());
      box.append(label(t("Shortcut")), atalhoCard());
      box.append(label(t("Allowed domains")), dominiosCard());
    });
    if (pendingMasterFocus === "cancel") {
      pendingMasterFocus = null;
      (
        box.querySelector('[data-confirm-cancel="true"]') as HTMLElement | null
      )?.focus?.();
    } else if (pendingMasterFocus === "switch") {
      pendingMasterFocus = null;
      (
        box.querySelector('[data-master-switch="true"]') as HTMLElement | null
      )?.focus?.();
    }
  }

  function drawWhenIdle() {
    if (left) return;
    if (isShortcutRecording()) {
      pendingRedraw = true;
      return;
    }
    draw();
  }

  const offRecordingEnd = onShortcutRecordingEnd(() => {
    if (left || !pendingRedraw || isShortcutRecording()) return;
    pendingRedraw = false;
    draw();
  });
  const prevOnLeave = ctx.onLeave;
  ctx.onLeave = () => {
    left = true;
    pendingRedraw = false;
    offRecordingEnd();
    recorderCleanup.abort();
    stopActiveShortcutRecorder();
    prevOnLeave?.();
  };

  show(await WebBridge.config());
  // Em qual navegador: a situação do escolhido, lida ao abrir (depois, só ao clicar em "Verificar de novo").
  void WebBridge.navegador().then((r) => {
    if (r.ok) escolha = r.value;
    drawWhenIdle();
  });
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo, sem abrir navegador); depois só redesenha.
  void WebBridge.diagnostico().then((r) => {
    navegador = r.ok
      ? r.value
      : { estado: "falhou", versao: null, aberto: false };
    drawWhenIdle();
  });
}
