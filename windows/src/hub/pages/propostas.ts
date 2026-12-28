// Seção "Propostas de rotina" da página de Rotinas do Hub (AP05c, editor): cada proposta com os
// passos, a frequência e os controles que o validador deixa editar, o erro do validador e o botão que
// aprova só a versão que está na tela. "Simular" mostra, abaixo da proposta, o que ela faria (sem
// efeitos), lido do Rust só quando pedido. Editar tira a aprovação; recusar tira a proposta da lista.
// Nada roda daqui. Sem timer: lê quando a página abre e depois de cada ação.

import { alertBanner, resetBannerDedupe } from "../../core/live-region";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h, setExpanded } from "../../views/dom";
import { t } from "../../i18n/runtime";
import {
  PropostasBridge,
  diferencasPropostaValidas,
  fichasPropostasValidas,
  listaTexto,
  passosComConfirmacao,
  podeAprovar,
  simulacaoPropostaValida,
  valorLabel,
  versoesPropostaValidas,
  type CampoEdicao,
  type DiferencasProposta,
  type FichaProposta,
  type SimulacaoProposta,
  type VersaoProposta,
} from "../../core/propostas";
import type { AskResult } from "../../core/ask";
import type { PropostaView } from "../../core/rotinas";
import { normalizarPropostas } from "../../core/rotinas-propostas";
import {
  anchor,
  assistantCard,
  bindFieldError,
  contextualButton,
  createInlineConfirmScope,
  fieldRow,
  sectionHeading,
  sectionNoticeSlot,
  select,
} from "../ui";

/** O painel "Versões" de uma proposta: as anteriores e, se pedida, a comparação com a atual. */
interface PainelVersoes {
  /** A versão atual quando a lista foi pedida: o painel só vale para ela. */
  versaoAtual: number;
  anteriores: VersaoProposta[];
  comparacao: { outra: number; diferencas: DiferencasProposta } | null;
}

export interface PropostasSecaoOptions {
  /** Renderizador de propostas vindas de `RotinasBridge` na mesma fila unificada. */
  renderRotinaProposal?: (p: PropostaView) => HTMLElement;
  /** Informa o estado da última leitura (usado por Rotinas para agrupar falhas iguais). */
  onLoadState?: (state: {
    ok: boolean;
    error: string | null;
    empty: boolean;
  }) => void;
}

