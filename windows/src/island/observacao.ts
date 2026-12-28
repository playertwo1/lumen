// AP03: o indicador da observação supervisionada na ilha. Aparece enquanto a sessão está
// observando ou pausada, e some quando ela termina. O clique (ou Enter/Espaço, pelo botão nativo)
// encerra a sessão, e com ela toda leitura contextual. A ilha só recebe a situação e desde quando:
// nenhum app, janela ou texto lido passa por aqui.

import { userErrorText } from "../core/user-error";
import { h } from "../views/dom";
import { t, tl } from "../i18n/runtime";
import {
  createStatusPill,
  type StatusPillMountOptions,
  type StatusPillUpdateOptions,
} from "./status-pill";

export type SituacaoObservacao = "observando" | "pausada" | "encerrada";

export interface VisaoObservacao {
  situacao: SituacaoObservacao;
  /** Instante (ms) em que a situação atual começou. */
  desdeMs: number;
}

export interface OfertaPautaObservacao {
  ofertaId: string;
  rotulo: string;
  motivo: string;
}

/** Texto conciso para o aviso compacto na ilha: rótulo ("Abrir pauta") + motivo em pt-BR. */
export function textoOfertaPauta(oferta: OfertaPautaObservacao): string {
  const rotulo = oferta.rotulo.trim();
  const motivo = oferta.motivo.trim();
  if (rotulo && motivo) return `${rotulo} · ${motivo}`;
  return rotulo || motivo;
}

/**
 * Revalida o clique na oferta "Abrir pauta" via backend Rust (`observacao::revalidar_clique`).
 * Só abre a agenda do Hub se a validação passar; caso contrário exibe a mensagem pt-BR de cancelamento.
 */
export async function abrirOfertaPauta(
  ofertaId: string,
  deps: {
    revalidar: (id: string) => Promise<void>;
    abrirAgenda: () => Promise<void> | void;
    mostrarErro: (mensagem: string) => void;
  },
): Promise<boolean> {
  try {
    await deps.revalidar(ofertaId);
  } catch (err) {
    // O Rust recusa com um texto pronto em pt-BR; qualquer outra falha é técnica.
    deps.mostrarErro(
      typeof err === "string" && err.trim()
        ? err.trim()
        : userErrorText(err, "Não foi possível abrir a pauta."),
    );
    return false;
  }
  await deps.abrirAgenda();
  return true;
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
  el: HTMLButtonElement;
  /** Mostra ou esconde conforme a visão; `null` (sem Tauri ou sem resposta) esconde. */
  atualizar(
    visao: VisaoObservacao | null,
    opts?: StatusPillUpdateOptions,
  ): void;
}

/**
 * Monta o botão do indicador. `encerrar` é chamado no clique; o botão é nativo, então também
 * responde ao teclado, e tem nome (aria-label) e dica (title).
 */
export function montarIndicadorObservacao(
  encerrar: () => void,
  options?: StatusPillMountOptions,
): IndicadorObservacao {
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
  const pill = createStatusPill<SituacaoObservacao>({
    id: "observacao-indicator",
    initialState: "encerrada",
    children: [rotuloObservando, rotuloPausada],
    onActivate: encerrar,
    resolveFallbackFocus: options?.resolveFallbackFocus,
    onVisibilityChange: options?.onVisibilityChange,
  });

  let anterior: SituacaoObservacao = "encerrada";

  return {
    el: pill.el,
    atualizar(visao, opts) {
      const visivel = observacaoVisivel(visao);
      if (!visivel || !visao) {
        anterior = "encerrada";
        pill.el.removeAttribute("data-situacao");
        pill.update(
          {
            visible: false,
            state: "encerrada",
            announcement: t("Observation ended"),
          },
          opts,
        );
        return;
      }
      const pausada = visao.situacao === "pausada";
      const announcement = pausada
        ? t("Observation paused")
        : anterior === "pausada"
          ? t("Observation resumed")
          : t("Observation started");
      anterior = visao.situacao;

      pill.el.setAttribute("data-situacao", visao.situacao);
      mostrar(rotuloObservando, !pausada);
      mostrar(rotuloPausada, pausada);

      const hora = horaObservacao(visao.desdeMs);
      const desde = pausada
        ? t("Observation paused since {time}", { time: hora })
        : t("Observing since {time}", { time: hora });
      pill.update(
        {
          visible: true,
          state: visao.situacao,
          visibleLabel: pausada ? t("Observation paused") : t("Observing"),
          actionLabel: t("Stop observing"),
          title: `${desde}. ${t("Ends the observation. Nothing else is read from the window.")}`,
          announcement,
        },
        opts,
      );
    },
  };
}
