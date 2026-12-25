// Seção "Contas dos agentes" da página de Rotinas do Hub (AP05d): por agente, as contas com a cota
// (ou "cota desconhecida"), um seletor "Automático / conta X", a explicação da escolha atual e, por conta, o
// que o dono autoriza: "Usar no pró-ativo" (desligado por padrão), as capacidades e "Pode ver conteúdo
// privado". Cada controle manda o pedido de configurar e redesenha com a resposta. Nada roda daqui: escolher
// só muda qual conta a próxima escolha usa. Sem timer: lê quando a página abre e depois de cada troca.

import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import { t } from "../../i18n/i18n";
import {
  ContasBridge,
  capacidadeLabel,
  capacidadesAlternada,
  custoLabel,
  escolhaTexto,
  fixadaTexto,
  janelaLabel,
  livreLabel,
  opcoesDePerfil,
  opcoesDoSeletor,
  pedidoDeConfigurar,
  pedidoDeFixar,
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
  const sugestaoPorAgente = new Map<string, SugestaoContaVisao>();
  const sugestaoSeq = new Map<string, number>();

  async function consultarSugestao(agente: string, valor: "" | PerfilSugestao) {
    perfilSelecionado.set(agente, valor);
    const seq = (sugestaoSeq.get(agente) ?? 0) + 1;
    sugestaoSeq.set(agente, seq);
    if (valor === "") {
      sugestaoPorAgente.delete(agente);
      preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    const res = await ContasBridge.sugerida(agente, valor);
    if (!ativa() || sugestaoSeq.get(agente) !== seq) return;
    if (!res.ok) {
      aviso.show(res.error, { force: true });
      return;
    }
    if (!visaoSugestaoValida(res.value)) {
      aviso.show(t("Could not preview the suggested account right now."), {
        force: true,
      });
      return;
    }
    aviso.clear();
    sugestaoPorAgente.set(agente, res.value);
    preserveFocusAroundRedraw(lista, desenhar);
  }

  function trocar(a: AgenteContasView, valor: string) {
    const pedido = pedidoDeFixar(a.agente, valor);
    return ContasBridge.fixar(pedido.agente, pedido.conta).then(receber);
  }

  function configurar(pedido: PedidoConfigurar) {
    return ContasBridge.configurar(pedido).then(receber);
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
    const sugestaoAtual = sugestaoPorAgente.get(a.agente) ?? null;
    const seletorPerfil = select(
      opcoesDePerfil(),
      perfilAtual,
      (valor) => void consultarSugestao(a.agente, valor),
      t("Preview profile for {agent}", { agent: nome }),
    );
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
      ),
      fieldRow(t("Preview by workload profile"), seletorPerfil),
    );
    if (sugestaoAtual) {
      card.append(
        h(
          "div",
          {
            class: "av-context",
            "data-kind": "sugestao-perfil",
            "data-perfil": perfilAtual,
          },
          h("div", { class: "hub-note", text: sugestaoTexto(sugestaoAtual) }),
          h("div", {
            class: "hub-note",
            text: t("Why: {reason}", { reason: sugestaoAtual.motivo }),
          }),
        ),
      );
    }
    return card;
  }

  function salvarReserva(base: number) {
    return ContasBridge.definirReserva(base).then((res) => {
      if (!ativa()) return;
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
      aviso.clear();
      reserva = res.value;
      preserveFocusAroundRedraw(lista, desenhar);
    });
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
    const aplicar = () => {
      const bruto = input.value.trim();
      const parsed = bruto === "" ? Number.NaN : Math.round(Number(bruto));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > r.maxima) {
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
      void salvarReserva(parsed);
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") aplicar();
    });
    return h(
      "div",
      { class: "av-card", "data-kind": "reserva" },
      h("p", { class: "hub-note", text: reservaTexto(r) }),
      h(
        "div",
        { class: "av-actions contas-reserva-row" },
        fieldRow(t("Reserve for direct requests"), input),
        button(t("Save reserve"), aplicar, "", true),
      ),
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

  function receberReserva(resultado: AskResult<ReservaVisao>) {
    if (!ativa()) return;
    if (resultado.ok && visaoReservaValida(resultado.value)) {
      reserva = resultado.value;
      if (visao) preserveFocusAroundRedraw(lista, desenhar);
    }
  }

  function receber(resultado: AskResult<VisaoContas>) {
    if (!ativa()) return;
    if (!resultado.ok) {
      aviso.show(resultado.error, { force: true });
      // Volta os controles para o que a última resposta boa mostrou (um interruptor já mudou de cara).
      if (visao) preserveFocusAroundRedraw(lista, desenhar);
      return;
    }
    if (!visaoContasValida(resultado.value)) {
      aviso.show(t("Could not load agent accounts right now. Try again."), {
        force: true,
      });
      return;
    }
    aviso.clear();
    visao = resultado.value;
    preserveFocusAroundRedraw(lista, desenhar);
  }

  el.append(sectionHeading(t("Agent accounts"), "av-title"), aviso.el, lista);
  return {
    el,
    reload: () =>
      Promise.all([
        ContasBridge.visao().then(receber),
        ContasBridge.reserva().then(receberReserva),
      ]).then(() => {}),
  };
}
