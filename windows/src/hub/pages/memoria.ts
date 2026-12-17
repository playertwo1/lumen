// Seção "O que o Lumen aprendeu" da página Avisos do Hub (AP05a, painel): cada aprendizado com a
// origem, o tipo, o motivo de uso e a data, e os botões que esquecem um item ou tudo. "Esquecer tudo"
// pede confirmação em dois cliques. Bloqueada, a seção mostra a linha de bloqueio e nenhum botão.
// Nada daqui lê conteúdo além do que o Rust devolveu. Sem timer: lê quando a página abre e depois
// de cada ação.

import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/i18n";
import {
  type ItemMemoria,
  MemoriaBridge,
  origemLabel,
  podeEsquecerTudo,
  quandoLabel,
  tipoLabel,
  type VisaoMemoria,
  visaoMemoriaValida,
} from "../../core/memoria";
import type { AskResult } from "../../core/ask";
import {
  anchor,
  button,
  contextualButton,
  createInlineConfirmScope,
  sectionHeading,
  sectionNoticeSlot,
} from "../ui";

/** Seção de memória. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function memoriaSecao(ativa: () => boolean): {
  el: HTMLElement;
  reload: () => Promise<void>;
} {
  const el = anchor("avisos.memoria", h("div", { class: "av-card" }));
  const aviso = sectionNoticeSlot();
  const bloqueio = sectionNoticeSlot();
  const lista = h("div", { class: "av-list" });
  const acoes = h("div", { class: "av-actions" });
  const confirmSlot = h("div", { class: "hub-confirm-slot" });
  const confirmacao = createInlineConfirmScope();
  let visao: VisaoMemoria | null = null;

  function linha(item: ItemMemoria): HTMLElement {
    return h(
      "div",
      { class: "av-rule", "data-kind": "memoria-item" },
      h("span", { class: "av-rule-text", text: item.rotulo }),
      h("span", {
        class: "hub-note",
        text: `${origemLabel(item.origem)} · ${tipoLabel(item.tipo)} · ${t("Learned on {date}", { date: quandoLabel(item.quandoMs) })}`,
      }),
      h("span", { class: "hub-note", text: item.motivo }),
      contextualButton(
        t("Forget"),
        item.rotulo,
        () => void MemoriaBridge.esquecer(item.id).then(receber),
        "",
        true,
      ),
    );
  }

  function desenhar() {
    clear(lista);
    clear(acoes);
    confirmacao.close(false);
    if (!visao) return;
    if (visao.bloqueada) {
      bloqueio.show(
        t(
          "Memory blocked: the Windows key does not open the file. Nothing was deleted.",
        ),
      );
      // Bloqueada: a linha de bloqueio basta. Nenhum botão, nenhuma lista.
      return;
    }
    bloqueio.clear();
    if (visao.itens.length === 0) {
      lista.append(
        h("p", { class: "hub-note", text: t("Nothing learned yet.") }),
      );
      return;
    }
    for (const item of visao.itens) lista.append(linha(item));
    if (podeEsquecerTudo(visao)) {
      // Apagar tudo pede dois cliques: este abre a confirmação, o segundo ("Confirmar") manda.
      const esquecerTudo: HTMLButtonElement = button(
        t("Forget everything"),
        () =>
          confirmacao.open({
            message: t(
              "Forget everything Lumen learned? This cannot be undone.",
            ),
            trigger: esquecerTudo,
            host: confirmSlot,
            confirmLabel: t("Confirm: forget everything"),
            onConfirm: () => void MemoriaBridge.esquecerTudo().then(receber),
          }),
        "",
        true,
      );
      acoes.append(esquecerTudo);
    }
  }

  function receber(resultado: AskResult<VisaoMemoria>) {
    if (!ativa()) return;
    if (!resultado.ok) {
      aviso.show(resultado.error, { force: true });
      return;
    }
    if (!visaoMemoriaValida(resultado.value)) {
      aviso.show(t("Could not read what Lumen learned right now."), {
        force: true,
      });
      return;
    }
    aviso.clear();
    visao = resultado.value;
    preserveFocusAroundRedraw(lista, desenhar);
  }

  el.append(
    sectionHeading(t("What Lumen remembers about you"), "av-title"),
    h("div", {
      class: "hub-note",
      text: t(
        "Forgetting removes an item for good: it does not come back after a restart. The original messages are not changed.",
      ),
    }),
    aviso.el,
    bloqueio.el,
    lista,
    acoes,
    confirmSlot,
  );
  return {
    el,
    reload: () => MemoriaBridge.visao().then(receber),
  };
}
