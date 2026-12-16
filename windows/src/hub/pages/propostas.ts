// Seção "Propostas de rotina" da página de Rotinas do Hub (AP05c, editor): cada proposta com os
// passos, a frequência e os controles que o validador deixa editar, a simulação (sem efeitos), o erro
// do validador e o botão que aprova só a versão que está na tela. Editar tira a aprovação; recusar
// tira a proposta da lista. Nada roda daqui. Sem timer: lê quando a página abre e depois de cada ação.

import { alertBanner, resetBannerDedupe } from "../../core/live-region";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/i18n";
import {
  PropostasBridge,
  fichasPropostasValidas,
  listaTexto,
  podeAprovar,
  valorLabel,
  type CampoEdicao,
  type FichaProposta,
} from "../../core/propostas";
import type { AskResult } from "../../core/ask";
import {
  anchor,
  assistantCard,
  bindFieldError,
  contextualButton,
  fieldRow,
  sectionHeading,
  sectionNoticeSlot,
  select,
} from "../ui";

/** Seção de propostas. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function propostasSecao(ativa: () => boolean): {
  el: HTMLElement;
  reload: () => Promise<void>;
} {
  const el = anchor("rotinas.propostas", h("div", { class: "av-list" }));
  const aviso = sectionNoticeSlot();
  const lista = h("div", { class: "av-list" });
  let fichas: FichaProposta[] = [];

  function titulo(f: FichaProposta): string {
    return t("Proposed routine, version {version}", {
      version: String(f.versao),
    });
  }

  function editar(f: FichaProposta, campo: CampoEdicao) {
    return PropostasBridge.editar(f.id, f.versao, campo).then(receber);
  }

  function campoDoPasso(
    f: FichaProposta,
    indice: number,
    lugar: HTMLElement,
  ): HTMLInputElement {
    const passo = f.passos[indice];
    const numero = String(indice + 1);
    const campo = h("input", {
      type: "text",
      class: "hub-input",
      value: passo.referencia,
      "aria-label": t("Control of step {n}", { n: numero }),
      title: t(
        "Id of the control this step acts on. Only lowercase letters, digits and . _ : -.",
      ),
    }) as HTMLInputElement;
    const mudar = () =>
      void editar(f, {
        tipo: "alvo",
        passo: indice,
        referencia: campo.value,
      });
    campo.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") mudar();
    });
    const trocar = contextualButton(
      t("Change control"),
      t("Step {n}", { n: numero }),
      mudar,
      "",
      true,
    );
    trocar.title = t(
      "Changes the control. It takes away the earlier approval: check it and approve again.",
    );
    lugar.append(h("div", { class: "av-actions" }, campo, trocar));
    return campo;
  }

  function cartao(f: FichaProposta): HTMLElement {
    const { el: card, heading } = assistantCard(titulo(f), {
      className: "av-card",
      headingClassName: "av-title",
      attrs: {
        "data-kind": "proposta",
        "data-aprovada": String(f.aprovada),
      },
    });
    const sim = f.simulacao;
    const opcoes: [string, string][] = f.frequencias.map((v) => [v, v]);
    const frequencia = select(
      opcoes,
      sim.frequencia,
      (valor) => void editar(f, { tipo: "frequencia", valor }),
      t("Frequency"),
    );
    const etapas = h("ol", { class: "av-context" });
    const stepInputs: HTMLInputElement[] = [];
    f.passos.forEach((p, i) => {
      const item = h(
        "li",
        {},
        h("h4", {
          class: "hub-sub-heading av-step-title",
          text: t("Step {n}: {tool}", {
            n: String(i + 1),
            tool: p.ferramenta,
          }),
        }),
        h("div", { class: "hub-note", text: valorLabel(p.valor) }),
      );
      stepInputs.push(campoDoPasso(f, i, item));
      etapas.append(item);
    });
    card.append(
      heading,
      h("div", {
        class: "hub-note",
        text: t(
          "Nothing runs from this list. Approve only the version you read.",
        ),
      }),
      h("div", { class: "hub-note", text: `${t("Trigger")}: ${sim.gatilho}` }),
      fieldRow(t("Frequency"), frequencia),
      h("div", { class: "hub-note", text: t("Steps") }),
      etapas,
      h("div", { class: "hub-note", text: t("Simulation, no effects") }),
      h("div", {
        class: "hub-note",
        text: `${t("Tools")}: ${listaTexto(sim.ferramentas)}`,
      }),
      h("div", {
        class: "hub-note",
        text: `${t("Destinations")}: ${listaTexto(sim.destinos)}`,
      }),
      h("div", {
        class: "hub-note",
        text: `${t("Permissions")}: ${listaTexto(sim.permissoes)}`,
      }),
    );
    const permKey = `proposta-sem-permissao:${f.id}`;
    if (sim.semPermissao.length > 0) {
      card.append(
        alertBanner({
          class: "hub-note ac-error",
          dedupeKey: permKey,
          text: `${t("Without permission, it does not run in")}: ${sim.semPermissao.join(", ")}`,
        }),
      );
    } else {
      resetBannerDedupe(permKey, "assertive");
    }
    card.append(
      h("div", {
        class: "hub-note",
        text: `${t("Expected result")}: ${sim.resultadoEsperado}`,
      }),
    );
    const errKey = `proposta-erro:${f.id}`;
    if (f.erro) {
      card.append(
        bindFieldError([frequencia, ...stepInputs], f.erro, {
          dedupeKey: errKey,
        }),
        h("div", {
          class: "hub-note",
          text: t("Fix the error above before approving this version."),
        }),
      );
    } else {
      resetBannerDedupe(errKey, "assertive");
    }
    card.append(
      h("div", {
        class: "hub-note",
        text: f.aprovada
          ? t("Approved this version. Nothing was run or activated.")
          : t("Not approved yet. Nothing runs without your approval."),
      }),
    );
    const acoes = h("div", { class: "av-actions" });
    if (podeAprovar(f))
      acoes.append(
        contextualButton(
          t("Approve this version"),
          titulo(f),
          () =>
            void PropostasBridge.aprovar(f.id, f.versao, f.impressao).then(
              receber,
            ),
          "primary",
          true,
        ),
      );
    acoes.append(
      contextualButton(
        t("Discard"),
        titulo(f),
        () => void PropostasBridge.recusar(f.id, f.versao).then(receber),
        "",
        true,
      ),
    );
    card.append(acoes);
    return card;
  }

  function desenhar() {
    clear(lista);
    if (fichas.length === 0) {
      lista.append(
        h("p", {
          class: "hub-note",
          text: t(
            "No routine proposals yet. Nothing runs without your approval.",
          ),
        }),
      );
      return;
    }
    for (const f of fichas) lista.append(cartao(f));
  }

  function receber(resultado: AskResult<FichaProposta[]>) {
    if (!ativa()) return;
    if (!resultado.ok) {
      aviso.show(resultado.error, { force: true });
      return;
    }
    if (!fichasPropostasValidas(resultado.value)) {
      aviso.show(t("Could not load routine proposals right now."), {
        force: true,
      });
      return;
    }
    aviso.clear();
    fichas = resultado.value;
    preserveFocusAroundRedraw(lista, desenhar);
  }

  el.append(
    sectionHeading(t("Routine proposals"), "av-title"),
    aviso.el,
    lista,
  );
  return {
    el,
    reload: () => PropostasBridge.list().then(receber),
  };
}
