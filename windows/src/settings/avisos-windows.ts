// Ajustes → Integrações → Avisos do Windows. O dono clica em "Permitir" (o Windows pergunta; se ele já
// tinha negado, abre a página de privacidade do Windows), liga a leitura e escolhe, app por app, o que
// aparece na ilha. Tudo por cliques: nada de digitar caminho, chave ou texto. O texto dos avisos fica só
// na memória; aqui só se vê o nome dos apps e as chaves.

import { Bridge } from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import {
  AVISOS_WINDOWS_COLOR,
  acessoRotulo,
  podePermitir,
  type AppAvisos,
  type AvisosSettingsView,
} from "../core/avisos-windows";
import { userErrorBanner } from "../core/user-error";
import { clear, h } from "../views/dom";
import {
  bindSettingsSection,
  guardAsyncButton,
  labeledRow,
  setSwitch,
} from "./parts";

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;

export interface AvisosSettingsHost {
  toggle: Toggle;
  /** Se a pílula dos avisos está entre as ativas. */
  pillActive(): boolean;
  /** Liga (havendo vaga) ou desliga a pílula, e grava. */
  setPill(on: boolean): void;
}

export function avisosWindowsSection(host: AvisosSettingsHost): HTMLElement {
  let view: AvisosSettingsView | null = null;

  const status = liveBannerSlot({ class: "hint" });
  const allowBtn = h("button", {
    class: "primary",
    text: "Permitir",
  }) as HTMLButtonElement;
  const privacyBtn = h("button", { text: "Abrir a privacidade do Windows" });
  const enableSwitch = host.toggle(
    false,
    (on) => void setOptions({ enabled: on }),
  );
  const skipSwitch = host.toggle(
    true,
    (on) => void setOptions({ skipCovered: on }),
  );
  const feedback = h("div", {});
  const apps = h("div", { class: "stack-6" });
  const body = h("div", { class: "stack-10" });

  async function setOptions(
    change: Partial<{ enabled: boolean; skipCovered: boolean }>,
  ) {
    const v = view;
    if (!v) return;
    clear(feedback);
    const next = { enabled: v.enabled, skipCovered: v.skipCovered, ...change };
    try {
      await Bridge.avisosWindowsSetOptions(next.enabled, next.skipCovered);
      view = { ...v, enabled: next.enabled, skipCovered: next.skipCovered };
      if (change.enabled !== undefined) host.setPill(change.enabled);
    } catch (err) {
      setSwitch(enableSwitch, v.enabled);
      setSwitch(skipSwitch, v.skipCovered);
      feedback.append(
        userErrorBanner(err, {
          fallback: "Não foi possível salvar os avisos do Windows.",
          context: "settings.avisosWindows",
        }),
      );
    }
  }

  allowBtn.addEventListener(
    "click",
    guardAsyncButton(allowBtn, async () => {
      clear(feedback);
      status.show("Aguardando a resposta do Windows…");
      try {
        await Bridge.avisosWindowsRequestAccess();
      } catch (err) {
        status.show(view ? acessoRotulo(view.access) : "");
        feedback.append(
          userErrorBanner(err, {
            fallback:
              "Não foi possível pedir permissão para os avisos do Windows.",
            context: "settings.avisosWindows.requestAccess",
          }),
        );
      }
    }),
  );
  privacyBtn.addEventListener(
    "click",
    () => void Bridge.avisosWindowsOpenPrivacy(),
  );

  function appRow(app: AppAvisos): HTMLElement {
    let currentOn = app.on;
    let busyApp = false;
    const sw = host.toggle(app.on, (on) => {
      if (busyApp) {
        setSwitch(sw, currentOn);
        return;
      }
      busyApp = true;
      clear(feedback);
      void Bridge.avisosWindowsSetApp(app.id, on)
        .then(() => {
          currentOn = on;
        })
        .catch((err) => {
          setSwitch(sw, currentOn);
          feedback.append(
            userErrorBanner(err, {
              fallback: `Não foi possível salvar a preferência de ${app.name}.`,
              context: "settings.avisosWindows.setApp",
            }),
          );
        })
        .finally(() => {
          busyApp = false;
        });
    });
    sw.setAttribute("aria-label", `Mostrar os avisos de ${app.name}`);
    return h(
      "div",
      { class: "row" },
      h("label", {
        text: app.covered ? `${app.name} (o Lumen já cobre)` : app.name,
      }),
      sw,
    );
  }

  function draw() {
    const v = view;
    if (!v) return;
    status.show(acessoRotulo(v.access));
    const allowed = v.access === "allowed";
    allowBtn.style.display = podePermitir(v.access) ? "" : "none";
    privacyBtn.style.display = v.access === "denied" ? "" : "none";
    allowBtn.textContent =
      v.access === "denied" ? "Tentar de novo" : "Permitir";
    body.style.display = allowed ? "" : "none";
    setSwitch(enableSwitch, v.enabled);
    setSwitch(skipSwitch, v.skipCovered);
    apps.replaceChildren();
    if (v.apps.length === 0) {
      apps.append(
        h("div", {
          class: "hint",
          text: "Os apps aparecem aqui quando mandarem o primeiro aviso.",
        }),
      );
    } else {
      apps.append(...v.apps.map(appRow));
    }
  }

  body.append(
    labeledRow("Mostrar os avisos do Windows na ilha", enableSwitch),
    labeledRow(
      "Pular os apps que o Lumen já cobre (WhatsApp e Outlook)",
      skipSwitch,
    ),
    feedback,
    h("div", { class: "subhead", text: "Apps" }),
    apps,
    h("div", {
      class: "hint",
      text: "O Lumen só lê o que o Windows já mostra na central de notificações. O texto dos avisos fica só na memória, nunca é gravado nem enviado, e some quando o Lumen fecha. Com a tela bloqueada, numa apresentação ou em tela cheia, os avisos esperam e aparecem num resumo quando você voltar.",
    }),
  );

  const stateBox = h("div", { class: "hub-state-slot" });
  const accessBox = h(
    "div",
    { class: "stack-10" },
    status.el,
    h("div", { class: "row" }, allowBtn, privacyBtn),
  );
  const section = h(
    "section",
    {},
    h(
      "h2",
      {},
      h("i", { class: "dot", style: `background:${AVISOS_WINDOWS_COLOR}` }),
      h("span", { text: "Avisos do Windows" }),
    ),
    h("div", {
      class: "hint",
      text: "Veja na ilha as notificações do Telegram, Teams, Discord, do banco e de qualquer app, e copie um código de verificação com um clique.",
    }),
    stateBox,
    accessBox,
    body,
  );
  body.style.display = "none";

  bindSettingsSection<AvisosSettingsView>({
    section,
    stateBox,
    enableRow: accessBox,
    body,
    event: "avisos-windows-settings",
    load: () => Bridge.avisosWindowsSettings(),
    onView: (v) => {
      view = v;
      draw();
    },
    errorTitle: "Não foi possível carregar os avisos do Windows",
    errorDetail:
      "Não foi possível ler as configurações dos avisos do Windows agora. Tente novamente.",
  });
  return section;
}
