// Seção "O que o Lumen aprendeu" da página Avisos do Hub (AP05a, painel): cada aprendizado com a
// origem, o tipo, o motivo de uso e a data, e os botões que esquecem um item ou tudo. "Esquecer tudo"
// pede confirmação em dois cliques. Bloqueada, a seção mostra a linha de bloqueio e nenhum botão.
// Nada daqui lê conteúdo além do que o Rust devolveu. Sem timer: lê quando a página abre e depois
// de cada ação.

import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/i18n";
import {
  filtrarItensMemoria,
  type ItemMemoria,
  MemoriaBridge,
  origemLabel,
  podeConfirmarMemoria,
  podeEsquecerTudo,
  quandoLabel,
  SUGESTOES_ONBOARDING_MEMORIA,
  tipoLabel,
  valorInicialEdicao,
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
  textInput,
} from "../ui";

/** Seção de memória. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function memoriaSecao(ativa: () => boolean): {
  el: HTMLElement;
  reload: () => Promise<void>;
} {
  const el = anchor("avisos.memoria", h("div", { class: "av-card" }));
  const aviso = sectionNoticeSlot();
  const bloqueio = sectionNoticeSlot();
  const controles = h("div", { class: "av-list" });
  const lista = h("div", { class: "av-list" });
  const acoes = h("div", { class: "av-actions" });
  const confirmSlot = h("div", { class: "hub-confirm-slot" });
  const confirmacao = createInlineConfirmScope();
  let visao: VisaoMemoria | null = null;
  let filtroTexto = "";
  let editandoId: string | null = null;
  let categoriaAtual: string | undefined;

  function desenharLista() {
    clear(lista);
    if (!visao || visao.bloqueada) return;
    if (visao.itens.length === 0) {
      lista.append(
        h("p", { class: "hub-note", text: t("Nothing learned yet.") }),
      );
      return;
    }
    const visiveis = filtrarItensMemoria(visao.itens, filtroTexto);
    if (visiveis.length === 0) {
      lista.append(
        h("p", {
          class: "hub-note",
          text: "Nenhuma memória corresponde ao filtro.",
        }),
      );
      return;
    }
    for (const item of visiveis) lista.append(linha(item));
  }

  function linha(item: ItemMemoria): HTMLElement {
    const botoes = h("div", { class: "av-actions" });
    botoes.append(
      contextualButton(
        "Editar",
        item.rotulo,
        () => {
          editandoId = editandoId === item.id ? null : item.id;
          desenharLista();
        },
        "",
        true,
      ),
    );
    if (podeConfirmarMemoria(item)) {
      botoes.append(
        contextualButton(
          "Confirmar",
          item.rotulo,
          () => void MemoriaBridge.confirmar(item.id).then(receber),
          "",
          true,
        ),
      );
    }
    botoes.append(
      contextualButton(
        t("Forget"),
        item.rotulo,
        () => void MemoriaBridge.esquecer(item.id).then(receber),
        "",
        true,
      ),
    );

    const rowEl = h(
      "div",
      { class: "av-rule", "data-kind": "memoria-item" },
      h("span", { class: "av-rule-text", text: item.rotulo }),
      h("span", {
        class: "hub-note",
        text: `${origemLabel(item.origem)} · ${tipoLabel(item.tipo)} · ${t("Learned on {date}", { date: quandoLabel(item.quandoMs) })}`,
      }),
      h("span", { class: "hub-note", text: item.motivo }),
      botoes,
    );

    if (editandoId === item.id) {
      const edicaoField = textInput("Corrigir memória", {
        value: valorInicialEdicao(item),
        placeholder: "Novo valor para esta memória",
      });
      const campoEdicao = edicaoField.input;
      campoEdicao.setAttribute(
        "aria-label",
        `Corrigir memória: ${item.rotulo}`,
      );
      const salvarCorrecao = button(
        "Salvar correção",
        () => {
          const novoValor = campoEdicao.value.trim();
          if (!novoValor) {
            aviso.show("Informe o novo valor da memória.", {
              force: true,
              controls: campoEdicao,
              focusFirst: true,
              clearOnInput: true,
            });
            return;
          }
          editandoId = null;
          void MemoriaBridge.corrigir(item.id, novoValor).then(receber);
        },
        "primary",
        true,
      );
      const cancelarEdicao = button(
        "Cancelar",
        () => {
          editandoId = null;
          desenharLista();
        },
        "",
        true,
      );
      rowEl.append(
        h(
          "div",
          { class: "av-actions", "data-kind": "memoria-editar" },
          edicaoField.el,
          salvarCorrecao,
          cancelarEdicao,
        ),
      );
    }

    return rowEl;
  }

  function desenharControles() {
    clear(controles);
    if (!visao || visao.bloqueada) return;

    const sujeitoField = textInput("Assunto da memória", {
      placeholder: "Assunto (ex.: Tom das respostas)",
    });
    const campoSujeito = sujeitoField.input;
    campoSujeito.setAttribute("aria-label", "Assunto da memória");
    const valorField = textInput("O que lembrar", {
      placeholder: "O que o Lumen deve lembrar",
    });
    const campoValor = valorField.input;
    campoValor.setAttribute("aria-label", "O que lembrar");
    const salvar = button(
      "Salvar memória",
      () => {
        const sujeito = campoSujeito.value.trim();
        const valor = campoValor.value.trim();
        if (!sujeito || !valor) {
          aviso.show("Preencha o assunto e o que deseja lembrar.", {
            force: true,
            controls: [
              !sujeito ? campoSujeito : null,
              !valor ? campoValor : null,
            ],
            focusFirst: true,
            clearOnInput: true,
          });
          return;
        }
        const cat = categoriaAtual;
        categoriaAtual = undefined;
        void MemoriaBridge.criar(sujeito, valor, cat, true).then((res) => {
          if (res.ok) {
            campoSujeito.value = "";
            campoValor.value = "";
          }
          receber(res);
        });
      },
      "primary",
      true,
    );

    controles.append(
      h(
        "div",
        { class: "av-actions", "data-kind": "memoria-criar" },
        sujeitoField.el,
        valorField.el,
        salvar,
      ),
    );

    // L-DU9: fatos opcionais leves para começar, sem entrevista obrigatória.
    const chips = h(
      "div",
      { class: "av-actions", "data-kind": "memoria-onboarding" },
      h("span", {
        class: "hub-note",
        text: "Começar com fatos opcionais:",
      }),
    );
    for (const sug of SUGESTOES_ONBOARDING_MEMORIA) {
      chips.append(
        button(
          sug.titulo,
          () => {
            campoSujeito.value = sug.sujeito;
            aviso.clearControl(campoSujeito, { clearSlotIfEmpty: true });
            campoValor.placeholder = sug.placeholder;
            categoriaAtual = sug.categoria;
            campoValor.focus?.();
          },
          "subtle",
          true,
        ),
      );
    }
    controles.append(chips);

    if (visao.itens.length > 0) {
      const campoFiltro = h("input", {
        type: "search",
        class: "hub-input",
        placeholder: "Filtrar memórias...",
        "aria-label": "Filtrar memórias",
        oninput: (ev: Event) => {
          filtroTexto = (ev.target as HTMLInputElement).value;
          desenharLista();
        },
      }) as HTMLInputElement;
      campoFiltro.value = filtroTexto;
      controles.append(
        h(
          "div",
          { class: "av-actions", "data-kind": "memoria-filtro" },
          campoFiltro,
        ),
      );
    }
  }

  function desenhar() {
    clear(controles);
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
    desenharControles();
    desenharLista();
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
    if (editandoId && !visao.itens.some((i) => i.id === editandoId)) {
      editandoId = null;
    }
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
    controles,
    lista,
    acoes,
    confirmSlot,
  );
  return {
    el,
    reload: () => MemoriaBridge.visao().then(receber),
  };
}
