// Seção "Contas dos agentes" da página de Rotinas do Hub (AP05d): por agente, as contas com a cota
// (ou "cota desconhecida"), um seletor "Automático / conta X", a explicação da escolha atual e, por conta, o
// que o dono autoriza: "Usar no pró-ativo" (desligado por padrão), as capacidades e "Pode ver conteúdo
// privado". Cada controle manda o pedido de configurar e redesenha com a resposta. Nada roda daqui: escolher
// só muda qual conta a próxima escolha usa. Sem timer: lê quando a página abre e depois de cada troca.

import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/runtime";
import {
  ContasBridge,
  capacidadeLabel,
  capacidadesAlternada,
  custoLabel,
  escolhaAutomaticaTexto,
  escolhaTexto,
  fatoresReservaTexto,
  fixadaTexto,
  janelaLabel,
  livreLabel,
  opcoesDePerfil,
  opcoesDeTipoPedido,
  opcoesDoSeletor,
  pedidoDeConfigurar,
  pedidoDeFixar,
  reservaJanelaTexto,
  reservaManualTexto,
  reservaTexto,
  sugestaoTexto,
  valorSeletor,
  visaoContasValida,
  visaoReservaValida,
  visaoSugestaoValida,
  type AgenteContasView,
  type ContaAgenteView,
  type PedidoConfigurar,
  type PerfilSugestao,
  type ReservaVisao,
  type SugestaoContaVisao,
  type TipoPedidoSugestao,
  type VisaoContas,
} from "../../core/contas-agentes";
import { nomeDoProvedor } from "../../core/openusage-cotas";
import type { AskResult } from "../../core/ask";
import {
  anchor,
  assistantCard,
  button,
  fieldRow,
  sectionHeading,
  sectionNoticeSlot,
  select,
  toggle,
} from "../ui";

