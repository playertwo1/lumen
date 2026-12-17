// Página "Controle do PC" do Hub (J15.0b, M5.1, M5.3, M5.7, CP-B): a chave geral "Pode controlar este PC" (desligada),
// "Quais aplicativos" (só a lista, ou todos), "Aprovação" (cada passo, o plano uma vez ou nunca), o atalho do agente
// (gravado apertando as teclas, com o modo segurar ou tocar), a situação do Agent Desktop, a lista de aplicativos autorizados (vazia) e o que o Lumen
// sempre recusa. Por padrão cada clique e digitação só acontece depois do clique do dono no cartão do chat; as
// escolhas mais livres pedem uma confirmação curta com o risco. Sem timer: lê quando abre e redesenha depois de cada clique. O nome do
// aplicativo entra na tela como texto (textContent), nunca como HTML.

import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
} from "../../core/live-region";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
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
  let asking = false;
  let pendingMasterFocus: "cancel" | "switch" | null = null;
  let typed = "";

  function show(result: ComputadorResult<ComputadorConfig>) {
    if (result.ok) {
      message.clear();
      config = configCompleta(result.value);
      asking = false;
    } else {
      message.show(result.error, { force: true });
    }
    draw();
  }

  function master(): HTMLElement {
    return confirmSwitchCard({
      title: t("Can control this PC"),
      detail: t(
        "Master switch. While it is off, Lumen reads, clicks and types nothing, even in authorized apps.",
      ),
      confirmText: t(
        'Turn on "Can control this PC"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.',
      ),
      on: config.ligado,
      asking,
      dedupeKey: "computador-master-confirm",
      onAsk: () => {
        asking = true;
        pendingMasterFocus = "cancel";
        draw();
      },
      onConfirm: () => {
        pendingMasterFocus = "switch";
        void ComputadorBridge.ligar(true).then(show);
      },
      onCancel: () => {
        asking = false;
        pendingMasterFocus = "switch";
        draw();
      },
      onTurnOff: () => void ComputadorBridge.ligar(false).then(show),
    });
  }

  function aplicar(m: Mudanca) {
    confirmando = null;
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
      draw();
    } else aplicar(m);
  }

  function accessCard(): HTMLElement {
    const risco = confirmando ? riscoDaMudanca(confirmando) : null;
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
    const c = card(
      row(
        t("Which apps"),
        t(
          "Only the apps on the list below, or any app on this PC. Passwords, credential dialogs, Windows elevation prompts, administrator windows and the secrets vault stay blocked either way.",
        ),
        select<"lista" | "todos">(
          [
            ["lista", t("Only the ones on the list")],
            ["todos", t("All apps")],
          ],
          config.todosApps ? "todos" : "lista",
          (v) => pedir({ tipo: "todos", valor: v === "todos" }),
          { labelledByRow: true },
        ),
      ),
      ...ligadoNotas,
      divider(),
      row(
        t("Approval"),
        t(
          'How much you approve before Lumen acts. "Never" runs straight away and the Esc key stops it between steps.',
        ),
        select<Aprovacao>(
          opcoesDeAprovacao(),
          config.aprovacao,
          (v) => pedir({ tipo: "aprovacao", valor: v }),
          { labelledByRow: true },
        ),
      ),
      divider(),
      row(
        t("Ask Lumen with the agent shortcut"),
        t(
          "Hold the agent shortcut and speak; on release the request goes to Lumen as a task. Off by default.",
        ),
        toggle(
          config.shiftDireito,
          (on) => void ComputadorBridge.shiftDireito(on).then(show),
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
          { signal: recorderCleanup.signal },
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
    if (confirmando && risco) {
      c.append(
        divider(),
        alertBanner({
          class: "hub-note",
          text: risco,
          dedupeKey: "computador-risco",
        }),
        h(
          "div",
          { class: "av-actions" },
          button(
            t("Yes, allow"),
            () => {
              if (confirmando) aplicar(confirmando);
            },
            "primary",
            true,
          ),
          button(
            t("Cancel"),
            () => {
              confirmando = null;
              draw();
            },
            "",
            true,
          ),
        ),
      );
    } else {
      resetBannerDedupe("computador-risco", "assertive");
    }
    return c;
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
        accessCard(),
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

  show(await ComputadorBridge.config());
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo); depois só redesenha.
  void ComputadorBridge.diagnostico().then((r) => {
    agente = r.ok ? r.value : { estado: "falhou", versao: null };
    if (left) return;
    if (isShortcutRecording()) {
      pendingRedraw = true;
      return;
    }
    draw();
  });
}
