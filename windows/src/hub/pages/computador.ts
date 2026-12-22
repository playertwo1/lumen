// Página "Controle do PC" do Hub (J15.0b, M5.1, M5.3, M5.7, CP-B): a chave geral "Pode controlar este PC" (desligada),
// "Quais aplicativos" (só a lista, ou todos), "Aprovação" (cada passo, o plano uma vez ou nunca), o atalho do agente
// (gravado apertando as teclas, com o modo segurar ou tocar), a situação do Agent Desktop, a lista de aplicativos autorizados (vazia) e o que o Lumen
// sempre recusa. Por padrão cada clique e digitação só acontece depois do clique do dono no cartão do chat; as
// escolhas mais livres pedem uma confirmação curta com o risco. Sem timer: lê quando abre e redesenha depois de cada clique. O nome do
// aplicativo entra na tela como texto (textContent), nunca como HTML.

import { liveBannerSlot } from "../../core/live-region";
import { h } from "../../views/dom";
import {
  ComputadorBridge,
  comApp,
  configCompleta,
  opcoesDeAprovacao,
  opcoesDeModo,
  riscoDaMudanca,
  semApp,
  textoDoAgente,
  type AgenteView,
  type Aprovacao,
  type ComputadorConfig,
  type ComputadorResult,
  type ModoAgente,
  type Mudanca,
} from "../../core/computador";
import type { HubContext } from "../shell";
import { observacaoCard } from "../observacao";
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
  toggle,
} from "../ui";
import { t } from "../../i18n/i18n";

