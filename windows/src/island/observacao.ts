// AP03: o indicador da observação supervisionada na ilha. Aparece enquanto a sessão está
// observando ou pausada, e some quando ela termina. O clique (ou Enter/Espaço, pelo botão nativo)
// encerra a sessão, e com ela toda leitura contextual. A ilha só recebe a situação e desde quando:
// nenhum app, janela ou texto lido passa por aqui.

import { h } from "../views/dom";
import { t, tl } from "../i18n/i18n";

export type SituacaoObservacao = "observando" | "pausada" | "encerrada";

export interface VisaoObservacao {
  situacao: SituacaoObservacao;
  /** Instante (ms) em que a situação atual começou. */
  desdeMs: number;
}

/** O indicador só aparece com a sessão aberta (observando ou pausada). */
export function observacaoVisivel(visao: VisaoObservacao | null): boolean {
  return visao != null && visao.situacao !== "encerrada";
}

function mostrar(el: HTMLElement, on: boolean) {
  if (on) el.removeAttribute("hidden");
  else el.setAttribute("hidden", "");
}

/** Hora local "HH:MM" de um instante. */
export function horaObservacao(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export interface IndicadorObservacao {
  el: HTMLElement;
  /** Mostra ou esconde conforme a visão; `null` (sem Tauri ou sem resposta) esconde. */
  atualizar(visao: VisaoObservacao | null): void;
}

/**
 * Monta o botão do indicador. `encerrar` é chamado no clique; o botão é nativo, então também
 * responde ao teclado, e tem nome (aria-label) e dica (title).
 */
export function montarIndicadorObservacao(
  encerrar: () => void,
): IndicadorObservacao {
  const dot = h("span", { class: "dot", "aria-hidden": "true" });
  const rotuloObservando = h(
    "span",
    { class: "rotulo rotulo-observando" },
    tl("Observing"),
  );
  const rotuloPausada = h(
    "span",
    { class: "rotulo rotulo-pausada" },
    tl("Observation paused"),
  );
  const stopIcon = h("span", {
    class: "observacao-stop-icon",
    "aria-hidden": "true",
  });
  const el = h(
    "button",
    {
      id: "observacao-indicator",
      type: "button",
      "aria-label": tl("Stop observing"),
      hidden: true,
      onmousedown: (e) => {
        (e as MouseEvent).stopPropagation();
      },
      onclick: (e) => {
        (e as MouseEvent).stopPropagation();
        encerrar();
      },
    },
    dot,
    rotuloObservando,
    rotuloPausada,
    stopIcon,
  );

  return {
    el,
    atualizar(visao) {
      const visivel = observacaoVisivel(visao);
      if (!visivel || !visao) {
        el.setAttribute("hidden", "");
        el.removeAttribute("data-situacao");
        return;
      }
      const pausada = visao.situacao === "pausada";
      el.removeAttribute("hidden");
      el.setAttribute("data-situacao", visao.situacao);
      mostrar(rotuloObservando, !pausada);
      mostrar(rotuloPausada, pausada);
      const hora = horaObservacao(visao.desdeMs);
      const desde = pausada
        ? t("Observation paused since {time}", { time: hora })
        : t("Observing since {time}", { time: hora });
      el.setAttribute(
        "title",
        `${desde}. ${t("Ends the observation. Nothing else is read from the window.")}`,
      );
    },
  };
}
