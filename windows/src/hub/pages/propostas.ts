// Seção "Propostas de rotina" da página de Rotinas do Hub (AP05c, editor): cada proposta com os
// passos, a frequência e os controles que o validador deixa editar, o erro do validador e o botão que
// aprova só a versão que está na tela. "Simular" mostra, abaixo da proposta, o que ela faria (sem
// efeitos), lido do Rust só quando pedido. Editar tira a aprovação; recusar tira a proposta da lista.
// Nada roda daqui. Sem timer: lê quando a página abre e depois de cada ação.

import { alertBanner, resetBannerDedupe } from "../../core/live-region";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/i18n";
import {
  PropostasBridge,
  fichasPropostasValidas,
  listaTexto,
  passosComConfirmacao,
  podeAprovar,
  simulacaoPropostaValida,
  valorLabel,
  type CampoEdicao,
  type FichaProposta,
  type SimulacaoProposta,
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
  /** Simulações pedidas, por id. Só vale enquanto a versão for a da ficha. */
  const simulacoes = new Map<string, SimulacaoProposta>();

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
    const visivel = simulacoes.get(f.id);
    const mostra = visivel && visivel.versao === f.versao ? visivel : null;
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
    acoes.append(
      contextualButton(
        mostra ? t("Hide simulation") : t("Simulate"),
        titulo(f),
        () => void alternarSimulacao(f),
        "",
        true,
      ),
    );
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
    if (mostra) {
      card.append(blocoSimulacao(f.id, mostra));
    } else {
      resetBannerDedupe(`proposta-sem-permissao:${f.id}`, "assertive");
    }
    return card;
  }

  /** A simulação abaixo da proposta: o que faria, sem efeito. Só aparece depois de "Simular". */
  function blocoSimulacao(id: string, sim: SimulacaoProposta): HTMLElement {
    const confirmacao = passosComConfirmacao(sim);
    const passos = h("ol", { class: "av-context" });
    for (const p of sim.passosSimulados) {
      const item = h(
        "li",
        {},
        h("div", {
          class: "hub-note",
          text: t("Step {n}: {tool}", {
            n: String(p.ordem),
            tool: p.resultadoEsperado,
          }),
        }),
      );
      if (p.pedeConfirmacao)
        item.append(
          h("div", {
            class: "hub-note",
            text: t("Asks for confirmation every time"),
          }),
        );
      passos.append(item);
    }
    const linhas: HTMLElement[] = [
      h("div", { class: "hub-note", text: t("Simulation, no effects") }),
      h("div", {
        class: "hub-note",
        text: `${t("Trigger")}: ${sim.gatilho}`,
      }),
      h("div", {
        class: "hub-note",
        text: `${t("Frequency")}: ${sim.frequencia}`,
      }),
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
    ];
    const permKey = `proposta-sem-permissao:${id}`;
    if (sim.semPermissao.length > 0) {
      linhas.push(
        alertBanner({
          class: "hub-note ac-error",
          dedupeKey: permKey,
          text: `${t("Without permission, it does not run in")}: ${sim.semPermissao.join(", ")}`,
        }),
      );
    } else {
      resetBannerDedupe(permKey, "assertive");
    }
    linhas.push(
      h("div", {
        class: "hub-note",
        text: `${t("Expected result")}: ${sim.resultadoEsperado}`,
      }),
      h("div", { class: "hub-note", text: t("Steps") }),
      passos,
      h("div", {
        class: "hub-note",
        text: `${t("Steps that ask for confirmation every time")}: ${listaTexto(confirmacao)}`,
      }),
    );
    if (confirmacao.length > 0)
      linhas.push(
        h("div", {
          class: "hub-note",
          text: t(
            "Lumen has no risk class for these steps yet, so each one asks for confirmation every time.",
          ),
        }),
      );
    return h(
      "div",
      { class: "av-context", "data-kind": "simulacao" },
      ...linhas,
    );
  }

  /** Mostra ou esconde a simulação. Pedir a simulação só lê: o Rust não grava nem roda nada. */
  function alternarSimulacao(f: FichaProposta) {
    const atual = simulacoes.get(f.id);
    if (atual && atual.versao === f.versao) {
      simulacoes.delete(f.id);
      preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    void PropostasBridge.simular(f.id, f.versao).then(receberSimulacao(f.id));
  }

  function receberSimulacao(id: string) {
    return (resultado: AskResult<SimulacaoProposta>) => {
      if (!ativa()) return;
      if (!resultado.ok) {
        aviso.show(resultado.error, { force: true });
        return;
      }
      if (!simulacaoPropostaValida(resultado.value)) {
        aviso.show(t("Could not simulate this routine right now."), {
          force: true,
        });
        return;
      }
      aviso.clear();
      simulacoes.set(id, resultado.value);
      preserveFocusAroundRedraw(lista, desenhar);
    };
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
    // Uma simulação só fica se a versão dela ainda for a da lista nova.
    for (const [id, sim] of simulacoes) {
      const atual = fichas.find((f) => f.id === id);
      if (!atual || atual.versao !== sim.versao) simulacoes.delete(id);
    }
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
