// Seção "O que o Lumen aprendeu" da página Avisos do Hub (AP05a, painel): cada aprendizado com a
// origem, o tipo, o motivo de uso e a data, e os botões que esquecem um item ou tudo. "Esquecer tudo"
// pede confirmação em dois cliques. Bloqueada, a seção mostra a linha de bloqueio e nenhum botão.
// Nada daqui lê conteúdo além do que o Rust devolveu. Sem timer: lê quando a página abre e depois
// de cada ação.

import {
  preserveFocusAroundRedraw,
  redrawPreservingFocus,
} from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/runtime";
import {
  filtrarItensMemoria,
  isMemoriaInferidaPendente,
  type ItemMemoria,
  MemoriaBridge,
  ordenarItensMemoria,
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
  button,
  contextualButton,
  createInlineConfirmScope,
  createInlineEditorScope,
  sectionHeading,
  sectionNoticeSlot,
  textInput,
} from "../ui";

/** Seção de memória. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function memoriaSecao(ativa: () => boolean): {
  el: HTMLElement;
  reload: () => Promise<void>;
} {
  const el = h("div", { class: "av-card" });
  const aviso = sectionNoticeSlot();
  const bloqueio = sectionNoticeSlot();
  const controles = h("div", { class: "av-list" });
  const lista = h("div", { class: "av-list" });
  const acoes = h("div", { class: "av-actions" });
  const confirmSlot = h("div", { class: "hub-confirm-slot" });
  const confirmacao = createInlineConfirmScope();
  const editor = createInlineEditorScope();
  let visao: VisaoMemoria | null = null;
  let filtroTexto = "";
  let editandoId: string | null = null;
  let focarEdicao = false;
  let categoriaAtual: string | undefined;

  function fecharEdicao(restaurarFoco: boolean) {
    editandoId = null;
    focarEdicao = false;
    desenharLista();
    editor.close(restaurarFoco);
  }

  function renderLista() {
    if (!visao || visao.bloqueada) return;
    if (visao.itens.length === 0) {
      lista.append(
        h("p", { class: "hub-note", text: t("Nothing learned yet.") }),
      );
      return;
    }
    const visiveis = ordenarItensMemoria(
      filtrarItensMemoria(visao.itens, filtroTexto),
    );
    if (visiveis.length === 0) {
      lista.append(
        h("p", {
          class: "hub-note",
          text: t("No memory matches the filter."),
        }),
      );
      return;
    }
    const pendentes = visiveis.filter(isMemoriaInferidaPendente);
    const salvas = visiveis.filter((item) => !isMemoriaInferidaPendente(item));

    let editorRow: HTMLElement | null = null;
    let editorInput: HTMLInputElement | null = null;
    let editorItemId: string | null = null;
    const anexar = (alvo: HTMLElement, itensGrupo: ItemMemoria[]) => {
      for (const item of itensGrupo) {
        const built = linha(item);
        alvo.append(built.rowEl);
        if (built.editRow && built.campoEdicao) {
          editorRow = built.editRow;
          editorInput = built.campoEdicao;
          editorItemId = item.id;
        }
      }
    };

    if (pendentes.length > 0) {
      const pendentesTitulo = sectionHeading(
        t("Waiting for your confirmation"),
        "av-title",
      );
      pendentesTitulo.setAttribute("id", "memoria-pendentes-titulo");
      const pendentesLista = h("div", { class: "av-list" });
      anexar(pendentesLista, pendentes);
      lista.append(
        h(
          "div",
          {
            class: "av-card",
            "data-kind": "memoria-pendentes",
            role: "region",
            "aria-labelledby": "memoria-pendentes-titulo",
          },
          pendentesTitulo,
          h("p", {
            class: "hub-note",
            text: t(
              "Lumen noticed these recurring patterns. Confirm to use them, edit the wording, or forget.",
            ),
          }),
          pendentesLista,
        ),
      );
      if (salvas.length > 0) {
        lista.append(sectionHeading(t("Saved memories"), "av-title"));
      }
    }
    anexar(lista, salvas);
    if (editorRow && editorInput && editorItemId) {
      if (focarEdicao) {
        focarEdicao = false;
        editor.open({
          container: editorRow,
          initialFocus: editorInput,
          triggerFocusKey: `memoria-editar-${editorItemId}`,
          focusRoot: lista,
          onEscape: () => fecharEdicao(true),
        });
      } else {
        editor.rebind(editorRow);
      }
    }
  }

  function desenharLista() {
    redrawPreservingFocus(lista, renderLista);
  }

  function linha(item: ItemMemoria): {
    rowEl: HTMLElement;
    editRow?: HTMLElement;
    campoEdicao?: HTMLInputElement;
  } {
    const pendente = isMemoriaInferidaPendente(item);
    const botoes = h("div", { class: "av-actions" });
    if (podeConfirmarMemoria(item)) {
      const confirmarBtn = contextualButton(
        t("Confirm"),
        item.rotulo,
        () => void MemoriaBridge.confirmar(item.id).then(receber),
        pendente ? "primary" : "",
        true,
      );
      confirmarBtn.setAttribute(
        "data-focus-key",
        `memoria-confirmar-${item.id}`,
      );
      botoes.append(confirmarBtn);
    }
    const editarBtn = contextualButton(
      t("Edit"),
      item.rotulo,
      () => {
        if (editandoId === item.id) {
          fecharEdicao(true);
          return;
        }
        editandoId = item.id;
        focarEdicao = true;
        desenharLista();
      },
      "",
      true,
    );
    editarBtn.setAttribute("data-focus-key", `memoria-editar-${item.id}`);
    botoes.append(editarBtn);
    const esquecerBtn = contextualButton(
      t("Forget"),
      item.rotulo,
      () => void MemoriaBridge.esquecer(item.id).then(receber),
      "",
      true,
    );
    esquecerBtn.setAttribute("data-focus-key", `memoria-esquecer-${item.id}`);
    botoes.append(esquecerBtn);

    const rowEl = h(
      "div",
      {
        class: "av-rule memoria-item",
        "data-kind": "memoria-item",
        ...(pendente ? { "data-pending": "true" } : {}),
      },
      h(
        "div",
        { class: "memoria-item-copy" },
        h(
          "div",
          { class: "memoria-item-head" },
          h("span", { class: "av-rule-text", text: item.rotulo }),
          pendente
            ? h("span", {
                class: "memoria-pending-badge",
                text: t("Pending confirmation"),
              })
            : null,
        ),
        h("span", {
          class: "hub-note",
          text: `${origemLabel(item.origem)} · ${tipoLabel(item.tipo)} · ${t("Learned on {date}", { date: quandoLabel(item.quandoMs) })}`,
        }),
        h("span", { class: "hub-note", text: item.motivo }),
      ),
      botoes,
    );

    if (editandoId === item.id) {
      const edicaoField = textInput(t("Correct memory"), {
        value: valorInicialEdicao(item),
        placeholder: t("New value for this memory"),
      });
      const campoEdicao = edicaoField.input;
      campoEdicao.setAttribute(
        "aria-label",
        t("Correct memory: {label}", { label: item.rotulo }),
      );
      const aplicarCorrecao = () => {
        const novoValor = campoEdicao.value.trim();
        if (!novoValor) {
          aviso.show(t("Enter the new value for this memory."), {
            force: true,
            controls: campoEdicao,
            focusFirst: true,
            clearOnInput: true,
          });
          return;
        }
        void MemoriaBridge.corrigir(item.id, novoValor).then((res) => {
          if (!ativa()) return;
          if (res.ok && visaoMemoriaValida(res.value)) {
            editandoId = null;
            focarEdicao = false;
            editor.close(false);
          }
          receber(res);
        });
      };
      campoEdicao.addEventListener("keydown", (ev) => {
        if ((ev as KeyboardEvent).key === "Enter") {
          ev.preventDefault?.();
          aplicarCorrecao();
        }
      });
      const salvarCorrecao = button(
        t("Save correction"),
        aplicarCorrecao,
        "primary",
        true,
      );
      const cancelarEdicao = button(
        t("Cancel"),
        () => fecharEdicao(true),
        "",
        true,
      );
      const editRow = h(
        "div",
        { class: "av-actions", "data-kind": "memoria-editar" },
        edicaoField.el,
        salvarCorrecao,
        cancelarEdicao,
      );
      rowEl.append(editRow);
      return { rowEl, editRow, campoEdicao };
    }

    return { rowEl };
  }

  function renderControles() {
    if (!visao || visao.bloqueada) return;

    const sujeitoField = textInput(t("Memory subject"), {
      placeholder: t("Subject (e.g., Response tone)"),
    });
    const campoSujeito = sujeitoField.input;
    campoSujeito.setAttribute("aria-label", t("Memory subject"));
    const valorField = textInput(t("What to remember"), {
      placeholder: t("What Lumen should remember"),
    });
    const campoValor = valorField.input;
    campoValor.setAttribute("aria-label", t("What to remember"));
    const salvarMemoria = () => {
      const sujeito = campoSujeito.value.trim();
      const valor = campoValor.value.trim();
      if (!sujeito || !valor) {
        aviso.show(t("Fill in both the subject and what to remember."), {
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
      void MemoriaBridge.criar(sujeito, valor, cat, true).then((res) => {
        if (!ativa()) return;
        if (res.ok && visaoMemoriaValida(res.value)) {
          categoriaAtual = undefined;
          campoSujeito.value = "";
          campoValor.value = "";
        }
        receber(res);
      });
    };
    const aoEnterCriar = (ev: Event) => {
      if ((ev as KeyboardEvent).key === "Enter") {
        ev.preventDefault?.();
        salvarMemoria();
      }
    };
    campoSujeito.addEventListener("keydown", aoEnterCriar);
    campoValor.addEventListener("keydown", aoEnterCriar);
    const salvar = button(t("Save memory"), salvarMemoria, "primary", true);
    salvar.setAttribute("data-focus-key", "memoria-salvar");

    controles.append(
      h(
        "div",
        {
          class: "av-actions memoria-create-row",
          "data-kind": "memoria-criar",
        },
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
        text: t("Start with optional facts:"),
      }),
    );
    for (const sug of SUGESTOES_ONBOARDING_MEMORIA) {
      chips.append(
        button(
          t(sug.titulo),
          () => {
            campoSujeito.value = t(sug.sujeito);
            aviso.clearControl(campoSujeito, { clearSlotIfEmpty: true });
            campoValor.placeholder = t(sug.placeholder);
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
        placeholder: t("Filter memories..."),
        "aria-label": t("Filter memories"),
        oninput: (ev: Event) => {
          filtroTexto = (ev.target as HTMLInputElement).value;
          desenharLista();
        },
      }) as HTMLInputElement;
      campoFiltro.value = filtroTexto;
      controles.append(
        h(
          "div",
          {
            class: "av-actions memoria-filter-row",
            "data-kind": "memoria-filtro",
          },
          campoFiltro,
        ),
      );
    }
  }

  function desenharControles() {
    redrawPreservingFocus(controles, renderControles);
  }

  function desenharConteudo() {
    confirmacao.close(false);
    if (!editandoId) editor.close(false);
    if (!visao) return;
    if (visao.bloqueada) {
      editor.close(false);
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
            onConfirm: () => {
              esquecerTudo.focus();
              void MemoriaBridge.esquecerTudo().then(receber);
            },
          }),
        "",
        true,
      );
      esquecerTudo.setAttribute("data-focus-key", "memoria-esquecer-tudo");
      acoes.append(esquecerTudo);
    }
  }

  function desenhar() {
    preserveFocusAroundRedraw(el, () => {
      clear(controles);
      clear(lista);
      clear(acoes);
      desenharConteudo();
    });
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
      focarEdicao = false;
    }
    desenhar();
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
