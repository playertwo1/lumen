// Página "Navegação web" do Hub (J16, M6.1 e M6.2): a chave geral "Pode navegar na web" (desligada), "Quais sites"
// (só a lista, ou todos os sites: pede confirmação), a situação do Agent Browser e a lista de domínios permitidos
// (vazia). O Lumen lê páginas e age nelas (M6.4 e M6.5), num navegador isolado e só quando o chat pede. Sem timer:
// lê quando abre e redesenha depois de cada clique. O domínio entra na tela como texto (textContent), nunca como HTML.

import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { h } from "../../views/dom";
import { opcoesDeModo, type ModoAgente } from "../../core/computador";
import {
  WebBridge,
  comDominio,
  configDaWeb,
  formatRadarLines,
  parseRadarLines,
  radarConfigDe,
  semDominio,
  textoDoNavegador,
  textoDoNavegadorDoDono,
  COMANDO_DO_NAVEGADOR,
  nomeDoNavegador,
  textoDaDepuracao,
  textoDoFirefox,
  type EstadoFirefox,
  type NavegadorEscolha,
  type NavegadorEscolhido,
  type NavegadorView,
  type WebConfig,
  type WebRadarConfig,
  type WebResult,
} from "../../core/navegacaoweb";
import type { HubContext } from "../shell";
import {
  createShortcutRedrawController,
  shortcutRecorder,
} from "../shortcut-recorder";
import {
  allowListCard,
  anchor,
  button,
  card,
  confirmSelectRow,
  createMasterSwitchController,
  divider,
  label,
  row,
  select,
  textArea,
} from "../ui";
import { t } from "../../i18n/runtime";

