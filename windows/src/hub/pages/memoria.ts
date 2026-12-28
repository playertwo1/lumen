// Seção "O que o Lumen aprendeu" da página Avisos do Hub (AP05a, painel): cada aprendizado com a
// origem, o tipo, o motivo de uso e a data, e os botões que esquecem um item ou tudo. "Esquecer tudo"
// pede confirmação em dois cliques. Bloqueada, a seção mostra a linha de bloqueio e nenhum botão.
// Nada daqui lê conteúdo além do que o Rust devolveu. Sem timer: lê quando a página abre e depois
// de cada ação.

import {
  getFocusable,
  preserveFocusAroundRedraw,
  redrawPreservingFocus,
} from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/runtime";
import {
  filtrarItensMemoria,
  type FonteMemoria,
  fontesMemoriaValidas,
  isMemoriaInferidaPendente,
  type ItemMemoria,
  MemoriaBridge,
  montarCriterioEsquecimento,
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
  divider,
  row,
  sectionHeading,
  sectionNoticeSlot,
  textInput,
  toggle,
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
  const fontesWrap = h("div", {
    class: "memoria-section-block",
    "data-kind": "memoria-fontes",
  });
  const fontesAviso = sectionNoticeSlot();
  const criterioWrap = h("div", {
    class: "memoria-section-block",
    "data-kind": "memoria-criterio",
  });
  const criterioAviso = sectionNoticeSlot();
  const criterioConfirmSlot = h("div", {
    class: "memoria-criterio-confirm-slot",
  });
  const confirmacao = createInlineConfirmScope();
  const criterioConfirmacao = createInlineConfirmScope();
  const editor = createInlineEditorScope();
  let visao: VisaoMemoria | null = null;
  let fontesLista: FonteMemoria[] | null = null;
  let visaoSeq = 0;
  let fontesSeq = 0;
  let salvandoFonteId: string | null = null;
  let criterioRascunho = {
    pessoa: "",
    assunto: "",
    inicio: "",
    fim: "",
  };
  let esquecendoCriterio = false;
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
        () => {
          visaoSeq += 1;
          void MemoriaBridge.confirmar(item.id).then((res) => {
            if (!ativa()) return;
            visaoSeq += 1;
            receber(res);
          });
        },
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
      () => {
        visaoSeq += 1;
        void MemoriaBridge.esquecer(item.id).then((res) => {
          if (!ativa()) return;
          visaoSeq += 1;
          receber(res);
        });
      },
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
        visaoSeq += 1;
        void MemoriaBridge.corrigir(item.id, novoValor).then((res) => {
          if (!ativa()) return;
          visaoSeq += 1;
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
      visaoSeq += 1;
      void MemoriaBridge.criar(sujeito, valor, cat, true).then((res) => {
        if (!ativa()) return;
        visaoSeq += 1;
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

  function desenharFontes() {
    redrawPreservingFocus(fontesWrap, () => {
      if (!visao || visao.bloqueada) return;
      if (fontesLista === null) {
        if (!fontesAviso.el.hidden) {
          fontesWrap.append(
            divider(),
            sectionHeading("Com o que o Lumen pode aprender", "av-title"),
            fontesAviso.el,
          );
        }
        return;
      }
      fontesWrap.append(
        divider(),
        sectionHeading("Com o que o Lumen pode aprender", "av-title"),
        h("p", {
          class: "hub-note",
          text: "Desligar uma fonte impede o Lumen de aprender novos fatos a partir dela.",
        }),
        fontesAviso.el,
      );
      if (fontesLista.length === 0) {
        fontesWrap.append(
          h("p", { class: "hub-note", text: "Nenhuma fonte disponível." }),
        );
        return;
      }
      for (const fonte of fontesLista) {
        const sw = toggle(
          fonte.aprendizado,
          (next) => {
            if (!ativa() || salvandoFonteId) return;
            salvandoFonteId = fonte.id;
            fontesSeq += 1;
            fontesAviso.clear();
            desenharFontes();
            void MemoriaBridge.definirFonte(fonte.id, next).then((res) => {
              if (!ativa()) return;
              salvandoFonteId = null;
              fontesSeq += 1;
              if (res.ok && fontesMemoriaValidas(res.value)) {
                fontesLista = res.value;
                fontesAviso.clear();
              } else {
                fontesAviso.show(
                  res.ok
                    ? "Não foi possível atualizar as fontes de aprendizado."
                    : res.error,
                  { force: true },
                );
              }
              desenharFontes();
            });
          },
          { labelledByRow: true },
        );
        sw.setAttribute("data-focus-key", `memoria-fonte-${fonte.id}`);
        if (salvandoFonteId === fonte.id) {
          (sw as HTMLButtonElement).disabled = true;
          sw.setAttribute("aria-busy", "true");
          sw.setAttribute("aria-disabled", "true");
        }
        fontesWrap.append(row(fonte.nome, null, sw));
      }
    });
  }

  function desenharCriterio() {
    redrawPreservingFocus(criterioWrap, () => {
      criterioConfirmacao.close(false);
      if (!visao || !podeEsquecerTudo(visao)) return;
      criterioWrap.append(
        divider(),
        sectionHeading("Esquecer por pessoa, assunto ou período", "av-title"),
        h("p", {
          class: "hub-note",
          text: "Preencha um ou mais filtros para apagar apenas o que corresponde.",
        }),
        criterioAviso.el,
      );

      const pessoaField = textInput("Pessoa", {
        placeholder: "Opcional",
        value: criterioRascunho.pessoa,
        onInput: (val) => {
          criterioRascunho.pessoa = val;
        },
      });
      pessoaField.input.setAttribute(
        "data-focus-key",
        "memoria-criterio-pessoa",
      );

      const assuntoField = textInput("Assunto", {
        placeholder: "Opcional",
        value: criterioRascunho.assunto,
        onInput: (val) => {
          criterioRascunho.assunto = val;
        },
      });
      assuntoField.input.setAttribute(
        "data-focus-key",
        "memoria-criterio-assunto",
      );

      const inicioField = textInput("Data inicial", {
        type: "date",
        value: criterioRascunho.inicio,
        onInput: (val) => {
          criterioRascunho.inicio = val;
        },
      });
      inicioField.input.setAttribute(
        "data-focus-key",
        "memoria-criterio-inicio",
      );

      const fimField = textInput("Data final", {
        type: "date",
        value: criterioRascunho.fim,
        onInput: (val) => {
          criterioRascunho.fim = val;
        },
      });
      fimField.input.setAttribute("data-focus-key", "memoria-criterio-fim");

      const fieldMap = {
        pessoa: pessoaField.input,
        assunto: assuntoField.input,
        inicio: inicioField.input,
        fim: fimField.input,
      };

      const esquecerCriterioBtn: HTMLButtonElement = button(
        "Esquecer seleção",
        () => {
          if (esquecendoCriterio || !ativa()) return;
          const res = montarCriterioEsquecimento(criterioRascunho);
          if ("error" in res) {
            criterioAviso.show(res.error, {
              force: true,
              controls: res.campos.map((c) => fieldMap[c]),
              focusFirst: true,
              clearOnInput: true,
            });
            return;
          }
          criterioAviso.clear();
          criterioConfirmacao.open({
            message: res.resumo,
            trigger: esquecerCriterioBtn,
            host: criterioConfirmSlot,
            confirmLabel: "Confirmar: esquecer seleção",
            onConfirm: () => {
              if (esquecendoCriterio || !ativa()) return;
              esquecendoCriterio = true;
              esquecerCriterioBtn.disabled = true;
              esquecerCriterioBtn.setAttribute("aria-busy", "true");
              visaoSeq += 1;
              const dono = document.activeElement;
              void MemoriaBridge.esquecerCriterio(res.pedido).then((r) => {
                esquecendoCriterio = false;
                if (!ativa()) return;
                visaoSeq += 1;
                esquecerCriterioBtn.disabled = false;
                esquecerCriterioBtn.removeAttribute("aria-busy");
                const donoAinda =
                  !document.activeElement ||
                  document.activeElement === document.body ||
                  document.activeElement === dono ||
                  document.activeElement.parentNode === null;
                if (r.ok && visaoMemoriaValida(r.value)) {
                  criterioRascunho = {
                    pessoa: "",
                    assunto: "",
                    inicio: "",
                    fim: "",
                  };
                  criterioAviso.clear();
                  receber(r);
                  if (donoAinda && !el.contains(document.activeElement)) {
                    const alvo =
                      (criterioWrap.querySelector(
                        '[data-focus-key="memoria-esquecer-criterio"]',
                      ) as HTMLElement | null) ??
                      getFocusable(criterioWrap)[0] ??
                      getFocusable(el)[0] ??
                      null;
                    alvo?.focus?.();
                  }
                } else {
                  criterioAviso.show(
                    r.ok
                      ? "Não foi possível esquecer as memórias agora."
                      : r.error,
                    { force: true },
                  );
                  if (donoAinda) {
                    const forgetBtn =
                      (criterioWrap.querySelector(
                        '[data-focus-key="memoria-esquecer-criterio"]',
                      ) as HTMLElement | null) ?? esquecerCriterioBtn;
                    forgetBtn?.focus?.();
                  }
                }
              });
            },
          });
        },
        "",
        true,
      );
      esquecerCriterioBtn.setAttribute(
        "data-focus-key",
        "memoria-esquecer-criterio",
      );
      esquecerCriterioBtn.disabled = esquecendoCriterio;
      if (esquecendoCriterio) {
        esquecerCriterioBtn.setAttribute("aria-busy", "true");
      }

      criterioWrap.append(
        h(
          "div",
          { class: "memoria-criterio-grid" },
          pessoaField.el,
          assuntoField.el,
          inicioField.el,
          fimField.el,
        ),
        h("div", { class: "av-actions" }, esquecerCriterioBtn),
        criterioConfirmSlot,
      );
    });
  }

  function desenharConteudo() {
    confirmacao.close(false);
    criterioConfirmacao.close(false);
    if (!editandoId) editor.close(false);
    if (!visao) return;
    if (visao.bloqueada) {
      editor.close(false);
      fontesAviso.clear();
      criterioAviso.clear();
      redrawPreservingFocus(fontesWrap, () => {});
      redrawPreservingFocus(criterioWrap, () => {});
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
              visaoSeq += 1;
              void MemoriaBridge.esquecerTudo().then((res) => {
                if (!ativa()) return;
                visaoSeq += 1;
                receber(res);
              });
            },
          }),
        "",
        true,
      );
      esquecerTudo.setAttribute("data-focus-key", "memoria-esquecer-tudo");
      acoes.append(esquecerTudo);
    }
    desenharFontes();
    desenharCriterio();
  }

  function desenhar() {
    preserveFocusAroundRedraw(el, () => {
      clear(controles);
      clear(lista);
      clear(acoes);
      desenharConteudo();
    });
  }

  function receberFontes(resultado: AskResult<FonteMemoria[]>) {
    if (!ativa()) return;
    if (!resultado.ok) {
      fontesAviso.show(resultado.error, { force: true });
      desenharFontes();
      return;
    }
    if (resultado.value === undefined || resultado.value === null) return;
    if (!fontesMemoriaValidas(resultado.value)) {
      fontesAviso.show("Não foi possível ler as fontes de aprendizado agora.", {
        force: true,
      });
      desenharFontes();
      return;
    }
    fontesAviso.clear();
    fontesLista = resultado.value;
    desenharFontes();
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
    fontesWrap,
    criterioWrap,
  );
  return {
    el,
    reload: async () => {
      const vSeq = ++visaoSeq;
      const fSeq = ++fontesSeq;
      const res = await MemoriaBridge.visao();
      if (!ativa() || vSeq !== visaoSeq) return;
      receber(res);
      if (res.ok && visaoMemoriaValida(res.value) && !res.value.bloqueada) {
        const fontesRes = await MemoriaBridge.fontes();
        if (!ativa() || fSeq !== fontesSeq) return;
        receberFontes(fontesRes);
      }
    },
  };
}