export async function computadorPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "computador",
      t("PC control"),
      t(
        "Lumen reads, clicks and types in the apps you authorize, through accessibility. By default it acts only after you approve each request on the card. Everything starts off.",
      ),
      [],
      true,
    ),
  );
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const box = anchor("computador.control", h("div", { class: "av-list" }));
  // AP03: a observação lê só os apps da lista abaixo, então o cartão vem depois dela.
  const observacao = await observacaoCard(ctx);
  page.append(message.el, box, observacao);

  let config: Required<ComputadorConfig> = configCompleta(null);
  /** Uma escolha livre à espera da confirmação curta. */
  let confirmando: Mudanca | null = null;
  let agente: AgenteView | null = null;
  let typed = "";

  const masterSwitch = createMasterSwitchController({
    title: t("Can control this PC"),
    detail: t(
      "Master switch. While it is off, Lumen reads, clicks and types nothing, even in authorized apps.",
    ),
    confirmText: t(
      'Turn on "Can control this PC"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.',
    ),
    dedupeKey: "computador-master-confirm",
    onDraw: () => redraw.draw(),
    onConfirm: () => void ComputadorBridge.ligar(true).then(show),
    onTurnOff: () => void ComputadorBridge.ligar(false).then(show),
  });

  function show(result: ComputadorResult<ComputadorConfig>) {
    if (result.ok) {
      message.clear();
      config = configCompleta(result.value);
      masterSwitch.resetAsking();
    } else {
      message.show(result.error, { force: true });
    }
    redraw.draw();
  }

  const focusKeyDaMudanca = (m: Mudanca) =>
    m.tipo === "todos" ? "computador-todos-apps" : "computador-aprovacao";
  function aplicar(m: Mudanca) {
    confirmando = null;
    redraw.setPendingFocusKey(focusKeyDaMudanca(m));
    void (
      m.tipo === "todos"
        ? ComputadorBridge.todosApps(m.valor)
        : ComputadorBridge.aprovacao(m.valor)
    ).then(show);
  }

  /** Pede a mudança: as que afrouxam a segurança passam por uma confirmação de uma frase. */
  function pedir(m: Mudanca) {
    if (riscoDaMudanca(m)) {
      confirmando = m;
      redraw.setPendingFocusKey(`${focusKeyDaMudanca(m)}-cancel`);
      redraw.draw();
    } else aplicar(m);
  }

  function accessCard(signal: AbortSignal): HTMLElement {
    const risco = confirmando
      ? riscoDaMudanca(confirmando, config.aprovacao)
      : null;
    // Com o acesso total ligado, a linha diz que a lista não limita (como "Todos os sites" na Navegação web).
    const ligadoNotas: HTMLElement[] = config.todosApps
      ? [
          divider(),
          h("div", {
            class: "hub-note",
            text: t("All apps access is on"),
          }),
          h("div", {
            class: "hub-note",
            text: t(
              "With All apps on, the list below no longer limits Lumen. The blocks stay in place.",
            ),
          }),
        ]
      : [];
    return card(
      ...confirmSelectRow<"lista" | "todos">({
        title: t("Which apps"),
        detail: t(
          "Only the apps on the list below, or any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked either way.",
        ),
        options: [
          ["lista", t("Only the ones on the list")],
          ["todos", t("All apps")],
        ],
        value: config.todosApps ? "todos" : "lista",
        onChange: (v) => pedir({ tipo: "todos", valor: v === "todos" }),
        focusKey: "computador-todos-apps",
        confirming: confirmando?.tipo === "todos" && Boolean(risco),
        confirmText: confirmando?.tipo === "todos" ? risco : null,
        dedupeKey: "computador-risco-todos",
        onConfirm: () => {
          if (confirmando) aplicar(confirmando);
        },
        onCancel: () => {
          confirmando = null;
          redraw.setPendingFocusKey("computador-todos-apps");
          redraw.draw();
        },
      }),
      ...ligadoNotas,
      divider(),
      ...confirmSelectRow<Aprovacao>({
        title: t("Approval"),
        detail: t(
          'How much you approve before Lumen acts. "Never" runs straight away and the Esc key stops it between steps.',
        ),
        options: opcoesDeAprovacao(),
        value: config.aprovacao,
        onChange: (v) => pedir({ tipo: "aprovacao", valor: v }),
        focusKey: "computador-aprovacao",
        confirming: confirmando?.tipo === "aprovacao" && Boolean(risco),
        confirmText: confirmando?.tipo === "aprovacao" ? risco : null,
        dedupeKey: "computador-risco-aprovacao",
        onConfirm: () => {
          if (confirmando) aplicar(confirmando);
        },
        onCancel: () => {
          confirmando = null;
          redraw.setPendingFocusKey("computador-aprovacao");
          redraw.draw();
        },
      }),
      divider(),
      row(
        t("Ask Lumen with the agent shortcut"),
        t(
          "Hold the agent shortcut and speak; on release the request goes to Lumen as a task. Off by default.",
        ),
        toggle(
          config.shiftDireito,
          (on) => void ComputadorBridge.shiftDireito(on).then(show),
          { labelledByRow: true },
        ),
      ),
      divider(),
      row(
        t("Agent shortcut"),
        t(
          "Press the keys you want, together, and let go. A shortcut that clashes with dictation, the cancel key or another Lumen shortcut is refused and nothing is saved.",
        ),
        shortcutRecorder(
          config.atalhoAgente,
          "windows",
          (combo) => void ComputadorBridge.atalhoAgente(combo).then(show),
          t("Change shortcut"),
          { signal },
        ),
      ),
      divider(),
      row(
        t("Agent mode"),
        t(
          "Hold to talk sends the request when you let go. Tap to start and tap to stop: Esc cancels.",
        ),
        select<ModoAgente>(
          opcoesDeModo(),
          config.modoAgente,
          (v) => void ComputadorBridge.modoAgente(v).then(show),
          { labelledByRow: true },
        ),
      ),
    );
  }

  /** Ligado, mas sem nenhum app liberado: tudo é recusado. Diz isso e resolve com um clique. */
  function semAppCard(): HTMLElement[] {
    if (!config.ligado || config.todosApps || config.apps.length > 0) return [];
    if (confirmando?.tipo === "todos") return [];
    const liberar = button(
      "Liberar todos os aplicativos",
      () => pedir({ tipo: "todos", valor: true }),
      "primary",
    );
    return [
      card(
        row(
          "Nenhum aplicativo liberado",
          "O controle está ligado, mas o Lumen recusa todo pedido até você liberar os aplicativos.",
          liberar,
        ),
      ),
    ];
  }

  function appsCard(): HTMLElement {
    return allowListCard({
      title: t("Authorized apps"),
      intro: config.todosApps
        ? t(
            'While "All apps" is on, this list does not limit Lumen. It applies again when you go back to "Only the ones on the list".',
          )
        : t(
            'Lumen only works in the apps on this list, which starts empty, unless you chose "All apps" above. Use the name the app has in Windows, for example Notepad.',
          ),
      emptyText: t("No app authorized yet."),
      emptyDetail:
        "Informe o nome de um aplicativo do Windows abaixo para autorizar o Lumen a atuar apenas nele.",
      emptyActionLabel: "Autorizar aplicativo",
      items: config.apps,
      placeholder: t("App name"),
      value: typed,
      onInput: (value) => {
        typed = value;
      },
      onAdd: () => {
        const r = comApp(config.apps, typed);
        if ("error" in r) {
          message.show(r.error, { force: true });
          return;
        }
        typed = "";
        void ComputadorBridge.apps(r.apps).then(show);
      },
      onRemove: (nome) =>
        void ComputadorBridge.apps(semApp(config.apps, nome)).then(show),
      footer: t(
        "Lumen always refuses password fields, credential dialogs, Windows elevation prompts, administrator windows and anything from its secrets vault, even in authorized apps.",
      ),
    });
  }

  const redraw = createShortcutRedrawController({
    container: box,
    ctx,
    render(signal) {
      box.append(
        masterSwitch.render(config.ligado),
        ...semAppCard(),
        label(t("Access")),
        accessCard(signal),
        label(t("Agent Desktop")),
      );
      box.append(
        card(
          h("div", {
            class: "hub-note",
            text: agente ? textoDoAgente(agente) : t("Checking Agent Desktop…"),
          }),
        ),
      );
      box.append(label(t("Authorized apps")), appsCard());
    },
    afterDraw: () => masterSwitch.restoreFocus(box),
  });

  show(await ComputadorBridge.config());
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo); depois só redesenha.
  void ComputadorBridge.diagnostico().then((r) => {
    agente = r.ok ? r.value : { estado: "falhou", versao: null };
    redraw.drawWhenIdle();
  });
}