/** Seção de propostas. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function propostasSecao(
  ativa: () => boolean,
  options?: PropostasSecaoOptions,
): {
  el: HTMLElement;
  reload: () => Promise<void>;
  setRotinaProposals: (items: PropostaView[]) => void;
} {
  const el = anchor("rotinas.propostas", h("div", { class: "av-list" }));
  const aviso = sectionNoticeSlot();
  const lista = h("div", { class: "av-list" });
  let fichas: FichaProposta[] = [];
  let rotinaPropostas: PropostaView[] = [];
  let ultimoErro: string | null = null;
  /** Simulações pedidas, por id. Só vale enquanto a versão for a da ficha. */
  const simulacoes = new Map<string, SimulacaoProposta>();
  /** Painéis "Versões" abertos, por id. Só valem enquanto a versão for a da ficha. */
  const versoesAbertas = new Map<string, PainelVersoes>();
  /** Restaurar pede confirmação aqui, antes de gravar a versão nova. */
  const restaurarConfirm = createInlineConfirmScope();

  function titulo(f: FichaProposta): string {
    return t("Proposed routine, version {version}", {
      version: String(f.versao),
    });
  }

  function editar(f: FichaProposta, campo: CampoEdicao) {
    return PropostasBridge.editar(f.id, f.versao, campo).then(receber);
  }

  function botaoPorChave(chave: string): HTMLElement | null {
    for (const candidato of lista.querySelectorAll("[data-focus-key]")) {
      if (candidato.getAttribute("data-focus-key") === chave) {
        return candidato as HTMLElement;
      }
    }
    return null;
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
    const regra = h("div", {
      class: "hub-note",
      text: t(
        "Id of the control this step acts on. Only lowercase letters, digits and . _ : -.",
      ),
    });
    lugar.append(
      fieldRow(t("Control of step {n}", { n: numero }), campo, {
        describedBy: regra,
        extra: [trocar],
      }),
      regra,
    );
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
        h("h5", {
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
      h("h4", { class: "hub-note", text: t("Steps") }),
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
          ? "Versão aprovada no histórico. Propostas de rotina são salvas e agendadas em Rotinas."
          : t("Not approved yet. Nothing runs without your approval."),
      }),
    );
    const acoes = h("div", { class: "av-actions" });
    const simularBtn = contextualButton(
      mostra ? t("Hide simulation") : t("Simulate"),
      titulo(f),
      () => void alternarSimulacao(f),
      "",
      true,
    );
    simularBtn.setAttribute("data-focus-key", `proposta-${f.id}-simular`);
    acoes.append(simularBtn);
    const painel = versoesAbertas.get(f.id);
    const versoesVisiveis =
      painel && painel.versaoAtual === f.versao ? painel : null;
    const versoesBtn = contextualButton(
      versoesVisiveis ? t("Hide versions") : t("Versions"),
      titulo(f),
      () => void alternarVersoes(f),
      "",
      true,
    );
    versoesBtn.setAttribute("data-focus-key", `proposta-${f.id}-versoes`);
    acoes.append(versoesBtn);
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
    const versoesEl = versoesVisiveis ? blocoVersoes(f, versoesVisiveis) : null;
    const simulacaoEl = mostra ? blocoSimulacao(f.id, mostra) : null;
    setExpanded(simularBtn, Boolean(simulacaoEl), {
      controls: simulacaoEl,
      controlsIdPrefix: "proposta-simulacao",
    });
    setExpanded(versoesBtn, Boolean(versoesEl), {
      controls: versoesEl,
      controlsIdPrefix: "proposta-versoes",
    });
    if (versoesEl) card.append(versoesEl);
    if (simulacaoEl) {
      card.append(simulacaoEl);
    } else {
      resetBannerDedupe(`proposta-sem-permissao:${f.id}`, "assertive");
    }
    return card;
  }

  /** O painel "Versões": as anteriores, com comparar e restaurar. Nada roda daqui. */
  function blocoVersoes(f: FichaProposta, painel: PainelVersoes): HTMLElement {
    const linhas: HTMLElement[] = [
      h("h4", { class: "hub-note", text: t("Previous versions") }),
    ];
    const comparacao = painel.comparacao;
    let comparacaoEl: HTMLElement | null = null;
    if (comparacao) {
      const d = comparacao.diferencas;
      const blocosComparacao: HTMLElement[] = [
        h("h5", {
          class: "hub-note",
          text: t("Differences from the current version"),
        }),
      ];
      if (d.linhas.length === 0) {
        blocosComparacao.push(
          h("div", {
            class: "hub-note",
            text: t("No differences from the current version."),
          }),
        );
      } else {
        const itens = h("ol", { class: "av-context" });
        for (const linha of d.linhas)
          itens.append(h("li", { class: "hub-note", text: linha }));
        blocosComparacao.push(itens);
      }
      blocosComparacao.push(
        contextualButton(
          t("Hide comparison"),
          titulo(f),
          () => {
            const outra = comparacao.outra;
            painel.comparacao = null;
            preserveFocusAroundRedraw(lista, () => {
              desenhar();
              const alvo =
                botaoPorChave(`proposta-${f.id}-comparar-${outra}`) ??
                botaoPorChave(`proposta-${f.id}-versoes`);
              alvo?.focus();
            });
          },
          "",
          true,
        ),
      );
      comparacaoEl = h(
        "div",
        { "data-kind": "comparacao" },
        ...blocosComparacao,
      );
    }
    if (painel.anteriores.length === 0) {
      linhas.push(
        h("div", {
          class: "hub-note",
          text: t("No earlier versions yet."),
        }),
      );
    } else {
      const listaVersoes = h("ol", { class: "av-context" });
      for (const v of painel.anteriores) {
        const resumo = v.aprovada
          ? `${v.resultadoEsperado} ${t("Already approved once.")}`
          : v.resultadoEsperado;
        const contexto = t("Version {version}", { version: String(v.versao) });
        const confirmacao = h("div", { class: "av-context" });
        const compararBtn = contextualButton(
          t("Compare with current"),
          contexto,
          () => void compararVersao(f, v.versao),
          "",
          true,
        );
        compararBtn.setAttribute(
          "data-focus-key",
          `proposta-${f.id}-comparar-${v.versao}`,
        );
        const comparandoEsta =
          comparacao !== null && comparacao.outra === v.versao;
        setExpanded(compararBtn, comparandoEsta, {
          controls: comparandoEsta ? comparacaoEl : null,
          controlsIdPrefix: "proposta-comparacao",
        });
        const restaurar: HTMLButtonElement = contextualButton(
          t("Restore"),
          contexto,
          () => abrirRestauracao(f, v.versao, restaurar, confirmacao),
          "",
          true,
        );
        listaVersoes.append(
          h(
            "li",
            {},
            h(
              "div",
              { class: "av-actions", "data-kind": "versao" },
              h("div", {
                class: "hub-note",
                text: t("Version {version}: {summary}", {
                  version: String(v.versao),
                  summary: resumo,
                }),
              }),
              compararBtn,
              restaurar,
            ),
            confirmacao,
          ),
        );
      }
      linhas.push(listaVersoes);
    }
    if (comparacaoEl) linhas.push(comparacaoEl);
    return h("div", { class: "av-context", "data-kind": "versoes" }, ...linhas);
  }

  /** Abre ou fecha os painéis "Versões". Só lê: a lista vem do Rust quando o painel abre. */
  function alternarVersoes(f: FichaProposta) {
    const atual = versoesAbertas.get(f.id);
    if (atual && atual.versaoAtual === f.versao) {
      versoesAbertas.delete(f.id);
      restaurarConfirm.close(false);
      preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    void PropostasBridge.versoes(f.id, f.versao).then(receberVersoes(f));
  }

  function receberVersoes(f: FichaProposta) {
    return (resultado: AskResult<VersaoProposta[]>) => {
      if (!ativa()) return;
      if (!resultado.ok) {
        aviso.show(resultado.error, { force: true });
        return;
      }
      if (!versoesPropostaValidas(resultado.value)) {
        aviso.show(t("Could not list the earlier versions right now."), {
          force: true,
        });
        return;
      }
      aviso.clear();
      versoesAbertas.set(f.id, {
        versaoAtual: f.versao,
        anteriores: resultado.value,
        comparacao: null,
      });
      preserveFocusAroundRedraw(lista, desenhar);
    };
  }

  /** Compara uma versão anterior com a atual e mostra as diferenças. Só lê. */
  function compararVersao(f: FichaProposta, outra: number) {
    void PropostasBridge.comparar(f.id, f.versao, outra).then((resultado) => {
      if (!ativa()) return;
      if (!resultado.ok) {
        aviso.show(resultado.error, { force: true });
        return;
      }
      if (!diferencasPropostaValidas(resultado.value)) {
        aviso.show(t("Could not compare these versions right now."), {
          force: true,
        });
        return;
      }
      const painel = versoesAbertas.get(f.id);
      if (!painel || painel.versaoAtual !== f.versao) return;
      aviso.clear();
      painel.comparacao = { outra, diferencas: resultado.value };
      preserveFocusAroundRedraw(lista, desenhar);
    });
  }

  /** Restaurar pede confirmação; só o segundo clique manda o Rust criar a versão nova. */
  function abrirRestauracao(
    f: FichaProposta,
    versao: number,
    gatilho: HTMLElement,
    lugar: HTMLElement,
  ) {
    restaurarConfirm.open({
      message: t(
        "Restoring makes a new version, pending your approval. Permissions taken away do not come back.",
      ),
      trigger: gatilho,
      host: lugar,
      confirmLabel: t("Confirm restore"),
      onConfirm: () =>
        PropostasBridge.restaurar(f.id, f.versao, versao).then(
          receberRestauracao,
        ),
    });
  }

  function receberRestauracao(resultado: AskResult<FichaProposta[]>) {
    if (resultado.ok && !fichasPropostasValidas(resultado.value)) {
      if (ativa())
        aviso.show(t("Could not restore this version right now."), {
          force: true,
        });
      return;
    }
    receber(resultado);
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
      h("h4", { class: "hub-note", text: t("Simulation, no effects") }),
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
      h("h5", { class: "hub-note", text: t("Steps") }),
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
    const unificadas = normalizarPropostas(fichas, rotinaPropostas);
    if (unificadas.length === 0) {
      if (ultimoErro !== null) return;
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
    for (const item of unificadas) {
      if (item.origem === "ficha") {
        lista.append(cartao(item.ficha));
      } else if (options?.renderRotinaProposal) {
        lista.append(options.renderRotinaProposal(item.proposta));
      }
    }
  }

  function receber(resultado: AskResult<FichaProposta[]>) {
    if (!ativa()) return;
    if (!resultado.ok) {
      ultimoErro = resultado.error;
      aviso.show(resultado.error, { force: true });
      preserveFocusAroundRedraw(lista, desenhar);
      options?.onLoadState?.({
        ok: false,
        error: resultado.error,
        empty: fichas.length === 0 && rotinaPropostas.length === 0,
      });
      return;
    }
    if (!fichasPropostasValidas(resultado.value)) {
      const msg = t("Could not load routine proposals right now.");
      ultimoErro = msg;
      aviso.show(msg, { force: true });
      preserveFocusAroundRedraw(lista, desenhar);
      options?.onLoadState?.({
        ok: false,
        error: msg,
        empty: fichas.length === 0 && rotinaPropostas.length === 0,
      });
      return;
    }
    ultimoErro = null;
    aviso.clear();
    fichas = resultado.value;
    // Uma simulação só fica se a versão dela ainda for a da lista nova.
    for (const [id, sim] of simulacoes) {
      const atual = fichas.find((f) => f.id === id);
      if (!atual || atual.versao !== sim.versao) simulacoes.delete(id);
    }
    // Os painéis "Versões" também só valem para a versão que a lista nova mostra.
    for (const [id, painel] of versoesAbertas) {
      const atual = fichas.find((f) => f.id === id);
      if (!atual || atual.versao !== painel.versaoAtual)
        versoesAbertas.delete(id);
    }
    preserveFocusAroundRedraw(lista, desenhar);
    options?.onLoadState?.({
      ok: true,
      error: null,
      empty: fichas.length === 0 && rotinaPropostas.length === 0,
    });
  }

  el.append(
    sectionHeading(t("Routine proposals"), "av-title"),
    aviso.el,
    lista,
  );
  return {
    el,
    reload: () => PropostasBridge.list().then(receber),
    setRotinaProposals: (items: PropostaView[]) => {
      rotinaPropostas = items;
      preserveFocusAroundRedraw(lista, desenhar);
    },
  };
}