/** Seção de contas. `ativa` diz se a página ainda está aberta (uma resposta tardia não redesenha). */
export function contasAgentesSecao(ativa: () => boolean): {
  el: HTMLElement;
  reload: () => Promise<void>;
} {
  const el = anchor("agents.contas", h("div", { class: "av-list" }));
  const aviso = sectionNoticeSlot();
  const lista = h("div", { class: "av-list" });
  let visao: VisaoContas | null = null;
  let reserva: ReservaVisao | null = null;
  const perfilSelecionado = new Map<string, "" | PerfilSugestao>();
  const tipoPedidoSelecionado = new Map<string, TipoPedidoSugestao>();
  const sugestaoPorAgente = new Map<string, SugestaoContaVisao>();
  const sugestaoSeq = new Map<string, number>();
  let visaoSeq = 0;
  let reservaSeq = 0;
  let erroReserva: string | null = null;
  /** As contas não carregaram: esse erro vale mais que o da reserva e não é trocado por ele. */
  let contasFalharam = false;

  async function consultarSugestao(
    agente: string,
    valor: "" | PerfilSugestao,
    tipoPedido?: TipoPedidoSugestao,
  ) {
    const tipo = tipoPedido ?? tipoPedidoSelecionado.get(agente) ?? "direto";
    perfilSelecionado.set(agente, valor);
    tipoPedidoSelecionado.set(agente, tipo);
    const seq = (sugestaoSeq.get(agente) ?? 0) + 1;
    sugestaoSeq.set(agente, seq);
    const tinhaSugestao = sugestaoPorAgente.delete(agente);
    if (valor === "") {
      preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    if (tinhaSugestao) {
      preserveFocusAroundRedraw(lista, desenhar);
    }
    const res = await ContasBridge.sugerida(agente, valor, tipo === "direto");
    if (!ativa() || sugestaoSeq.get(agente) !== seq) return;
    if (!res.ok) {
      sugestaoPorAgente.delete(agente);
      aviso.show(res.error, { force: true });
      preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    if (!visaoSugestaoValida(res.value)) {
      sugestaoPorAgente.delete(agente);
      aviso.show(t("Could not preview the suggested account right now."), {
        force: true,
      });
      preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    if (erroReserva) {
      aviso.show(erroReserva, { force: true });
    } else {
      aviso.clear();
    }
    sugestaoPorAgente.set(agente, res.value);
    preserveFocusAroundRedraw(lista, desenhar);
  }

  function trocar(a: AgenteContasView, valor: string) {
    const pedido = pedidoDeFixar(a.agente, valor);
    const seq = ++visaoSeq;
    return ContasBridge.fixar(pedido.agente, pedido.conta).then((res) =>
      receber(res, seq, [a.agente]),
    );
  }

  function configurar(pedido: PedidoConfigurar) {
    const seq = ++visaoSeq;
    return ContasBridge.configurar(pedido).then((res) =>
      receber(res, seq, [pedido.agente]),
    );
  }

  /** O que o dono autoriza numa conta: entrada no pró-ativo, capacidades e conteúdo privado. */
  function controles(a: AgenteContasView, c: ContaAgenteView): HTMLElement {
    const conhecidas = visao?.capacidades ?? [];
    const bloco = h("div", { class: "av-context contas-perms" });
    bloco.append(
      h("div", {
        class: "hub-note",
        text: t("Off by default: nothing is used until you turn this on."),
      }),
      fieldRow(
        t("Use in the proactive"),
        toggle(
          c.autorizada,
          (ligada) =>
            void configurar(pedidoDeConfigurar(a, c, { autorizada: ligada })),
          `${t("Use in the proactive")} · ${c.id}`,
        ),
      ),
      h("div", {
        class: "hub-note contas-perms-sub",
        text: `${t("Capabilities")}: ${t("What this account can do for the proactive assistant.")}`,
      }),
    );
    for (const k of conhecidas) {
      const nome = capacidadeLabel(k);
      bloco.append(
        fieldRow(
          nome,
          toggle(
            c.capacidades.includes(k),
            (ligada) =>
              void configurar(
                pedidoDeConfigurar(a, c, {
                  capacidades: capacidadesAlternada(
                    c.capacidades,
                    k,
                    ligada,
                    conhecidas,
                  ),
                }),
              ),
            `${nome} · ${c.id}`,
          ),
        ),
      );
    }
    if (c.autorizada && c.capacidades.length === 0) {
      bloco.append(
        h("div", {
          class: "hub-note hint-warn",
          text: t(
            "Mark at least one capability for this account to be chosen.",
          ),
        }),
      );
    }
    bloco.append(
      h("div", {
        class: "hub-note contas-perms-sub",
        text: t("Keep this off unless the account may see personal context."),
      }),
      fieldRow(
        t("Can see private content"),
        toggle(
          c.contextoPessoal,
          (ligada) =>
            void configurar(
              pedidoDeConfigurar(a, c, { contextoPessoal: ligada }),
            ),
          `${t("Can see private content")} · ${c.id}`,
        ),
      ),
    );
    return bloco;
  }

  function contas(a: AgenteContasView): HTMLElement {
    const itens = h("ul", { class: "av-context contas-list" });
    for (const c of a.contas) {
      const meta: HTMLElement[] = [
        h(
          "div",
          { class: "contas-account-head" },
          h("span", { class: "contas-account-id", text: `${c.id}: ` }),
          h("span", {
            class: "hub-note contas-quota-row",
            text: c.sumida
              ? t("not in the latest reading")
              : livreLabel(c.livre),
          }),
        ),
      ];
      const detalhes = h("div", { class: "contas-quota-meta" });
      for (const j of c.janelas)
        detalhes.append(
          h("span", {
            class: "hub-note contas-quota-row",
            text: `${janelaLabel(j.janela)}: ${livreLabel(j.livre)}`,
          }),
        );
      detalhes.append(
        h("span", {
          class: "hub-note contas-quota-row",
          text: custoLabel(c.custo),
        }),
      );
      meta.push(detalhes);
      if (c.reservas.length > 0) {
        const resBloco = h("div", {
          class: "contas-reserva-meta",
          "data-kind": "reservas-janela",
        });
        for (const rj of c.reservas) {
          resBloco.append(
            h("div", {
              class: "hub-note contas-quota-row",
              text: reservaJanelaTexto(rj),
            }),
          );
          const fatoresTxt = fatoresReservaTexto(rj.fatores);
          if (fatoresTxt) {
            resBloco.append(
              h("div", {
                class: "hub-note",
                text: fatoresTxt,
              }),
            );
          }
        }
        meta.push(resBloco);
      }
      meta.push(
        c.sumida
          ? h("div", {
              class: "hub-note",
              text: t(
                "Kept, not used: the account is not in the latest reading.",
              ),
            })
          : controles(a, c),
      );
      itens.append(h("li", { class: "contas-account" }, ...meta));
    }
    return itens;
  }

  function cartao(a: AgenteContasView): HTMLElement {
    const nome = nomeDoProvedor(a.agente);
    const { el: card, heading } = assistantCard(nome, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-kind": "conta-agente", "data-agente": a.agente },
    });
    const seletor = select(
      opcoesDoSeletor(a),
      valorSeletor(a.fixada),
      (valor) => void trocar(a, valor),
      t("Account of {agent}", { agent: nome }),
    );
    const perfilAtual = perfilSelecionado.get(a.agente) ?? "";
    const tipoAtual = tipoPedidoSelecionado.get(a.agente) ?? "direto";
    const sugestaoAtual = sugestaoPorAgente.get(a.agente) ?? null;
    const seletorPerfil = select(
      opcoesDePerfil(),
      perfilAtual,
      (valor) => void consultarSugestao(a.agente, valor, tipoAtual),
      t("Preview profile for {agent}", { agent: nome }),
    );
    const semPerfil = perfilAtual === "";
    const seletorTipo = select(
      opcoesDeTipoPedido(),
      tipoAtual,
      (valor) => {
        if (perfilAtual !== "") {
          void consultarSugestao(a.agente, perfilAtual, valor);
        }
      },
      t("Preview request type for {agent}", { agent: nome }),
    );
    seletorTipo.disabled = semPerfil;
    const notaTipo = semPerfil
      ? h("div", {
          class: "hub-note contas-preview-hint",
          text: t("Choose a workload profile first to preview request types."),
        })
      : null;
    card.append(
      heading,
      fieldRow(t("Account of {agent}", { agent: nome }), seletor),
      contas(a),
      h(
        "div",
        { class: "contas-choice" },
        h("div", { class: "hub-note", text: fixadaTexto(a) }),
        h("div", { class: "hub-note", text: escolhaTexto(a) }),
        h("div", {
          class: "hub-note",
          text: t("Why: {reason}", { reason: a.escolha.motivo }),
        }),
        h("div", { class: "hub-note", text: escolhaAutomaticaTexto(a) }),
        h("div", {
          class: "hub-note",
          text: t("Why: {reason}", { reason: a.escolhaAutomatica.motivo }),
        }),
      ),
      fieldRow(t("Preview by workload profile"), seletorPerfil),
      fieldRow(t("Request type for preview"), seletorTipo, {
        describedBy: notaTipo,
      }),
      ...(notaTipo ? [notaTipo] : []),
    );
    if (sugestaoAtual) {
      const preview = h(
        "div",
        {
          class: "av-context",
          "data-kind": "sugestao-perfil",
          "data-perfil": perfilAtual,
          "data-tipo": tipoAtual,
        },
        h("div", { class: "hub-note", text: sugestaoTexto(sugestaoAtual) }),
        h("div", {
          class: "hub-note",
          text: t("Why: {reason}", { reason: sugestaoAtual.motivo }),
        }),
      );
      if (sugestaoAtual.reservaEfetiva !== undefined) {
        preview.append(
          h("div", {
            class: "hub-note",
            text: t("Effective reserve: {pct}%", {
              pct: String(sugestaoAtual.reservaEfetiva),
            }),
          }),
        );
      }
      if (sugestaoAtual.fatores && sugestaoAtual.fatores.length > 0) {
        preview.append(
          h("div", {
            class: "hub-note",
            text: fatoresReservaTexto(sugestaoAtual.fatores),
          }),
        );
      }
      card.append(preview);
    }
    return card;
  }

  function salvarReserva(base: number, ajusteManual?: number | null) {
    const seqReserva = ++reservaSeq;
    return ContasBridge.definirReserva(base, ajusteManual).then((res) => {
      if (!ativa() || seqReserva !== reservaSeq) return;
      if (!res.ok) {
        aviso.show(res.error, { force: true });
        return;
      }
      if (!visaoReservaValida(res.value)) {
        aviso.show(t("Could not save the reserve now. Try again."), {
          force: true,
        });
        return;
      }
      erroReserva = null;
      aviso.clear();
      reserva = res.value;
      for (const [agente, perfil] of perfilSelecionado) {
        if (perfil !== "") {
          sugestaoSeq.set(agente, (sugestaoSeq.get(agente) ?? 0) + 1);
          sugestaoPorAgente.delete(agente);
        }
      }
      preserveFocusAroundRedraw(lista, desenhar);
      const seqVisao = ++visaoSeq;
      return ContasBridge.visao().then((visaoRes) =>
        receber(visaoRes, seqVisao),
      );
    });
  }

  function lerInteiroNaFaixa(bruto: string, maxima: number): number | null {
    if (!/^\d+$/.test(bruto)) return null;
    const parsed = Number(bruto);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maxima) {
      return null;
    }
    return parsed;
  }

  function blocoReserva(r: ReservaVisao): HTMLElement {
    const input = h("input", {
      type: "number",
      class: "hub-input",
      min: "0",
      max: String(r.maxima),
      step: "1",
      value: String(r.base),
      "aria-label": t("Reserve for direct requests"),
    }) as HTMLInputElement;
    const inputManual = h("input", {
      type: "number",
      class: "hub-input",
      min: "0",
      max: String(r.maxima),
      step: "1",
      value:
        r.ajusteManual !== undefined && r.ajusteManual !== null
          ? String(r.ajusteManual)
          : "",
      "aria-label": t("Manual override (optional)"),
    }) as HTMLInputElement;
    const aplicar = () => {
      const parsed = lerInteiroNaFaixa(input.value.trim(), r.maxima);
      if (parsed === null) {
        aviso.show(
          t("The reserve must be between 0 and {max}.", {
            max: String(r.maxima),
          }),
          {
            force: true,
            controls: input,
            focusFirst: true,
            clearOnInput: true,
          },
        );
        return;
      }
      const brutoManual = inputManual.value.trim();
      let parsedManual: number | null = null;
      if (brutoManual !== "") {
        const numManual = lerInteiroNaFaixa(brutoManual, r.maxima);
        if (numManual === null) {
          aviso.show(
            t("The manual override must be between 0 and {max}.", {
              max: String(r.maxima),
            }),
            {
              force: true,
              controls: inputManual,
              focusFirst: true,
              clearOnInput: true,
            },
          );
          return;
        }
        parsedManual = numManual;
      }
      void salvarReserva(parsed, parsedManual);
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") aplicar();
    });
    inputManual.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") aplicar();
    });
    const acoes = h(
      "div",
      { class: "av-actions contas-reserva-row" },
      fieldRow(t("Reserve for direct requests"), input),
      fieldRow(t("Manual override (optional)"), inputManual),
      button(t("Save reserve"), aplicar, "", true),
    );
    if (r.ajusteManual !== undefined && r.ajusteManual !== null) {
      acoes.append(
        button(
          t("Clear manual override"),
          () => void salvarReserva(r.base, null),
        ),
      );
    }
    return h(
      "div",
      { class: "av-card", "data-kind": "reserva" },
      h("p", { class: "hub-note", text: reservaTexto(r) }),
      h("p", { class: "hub-note", text: reservaManualTexto(r) }),
      acoes,
    );
  }

  function desenhar() {
    clear(lista);
    const v = visao;
    if (!v) return;
    if (v.estado === "ausente") {
      lista.append(
        h("p", {
          class: "hub-note",
          text: t(
            "OpenUsage is not installed, so the plan limits do not show here. Nothing is shown as zero.",
          ),
        }),
      );
      return;
    }
    if (v.estado === "indisponivel") {
      lista.append(
        h("p", {
          class: "hub-note",
          text: t(
            "OpenUsage did not answer, so the plan limits do not show right now.",
          ),
        }),
      );
      return;
    }
    if (v.agentes.length === 0) {
      lista.append(
        h("p", {
          class: "hub-note",
          text: t("OpenUsage has no account to show yet."),
        }),
      );
      return;
    }
    lista.append(
      h("p", {
        class: "hub-note",
        text: t(
          "Pick the account each agent uses. A pinned account never changes on its own: without margin, the queue waits.",
        ),
      }),
      h("p", {
        class: "hub-note",
        text: t(
          "Only accounts you turn on are used by the proactive assistant. Private content only goes to an account with that permission.",
        ),
      }),
      h("p", {
        class: "hub-note",
        text: t(
          "Choosing an account here runs nothing; it only sets which account the next run can use.",
        ),
      }),
    );
    if (reserva) lista.append(blocoReserva(reserva));
    for (const a of v.agentes) lista.append(cartao(a));
  }

  function receberReserva(resultado: AskResult<ReservaVisao>, seq: number) {
    if (!ativa() || seq !== reservaSeq) return;
    if (!resultado.ok) {
      erroReserva = resultado.error;
      if (!contasFalharam) aviso.show(erroReserva, { force: true });
      return;
    }
    if (!visaoReservaValida(resultado.value)) {
      erroReserva = t("Could not load agent accounts right now. Try again.");
      if (!contasFalharam) aviso.show(erroReserva, { force: true });
      return;
    }
    erroReserva = null;
    reserva = resultado.value;
    if (visao) preserveFocusAroundRedraw(lista, desenhar);
  }

  function receber(
    resultado: AskResult<VisaoContas>,
    seq: number,
    agentesAfetados?: readonly string[],
  ): Promise<void> {
    if (!ativa() || seq !== visaoSeq) return Promise.resolve();
    contasFalharam = !resultado.ok || !visaoContasValida(resultado.value);
    if (!resultado.ok) {
      aviso.show(resultado.error, { force: true });
      // Volta os controles para o que a última resposta boa mostrou (um interruptor já mudou de cara).
      if (visao) preserveFocusAroundRedraw(lista, desenhar);
      return Promise.resolve();
    }
    if (!visaoContasValida(resultado.value)) {
      aviso.show(t("Could not load agent accounts right now. Try again."), {
        force: true,
      });
      return Promise.resolve();
    }
    if (erroReserva) {
      aviso.show(erroReserva, { force: true });
    } else {
      aviso.clear();
    }
    visao = resultado.value;
    const agentesPresentes = new Set(visao.agentes.map((a) => a.agente));
    for (const agente of sugestaoPorAgente.keys()) {
      if (!agentesPresentes.has(agente)) sugestaoPorAgente.delete(agente);
    }
    const candidatos = agentesAfetados
      ? agentesAfetados.filter((ag) => agentesPresentes.has(ag))
      : visao.agentes.map((a) => a.agente);
    const paraAtualizar: Array<[string, PerfilSugestao]> = [];
    for (const agente of candidatos) {
      const perfil = perfilSelecionado.get(agente) ?? "";
      if (perfil !== "") {
        sugestaoPorAgente.delete(agente);
        paraAtualizar.push([agente, perfil]);
      }
    }
    preserveFocusAroundRedraw(lista, desenhar);
    if (paraAtualizar.length === 0) return Promise.resolve();
    return Promise.all(
      paraAtualizar.map(([agente, perfil]) =>
        consultarSugestao(agente, perfil, tipoPedidoSelecionado.get(agente)),
      ),
    ).then(() => {});
  }

  el.append(sectionHeading(t("Agent accounts"), "av-title"), aviso.el, lista);
  return {
    el,
    reload: () => {
      const seqVisao = ++visaoSeq;
      const seqReserva = ++reservaSeq;
      return Promise.all([
        ContasBridge.visao().then((res) => receber(res, seqVisao)),
        ContasBridge.reserva().then((res) => receberReserva(res, seqReserva)),
      ]).then(() => {});
    },
  };
}
