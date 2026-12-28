// Seção "Missões" da página de Rotinas do Hub (AP04.6): uma ficha por missão, com objetivo, resultado
// esperado, etapas e progresso, modo com o motivo, permissões, próxima execução e estado. Pausar,
// retomar e aprovar são um clique; cancelar pede confirmação em dois cliques e não volta. A lista vem
// do Rust sem conteúdo de mensagem. Sem timer: lê quando a página abre e depois de cada ação.

import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/runtime";
import {
  MissoesBridge,
  acoesDaFicha,
  dicaDaAcao,
  estadoLabel,
  fichasValidas,
  modoLabel,
  progressoTexto,
  type AcaoMissao,
  type FichaMissao,
} from "../../core/missoes";
import type { AskResult } from "../../core/ask";
import { nomeFerramenta } from "../../core/rotinas-construtor";
import {
  anchor,
  assistantCard,
  contextualButton,
  createInlineConfirmScope,
  sectionHeading,
  sectionNoticeSlot,
} from "../ui";

function rotuloDaAcao(acao: AcaoMissao): string {
  switch (acao) {
    case "aprovar":
      return t("Approve");
    case "pausar":
      return t("Pause");
    case "retomar":
      return t("Resume");
    default:
      return t("Cancel");
  }
}

export interface MissoesSecaoOptions {
  /** Informa quando a lista válida de missões é carregada ou atualizada. */
  onChange?: (fichas: readonly FichaMissao[]) => void;
}

/** Seção de missões. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function missoesSecao(
  ativa: () => boolean,
  options?: MissoesSecaoOptions,
): {
  el: HTMLElement;
  reload: () => Promise<void>;
  hasMission: (id: string) => boolean;
  isAwaitingApproval: (id: string) => boolean;
} {
  const el = anchor("rotinas.missoes", h("div", { class: "av-list" }));
  const aviso = sectionNoticeSlot();
  const lista = h("div", { class: "av-list" });
  const confirmacao = createInlineConfirmScope();
  let fichas: FichaMissao[] = [];

  function cartao(f: FichaMissao): HTMLElement {
    const { el: card, heading } = assistantCard(f.objetivo, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-kind": "missao", "data-estado": f.estado },
    });
    const etapas = h("ol", { class: "av-context" });
    for (const ferramenta of f.etapas)
      etapas.append(h("li", { text: nomeFerramenta(ferramenta) }));
    const proxima =
      f.proximaExecucaoMs == null
        ? t("No run scheduled")
        : new Date(f.proximaExecucaoMs).toLocaleString("pt-BR");
    card.append(
      heading,
      h("div", {
        class: "hub-note",
        text: `${t("State")}: ${estadoLabel(f.estado)}`,
      }),
      h("div", {
        class: "hub-note",
        text: `${t("Expected result")}: ${f.resultadoEsperado || t("Not defined for this mission.")}`,
      }),
      h("div", { class: "hub-note", text: t("Steps") }),
      etapas,
      h("div", { class: "hub-note", text: progressoTexto(f) }),
      h("div", {
        class: "hub-note",
        text: `${t("Mode")}: ${modoLabel(f.modo)}. ${f.motivoModo}`,
      }),
      h("div", {
        class: "hub-note",
        text: `${t("Permissions")}: ${f.permissoes.length > 0 ? f.permissoes.map((id) => nomeFerramenta(id)).join(", ") : t("None")}`,
      }),
      h("div", { class: "hub-note", text: `${t("Next run")}: ${proxima}` }),
    );
    if (f.revisarUtilidade)
      card.append(
        h("div", {
          class: "hub-note",
          text: t(
            "Still useful? It has no end date and has been active for 30 days or more.",
          ),
        }),
      );
    const slot = h("div", { class: "hub-confirm-slot" });
    const acoes = h("div", { class: "av-actions" });
    for (const acao of acoesDaFicha(f)) {
      const botao =
        acao === "cancelar"
          ? contextualButton(
              rotuloDaAcao(acao),
              f.objetivo,
              () => abrirCancelamento(f, botao, slot),
              "danger",
              true,
            )
          : contextualButton(
              rotuloDaAcao(acao),
              f.objetivo,
              () => void enviar(f, acao),
              acao === "aprovar" ? "primary" : "",
              true,
            );
      botao.title = dicaDaAcao(acao);
      acoes.append(botao);
    }
    card.append(acoes, slot);
    return card;
  }

  function abrirCancelamento(
    f: FichaMissao,
    gatilho: HTMLElement,
    slot: HTMLElement,
  ) {
    confirmacao.open({
      message: t("Cancel “{name}”? It cannot be undone.", { name: f.objetivo }),
      trigger: gatilho,
      host: slot,
      confirmLabel: t("Cancel mission"),
      cancelLabel: t("Keep"),
      onConfirm: () => enviar(f, "cancelar"),
    });
  }

  async function enviar(f: FichaMissao, acao: AcaoMissao) {
    const resultado = await MissoesBridge.acao(
      f.id,
      acao,
      acao === "aprovar" ? f.impressao : null,
    );
    receber(resultado);
  }

  function desenhar() {
    confirmacao.close(false);
    clear(lista);
    if (fichas.length === 0) {
      lista.append(
        h("p", {
          class: "hub-note",
          text: t("No missions yet. Nothing runs without your approval."),
        }),
      );
      return;
    }
    for (const f of fichas) lista.append(cartao(f));
  }

  function receber(resultado: AskResult<FichaMissao[]>) {
    if (!ativa()) return;
    if (!resultado.ok) {
      aviso.show(resultado.error, { force: true });
      return;
    }
    if (!fichasValidas(resultado.value)) {
      aviso.show(t("Could not load your missions right now."), { force: true });
      return;
    }
    aviso.clear();
    fichas = resultado.value;
    preserveFocusAroundRedraw(lista, desenhar);
    options?.onChange?.(fichas);
  }

  el.append(sectionHeading(t("Missions"), "av-title"), aviso.el, lista);
  return {
    el,
    reload: () => MissoesBridge.list().then(receber),
    hasMission: (id: string) => fichas.some((f) => f.id === id),
    isAwaitingApproval: (id: string) =>
      fichas.some((f) => f.id === id && f.estado === "aguardando aprovação"),
  };
}