export async function navegacaoWebPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "navegacaoWeb",
      t("Web browsing"),
      t(
        "Lumen reads pages on the sites you allow, in your own browser (Chrome, Edge, or Firefox), only when you ask in the chat. Everything starts off.",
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
  /** A situação do Firefox pela extensão do Lumen (NW-A.8); `null` até a primeira leitura. */
  let estadoFirefox: EstadoFirefox | null = null;
  type AcaoFirefox = "verificar" | "conectar" | "instalar" | "permitir";
  type TomStatusFirefox = "unknown" | "fail" | "pending" | "success";
  interface BotaoFirefox {
    id: AcaoFirefox;
    label: string;
    primary?: boolean;
  }
  interface DescritorFirefox {
    pill: string;
    tone: TomStatusFirefox;
    status: string;
    actions: BotaoFirefox[];
    showPermissionHint: boolean;
  }
  let acaoFirefox: AcaoFirefox | null = null;
  let verificandoNavegador = false;
  let recheckTimer: ReturnType<typeof setTimeout> | null = null;
  let left = false;
  let typed = "";
  let radarConfig: WebRadarConfig = { bloqueios: [], ignorar: [] };
  let radarBloqueiosTexto = "";
  let radarIgnorarTexto = "";
  let radarTouched = false;
  let radarSeq = 0;
  let salvandoRadar = false;
  let radarError = "";
  let radarStatus = "";

  const masterSwitch = createMasterSwitchController({
    title: t("Can browse the web"),
    detail: t(
      "Master switch. While it is off, Lumen opens no page, even on allowed domains.",
    ),
    confirmText: t(
      'Turn on "Can browse the web"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in your own browser, with the logins you have there. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.',
    ),
    dedupeKey: "navegacaoweb-master-confirm",
    onDraw: () => redraw.draw(),
    onConfirm: () => void WebBridge.ligar(true).then(show),
    onTurnOff: () => void WebBridge.ligar(false).then(show),
  });

  function show(result: WebResult<WebConfig>) {
    if (result.ok) {
      message.clear();
      config = configDaWeb(result.value);
      masterSwitch.resetAsking();
    } else {
      message.show(result.error, { force: true });
    }
    redraw.draw();
  }

  /** "Quais sites": só a lista (padrão) ou todos os sites públicos; escolher "Todos" pede confirmação antes. */
  function sitesCard(): HTMLElement {
    const ligadoNotas: HTMLElement[] = config.todosSites
      ? [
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
        ]
      : [];
    return card(
      ...confirmSelectRow<"lista" | "todos">({
        title: t("Which sites"),
        detail: t(
          "Only the sites on the list below, or any public site (http or https). Sending a form and downloading a file still ask for your click, passwords and card details stay refused, and local addresses stay blocked either way.",
        ),
        options: [
          ["lista", t("Only the ones on the list")],
          ["todos", t("All sites")],
        ],
        value: config.todosSites ? "todos" : "lista",
        onChange: (v) => {
          if (v === "todos") {
            confirmandoSites = true;
            redraw.setPendingFocusKey("navegacaoweb-sites-cancel");
            redraw.draw();
          } else {
            confirmandoSites = false;
            redraw.setPendingFocusKey("navegacaoweb-sites");
            void WebBridge.todosSites(false).then(show);
          }
        },
        focusKey: "navegacaoweb-sites",
        confirming: !config.todosSites && confirmandoSites,
        confirmText: t(
          'Let Lumen use all sites? With "All sites" Lumen can read pages, click and fill in fields on any public site (http or https), in your own browser, with the logins you have there. The list stops limiting it. Sending a form and downloading a file still ask for your click, and passwords and card details stay refused. You can go back to "Only the ones on the list" at any time.',
        ),
        dedupeKey: "navegacaoweb-sites-confirm",
        onConfirm: () => {
          confirmandoSites = false;
          redraw.setPendingFocusKey("navegacaoweb-sites");
          void WebBridge.todosSites(true).then(show);
        },
        onCancel: () => {
          confirmandoSites = false;
          redraw.setPendingFocusKey("navegacaoweb-sites");
          redraw.draw();
        },
      }),
      ...ligadoNotas,
    );
  }
  function dominiosCard(): HTMLElement {
    return allowListCard({
      title: t("Allowed domains"),
      intro: config.todosSites
        ? t(
            'While "All sites" is on, this list does not limit Lumen. It applies again when you go back to "Only the ones on the list".',
          )
        : t(
            "Lumen only opens pages on the domains in this list, which starts empty. Subdomains are included. A page outside the list is refused, and so is one that redirects outside it: add the domain here yourself.",
          ),
      emptyText: t("No domain allowed yet."),
      emptyDetail: t(
        "Add your first domain below so Lumen only opens pages where you allow it.",
      ),
      emptyActionLabel: t("Add domain"),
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

  async function salvarRadarConfig() {
    if (salvandoRadar || left) return;
    salvandoRadar = true;
    radarSeq += 1;
    radarError = "";
    radarStatus = "";
    resetBannerDedupe("navegacaoweb-radar-error", "assertive");
    resetBannerDedupe("navegacaoweb-radar-status", "polite");
    redraw.draw();
    const bloqueios = parseRadarLines(radarBloqueiosTexto);
    const ignorar = parseRadarLines(radarIgnorarTexto);
    const r = await WebBridge.radarConfigSalvar(bloqueios, ignorar);
    if (left) return;
    salvandoRadar = false;
    if (r.ok) {
      radarConfig = radarConfigDe(r.value);
      radarBloqueiosTexto = formatRadarLines(radarConfig.bloqueios);
      radarIgnorarTexto = formatRadarLines(radarConfig.ignorar);
      radarTouched = false;
      radarStatus = "Configuração do radar salva.";
    } else {
      radarError = r.error;
    }
    redraw.draw();
  }

  function radarCard(): HTMLElement {
    const bloqueiosField = textArea("Sites que o Lumen nunca abre", {
      rows: 3,
      placeholder: "exemplo.test",
      value: radarBloqueiosTexto,
      onInput: (val) => {
        radarBloqueiosTexto = val;
        radarTouched = true;
        radarError = "";
        radarStatus = "";
        resetBannerDedupe("navegacaoweb-radar-error", "assertive");
        resetBannerDedupe("navegacaoweb-radar-status", "polite");
      },
    });
    bloqueiosField.textarea.setAttribute(
      "data-focus-key",
      "navegacaoweb-radar-bloqueios",
    );

    const ignorarField = textArea("Trechos ignorados na comparação", {
      rows: 3,
      placeholder: "Atualizado em",
      value: radarIgnorarTexto,
      onInput: (val) => {
        radarIgnorarTexto = val;
        radarTouched = true;
        radarError = "";
        radarStatus = "";
        resetBannerDedupe("navegacaoweb-radar-error", "assertive");
        resetBannerDedupe("navegacaoweb-radar-status", "polite");
      },
    });
    ignorarField.textarea.setAttribute(
      "data-focus-key",
      "navegacaoweb-radar-ignorar",
    );

    const saveBtn = button(
      "Salvar",
      () => void salvarRadarConfig(),
      "primary",
      true,
    );
    saveBtn.setAttribute("data-focus-key", "navegacaoweb-radar-save");
    saveBtn.disabled = salvandoRadar;
    if (salvandoRadar) {
      saveBtn.setAttribute("aria-busy", "true");
      saveBtn.setAttribute("aria-disabled", "true");
    }

    const children: (HTMLElement | null | false)[] = [
      h("div", {
        class: "hub-note",
        text: "Um por linha. Vale só para o radar e não muda os sites usados no chat.",
      }),
      bloqueiosField.el,
      ignorarField.el,
      radarError
        ? alertBanner({
            class: "hub-note ac-error",
            dedupeKey: "navegacaoweb-radar-error",
            text: radarError,
          })
        : null,
      !radarError && radarStatus
        ? statusBanner({
            class: "hub-note",
            dedupeKey: "navegacaoweb-radar-status",
            text: radarStatus,
          })
        : null,
      h("div", { class: "av-actions" }, saveBtn),
    ];

    return card(...children);
  }

  /** "Atalho da navegação web": gravado apertando as teclas, com o modo e "Desligar", como o do Controle do PC. */
  function atalhoCard(signal: AbortSignal): HTMLElement {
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
          { signal },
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
    if (abrindo) return;
    abrindo = true;
    redraw.draw();
    const r = await WebBridge.abrirNavegador();
    if (!r.ok) {
      abrindo = false;
      message.show(r.error, { force: true });
      redraw.draw();
      return;
    }
    message.clear();
    if (r.value)
      navegador = navegador
        ? { ...navegador, aberto: true }
        : { estado: "falhou", versao: null, aberto: true };
    abrindo = false;
    redraw.draw();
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
                "data-focus-key": "nw-open-browser",
                ...(abrindo
                  ? { "aria-disabled": "true", "aria-busy": "true" }
                  : {}),
                text: abrindo
                  ? t("Opening the browser…")
                  : t("Open the browser for Lumen"),
                onclick: () => {
                  if (abrindo) return;
                  void abrirNavegador();
                },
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
          "Edge, Chrome, and Firefox act in the browser you already have open, with your tabs and logins. Lumen's own window is the fallback.",
        ),
        select<NavegadorEscolhido>(
          [
            ["edge", "Edge"],
            ["chrome", "Chrome"],
            ["firefox", "Firefox"],
            ["janela_propria", t("Lumen's own window")],
          ],
          config.navegador,
          (v) => void navegadorDefinir(v),
          { labelledByRow: true },
        ),
      ),
    );
    const n = config.navegador;
    if (n === "firefox") {
      c.append(divider(), ...firefoxPartes());
      return c;
    }
    if (n !== "janela_propria" && escolha) {
      const instalado = escolha.instalados.includes(n);
      c.append(
        divider(),
        statusBanner({
          class: "hub-note",
          dedupeKey: "navegacaoweb-debug-status",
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
            "data-focus-key": "nw-open-debug",
            ...(abrindoInspecao
              ? { "aria-disabled": "true", "aria-busy": "true" }
              : {}),
            text: t("Open the browser's debugging page"),
            onclick: () => {
              if (abrindoInspecao) return;
              void abrirInspecao(n);
            },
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

  /** Mapeia o estado atual do Firefox (ou `null` enquanto carrega) para o selo, ações e dica correspondentes. */
  function descritorDoFirefox(estado: EstadoFirefox | null): DescritorFirefox {
    if (estado === null) {
      return {
        pill: t("Checking…"),
        tone: "unknown",
        status: t("Checking Firefox…"),
        actions: [{ id: "verificar", label: t("Check again") }],
        showPermissionHint: false,
      };
    }
    const status = textoDoFirefox(estado);
    switch (estado) {
      case "desligado":
        return {
          pill: t("Not connected"),
          tone: "unknown",
          status,
          actions: [
            { id: "conectar", label: t("Connect to Firefox"), primary: true },
            { id: "verificar", label: t("Check again") },
          ],
          showPermissionHint: false,
        };
      case "firefox_fechado":
        return {
          pill: t("Firefox closed"),
          tone: "fail",
          status,
          actions: [
            { id: "verificar", label: t("Check again"), primary: true },
          ],
          showPermissionHint: false,
        };
      case "sem_extensao":
        return {
          pill: t("Extension missing"),
          tone: "pending",
          status,
          actions: [
            {
              id: "instalar",
              label: t("Install the extension in Firefox"),
              primary: true,
            },
            { id: "verificar", label: t("Check again") },
          ],
          showPermissionHint: false,
        };
      case "sem_permissao":
        return {
          pill: t("Permission needed"),
          tone: "pending",
          status,
          actions: [
            { id: "permitir", label: t("Allow the sites"), primary: true },
            { id: "verificar", label: t("Check again") },
          ],
          showPermissionHint: true,
        };
      case "conectado":
        return {
          pill: t("Connected"),
          tone: "success",
          status,
          actions: [
            { id: "permitir", label: t("Allow the sites") },
            { id: "verificar", label: t("Check again") },
          ],
          showPermissionHint: false,
        };
    }
  }

  function executarAcaoFirefox(id: AcaoFirefox) {
    switch (id) {
      case "conectar":
        void conectarFirefox();
        break;
      case "instalar":
        void instalarFirefox();
        break;
      case "permitir":
        void permitirFirefox();
        break;
      case "verificar":
        void verificarFirefox();
        break;
    }
  }

  /** O Firefox pela extensão do Lumen (NW-A.8): estado declarativo, ações filtradas e região viva. Sem JSON, caminho ou token. */
  function firefoxPartes(): HTMLElement[] {
    const view = descritorDoFirefox(estadoFirefox);
    const ocupado = acaoFirefox !== null;
    const partes: HTMLElement[] = [];
    if (escolha && !escolha.instalados.includes("firefox")) {
      partes.push(
        h("div", {
          class: "hub-note",
          text: t("{browser} was not found on this PC.", {
            browser: nomeDoNavegador("firefox"),
          }),
        }),
      );
    }
    partes.push(
      h("div", {
        class: "hub-note",
        text: t(
          "Lumen acts in the Firefox you already have open, with your tabs and logins, through the Lumen extension. Install the extension in Firefox and keep it on.",
        ),
      }),
      statusBanner(
        {
          class: "hub-note ff-status",
          dedupeKey: "navegacaoweb-firefox-status",
        },
        h("span", {
          class: `ff-status-pill ff-status-pill--${view.tone}`,
          text: view.pill,
        }),
        " ",
        h("span", {
          class: "ff-status-text",
          text: view.status,
        }),
      ),
      h(
        "div",
        { class: "av-actions" },
        ...view.actions.map((acao) =>
          h("button", {
            type: "button",
            class: acao.primary ? "hub-btn primary" : "hub-btn",
            "data-focus-key": `nw-firefox-${acao.id}`,
            ...(ocupado ? { "aria-disabled": "true" } : {}),
            ...(acaoFirefox === acao.id ? { "aria-busy": "true" } : {}),
            text: acao.label,
            onclick: () => {
              if (ocupado) return;
              executarAcaoFirefox(acao.id);
            },
          }),
        ),
      ),
    );
    if (view.showPermissionHint) {
      partes.push(
        h("div", {
          class: "hub-note",
          text: t(
            "Firefox opens the extension's page: click Allow there, then come back and check again.",
          ),
        }),
      );
    }
    return partes;
  }

  function cancelarRecheck() {
    if (recheckTimer !== null) {
      clearTimeout(recheckTimer);
      recheckTimer = null;
    }
  }

  async function lerEstadoFirefox() {
    const r = await WebBridge.firefoxEstado();
    if (left) return;
    if (r.ok) {
      message.clear();
      estadoFirefox = r.value;
    } else {
      message.show(r.error, { force: true });
    }
  }

  /** Lê a situação do Firefox (só ao abrir, ao escolher o Firefox e depois de cada clique). */
  async function verificarFirefox() {
    if (left || acaoFirefox !== null) return;
    cancelarRecheck();
    acaoFirefox = "verificar";
    redraw.drawWhenIdle();
    try {
      await lerEstadoFirefox();
    } finally {
      acaoFirefox = null;
      if (!left) redraw.drawWhenIdle();
    }
  }

  /** Um recheck curto depois de um clique (uma vez só: o Firefox pode estar ligando a extensão agora). */
  function recheckDepois() {
    if (left) return;
    cancelarRecheck();
    recheckTimer = setTimeout(() => void verificarFirefox(), 1500);
  }

  /** "Conectar ao Firefox" (só pelo clique do dono): registra o host, liga o canal e lê a situação. */
  async function conectarFirefox() {
    if (left || acaoFirefox !== null) return;
    cancelarRecheck();
    acaoFirefox = "conectar";
    redraw.draw();
    try {
      const r = await WebBridge.firefoxConectar();
      if (left) return;
      if (!r.ok) {
        message.show(r.error, { force: true });
        return;
      }
      message.clear();
      await lerEstadoFirefox();
      if (!left) recheckDepois();
    } finally {
      acaoFirefox = null;
      if (!left) redraw.draw();
    }
  }

  /** "Instalar a extensão no Firefox" (só pelo clique do dono, NW-A.9): o Firefox abre a página do .xpi e a instalação é o aviso dele. */
  async function instalarFirefox() {
    if (left || acaoFirefox !== null) return;
    cancelarRecheck();
    acaoFirefox = "instalar";
    redraw.draw();
    try {
      const r = await WebBridge.firefoxInstalar();
      if (left) return;
      if (!r.ok) {
        message.show(r.error, { force: true });
        return;
      }
      message.clear();
      recheckDepois();
    } finally {
      acaoFirefox = null;
      if (!left) redraw.draw();
    }
  }

  /** "Permitir os sites" (só pelo clique do dono): a extensão abre a página dela, onde o pedido de permissão é feito. */
  async function permitirFirefox() {
    if (left || acaoFirefox !== null) return;
    cancelarRecheck();
    acaoFirefox = "permitir";
    redraw.draw();
    try {
      const r = await WebBridge.firefoxPermitir();
      if (left) return;
      if (!r.ok) {
        message.show(r.error, { force: true });
        return;
      }
      message.clear();
      recheckDepois();
    } finally {
      acaoFirefox = null;
      if (!left) redraw.draw();
    }
  }

  function aplicarEscolha(r: WebResult<NavegadorEscolha>, idle = false) {
    if (left) return;
    if (r.ok) {
      message.clear();
      escolha = r.value;
      config = { ...config, navegador: r.value.escolhido };
    } else {
      message.show(r.error, { force: true });
    }
    if (idle) redraw.drawWhenIdle();
    else redraw.draw();
  }

  async function navegadorDefinir(v: NavegadorEscolhido) {
    if (v !== "firefox") cancelarRecheck();
    aplicarEscolha(await WebBridge.navegadorDefinir(v));
    if (!left && v === "firefox") void verificarFirefox();
  }

  async function verificarNavegador(idle = false) {
    if (left || verificandoNavegador) return;
    verificandoNavegador = true;
    try {
      aplicarEscolha(await WebBridge.navegador(), idle);
    } finally {
      verificandoNavegador = false;
    }
  }

  /** Só pelo clique do dono: abre a página de inspeção no navegador escolhido (nunca com a porta de depuração). */
  async function abrirInspecao(n: NavegadorEscolhido) {
    if (abrindoInspecao || n === "janela_propria") return;
    abrindoInspecao = true;
    redraw.draw();
    const r = await WebBridge.abrirInspecao(n);
    abrindoInspecao = false;
    if (r.ok) message.clear();
    else message.show(r.error, { force: true });
    redraw.draw();
  }

  const redraw = createShortcutRedrawController({
    container: box,
    ctx,
    render(signal) {
      box.append(
        masterSwitch.render(config.ligado),
        label(t("Access")),
        sitesCard(),
        label(t("Agent Browser")),
      );
      box.append(
        card(
          statusBanner({
            class: "hub-note",
            dedupeKey: "navegacaoweb-agent-browser-status",
            text: navegador
              ? textoDoNavegador(navegador)
              : t("Checking Agent Browser…"),
          }),
        ),
      );
      box.append(label(t("Your browser")), navegadorCard());
      if (config.navegador === "janela_propria") box.append(donoCard());
      box.append(label(t("Shortcut")), atalhoCard(signal));
      box.append(label(t("Allowed domains")), dominiosCard());
      box.append(label("Radar"), radarCard());
    },
    afterDraw: () => masterSwitch.restoreFocus(box),
  });

  const onFocus = () => {
    if (left) return;
    if (config.navegador === "firefox") {
      void verificarFirefox();
    } else if (config.navegador === "chrome" || config.navegador === "edge") {
      void verificarNavegador(true);
    }
  };
  window.addEventListener?.("focus", onFocus);

  const prevOnLeave = ctx.onLeave;
  ctx.onLeave = () => {
    left = true;
    window.removeEventListener?.("focus", onFocus);
    cancelarRecheck();
    resetBannerDedupe("navegacaoweb-firefox-status", "polite");
    resetBannerDedupe("navegacaoweb-debug-status", "polite");
    resetBannerDedupe("navegacaoweb-agent-browser-status", "polite");
    resetBannerDedupe("navegacaoweb-radar-error", "assertive");
    resetBannerDedupe("navegacaoweb-radar-status", "polite");
    prevOnLeave?.();
  };

  show(await WebBridge.config());
  const radarLoadSeq = radarSeq;
  void WebBridge.radarConfig().then((r) => {
    if (left || radarLoadSeq !== radarSeq || salvandoRadar) return;
    if (r.ok && r.value !== undefined) {
      radarConfig = radarConfigDe(r.value);
      if (!radarTouched) {
        radarBloqueiosTexto = formatRadarLines(radarConfig.bloqueios);
        radarIgnorarTexto = formatRadarLines(radarConfig.ignorar);
      }
      radarError = "";
    } else if (!r.ok) {
      radarError = r.error;
    }
    redraw.drawWhenIdle();
  });
  // Em qual navegador: a situação do escolhido, lida ao abrir (depois, só ao clicar em "Verificar de novo").
  void WebBridge.navegador().then((r) => {
    if (r.ok) escolha = r.value;
    redraw.drawWhenIdle();
  });
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo, sem abrir navegador); depois só redesenha.
  void WebBridge.diagnostico().then((r) => {
    navegador = r.ok
      ? r.value
      : { estado: "falhou", versao: null, aberto: false };
    redraw.drawWhenIdle();
  });
  // Com o Firefox escolhido, a situação dele é lida ao abrir a página (depois, só nos cliques).
  if (config.navegador === "firefox") void verificarFirefox();
}
