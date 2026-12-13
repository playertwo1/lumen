// Página "Controle do PC" do Hub (J15.0b, M5.1, M5.3, M5.7): a chave geral "Pode controlar este PC" (desligada),
// "Quais aplicativos" (só a lista, ou todos), "Aprovação" (cada passo, o plano uma vez ou nunca), o Shift direito
// para pedir ao Lumen, a situação do Agent Desktop, a lista de aplicativos autorizados (vazia) e o que o Lumen
// sempre recusa. Por padrão cada clique e digitação só acontece depois do clique do dono no cartão do chat; as
// escolhas mais livres pedem uma confirmação curta com o risco. Sem timer: lê quando abre e redesenha depois de cada clique. O nome do
// aplicativo entra na tela como texto (textContent), nunca como HTML.

import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
} from "../../core/live-region";
import { clear, h } from "../../views/dom";
import {
  ComputadorBridge,
  comApp,
  configCompleta,
  opcoesDeAprovacao,
  riscoDaMudanca,
  semApp,
  textoDoAgente,
  type AgenteView,
  type Aprovacao,
  type ComputadorConfig,
  type ComputadorResult,
  type Mudanca,
} from "../../core/computador";
import type { HubContext } from "../shell";
import {
  button,
  card,
  divider,
  emptyState,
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
  const box = h("div", { class: "av-list" });
  page.append(message.el, box);

  let config: Required<ComputadorConfig> = configCompleta(null);
  /** Uma escolha livre à espera da confirmação curta. */
  let confirmando: Mudanca | null = null;
  let agente: AgenteView | null = null;
  let asking = false;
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
    if (asking && !config.ligado) {
      return card(
        h("div", {
          class: "hub-note",
          text: t(
            'Turn on "Can control this PC"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.',
          ),
        }),
        h(
          "div",
          { class: "av-actions" },
          button(
            t("Yes, turn on"),
            () => void ComputadorBridge.ligar(true).then(show),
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
        t("Can control this PC"),
        t(
          "Master switch. While it is off, Lumen reads, clicks and types nothing, even in authorized apps.",
        ),
        toggle(config.ligado, (on) => {
          if (on) {
            asking = true;
            draw();
          } else void ComputadorBridge.ligar(false).then(show);
        }),
      ),
    );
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
        t("Hold right Shift to ask Lumen"),
        t(
          "Hold the right Shift key and speak; on release the request goes to Lumen as a task. The left Shift stays dictation only. Off by default.",
        ),
        toggle(
          config.shiftDireito,
          (on) => void ComputadorBridge.shiftDireito(on).then(show),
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
    const c = card(
      h("div", { class: "av-title", text: t("Authorized apps") }),
      h("div", {
        class: "hub-note",
        text: t(
          'Lumen only works in the apps on this list, which starts empty, unless you chose "All apps" above. Use the name the app has in Windows, for example Notepad.',
        ),
      }),
    );
    const input = h("input", {
      type: "text",
      class: "hub-input",
      placeholder: t("App name"),
      "aria-label": t("App name"),
      value: typed,
    }) as HTMLInputElement;
    input.addEventListener("input", () => {
      typed = input.value;
    });
    if (config.apps.length === 0) {
      const emptyCard = emptyState(
        t("No app authorized yet."),
        "Informe o nome de um aplicativo do Windows abaixo para autorizar o Lumen a atuar apenas nele.",
        [
          button(
            "Autorizar aplicativo",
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
    for (const nome of config.apps) {
      c.append(
        divider(),
        row(
          nome,
          null,
          button(
            t("Remove"),
            () =>
              void ComputadorBridge.apps(semApp(config.apps, nome)).then(show),
            "danger",
            true,
          ),
        ),
      );
    }
    const add = () => {
      const r = comApp(config.apps, typed);
      if ("error" in r) {
        message.show(r.error, { force: true });
        return;
      }
      typed = "";
      void ComputadorBridge.apps(r.apps).then(show);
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
          "Lumen always refuses password fields, credential dialogs, Windows elevation prompts, administrator windows and anything from its secrets vault, even in authorized apps.",
        ),
      }),
    );
    return c;
  }

  function draw() {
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
  }

  show(await ComputadorBridge.config());
  // O diagnóstico roda uma vez, ao abrir (um processo curto com prazo); depois só redesenha.
  void ComputadorBridge.diagnostico().then((r) => {
    agente = r.ok ? r.value : { estado: "falhou", versao: null };
    draw();
  });
}
