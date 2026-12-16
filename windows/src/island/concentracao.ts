// AP05: a concentração pela ilha. O item "Concentração 1 h" do menu "⋯" liga a concentração por 1 h,
// ou encerra a que está em curso, e um indicador discreto na ilha mostra "Concentração até HH:MM"
// com clique para encerrar. Quem decide e grava é o Rust (proativo_silencio_definir); aqui só se
// guarda a última leitura, se avisa quem mostra e se acorda quando o prazo vence (um timer só, que
// não roda com a ilha escondida nem com o prazo fora). Texto e regras de concentração são os do Hub
// (core/avisos.ts), para não duplicar.

import {
  concentracaoAtiva,
  type EstadoSilencio,
  horaMinuto,
  type PedidoSilencio,
  SilencioBridge,
} from "../core/avisos";
import { announce } from "../core/live-region";
import { onEvent } from "../core/bridge";
import { t } from "../i18n/i18n";
import { h } from "../views/dom";

/** Duração do atalho do menu: uma hora. */
export const CONCENTRACAO_UMA_HORA_MS = 60 * 60_000;

const SEM_SILENCIO: EstadoSilencio = {
  concentracaoAteMs: null,
  privado: false,
  pausaGlobal: false,
  horarioInicioMin: null,
  horarioFimMin: null,
  retidos: 0,
};

/**
 * O pedido que o item do menu manda: com concentração em curso, encerra (`ateMs` nulo); sem ela,
 * liga por uma hora a partir de agora. Um prazo já vencido conta como sem concentração.
 */
export function pedidoDeConcentracao(
  estado: EstadoSilencio | null,
  agoraMs: number,
): PedidoSilencio {
  if (concentracaoAtiva(estado ?? SEM_SILENCIO, agoraMs))
    return { modo: "concentracao", ateMs: null };
  return { modo: "concentracao", ateMs: agoraMs + CONCENTRACAO_UMA_HORA_MS };
}

/** O rótulo do item do menu: "Concentração 1 h", ou "Encerrar concentração (até HH:MM)" com ela ligada. */
export function rotuloDoItemConcentracao(
  estado: EstadoSilencio | null,
  agoraMs: number,
): string {
  const e = estado ?? SEM_SILENCIO;
  if (concentracaoAtiva(e, agoraMs))
    return t("End focus until {time}", {
      time: horaMinuto(e.concentracaoAteMs ?? agoraMs),
    });
  return t("Focus for 1 h");
}

type Ouvinte = (estado: EstadoSilencio | null) => void;

let lido: EstadoSilencio | null = null;
let vence: ReturnType<typeof setTimeout> | null = null;
const ouvintes = new Set<Ouvinte>();

/** Quem mostra a concentração (o item do menu e o indicador) recebe a leitura agora e a cada troca. */
export function assinarConcentracao(ouvinte: Ouvinte): () => void {
  ouvintes.add(ouvinte);
  ouvinte(lido);
  return () => {
    ouvintes.delete(ouvinte);
  };
}

function avisar() {
  for (const ouvinte of [...ouvintes]) ouvinte(lido);
}

/** Guarda a leitura e agenda um aviso para o instante em que o prazo vence, se ainda houver prazo. */
function guardar(estado: EstadoSilencio) {
  lido = estado;
  if (vence !== null) clearTimeout(vence);
  vence = null;
  const agora = Date.now();
  const ate = estado.concentracaoAteMs;
  if (ate === null || ate <= agora) {
    avisar();
    return;
  }
  const agendado = setTimeout(
    () => {
      vence = null;
      avisar();
    },
    ate - agora + 50,
  );
  // Um prazo longo não pode segurar o processo (testes); no navegador não há unref e isto não faz nada.
  (agendado as unknown as { unref?: () => void }).unref?.();
  vence = agendado;
  avisar();
}

/** Lê o silêncio do Rust. Sem resposta, mantém a última leitura. */
export async function lerConcentracao(): Promise<void> {
  const res = await SilencioBridge.estado();
  if (res.ok) guardar(res.value);
}

/** Pede a troca e guarda o estado que o Rust devolve; um erro aparece para leitores de tela. */
async function pedir(pedido: PedidoSilencio): Promise<void> {
  const res = await SilencioBridge.definir(pedido);
  if (res.ok) {
    guardar(res.value);
    return;
  }
  announce(res.error);
  await lerConcentracao();
}

/** O item do menu: liga por uma hora ou encerra, conforme a leitura atual. */
export function alternarConcentracao(): Promise<void> {
  return pedir(pedidoDeConcentracao(lido, Date.now()));
}

/** O clique do indicador: encerra a concentração. */
export function encerrarConcentracao(): Promise<void> {
  return pedir({ modo: "concentracao", ateMs: null });
}

/** Lê ao abrir a ilha e acompanha as trocas feitas no Hub ou aqui (o Rust avisa cada mudança). */
export async function iniciarConcentracao(): Promise<void> {
  await lerConcentracao();
  await onEvent("proativo-silencio-changed", () => {
    void lerConcentracao();
  });
}

/** Mostra ou esconde o indicador conforme o prazo da leitura, e diz a hora de término. */
function desenhar(
  el: HTMLElement,
  rotulo: HTMLElement,
  estado: EstadoSilencio | null,
) {
  const agora = Date.now();
  if (estado === null || !concentracaoAtiva(estado, agora)) {
    el.setAttribute("hidden", "");
    el.removeAttribute("title");
    el.removeAttribute("aria-label");
    return;
  }
  const visivel = t("Focus until {time}", {
    time: horaMinuto(estado.concentracaoAteMs ?? agora),
  });
  rotulo.textContent = visivel;
  el.removeAttribute("hidden");
  el.setAttribute("aria-label", `${visivel}. ${t("End focus")}`);
  el.setAttribute("title", t("End focus"));
}

/**
 * O indicador da concentração na ilha. Começa escondido; aparece com a concentração em curso e some
 * quando ela termina ou se encerra. O clique (ou Enter/Espaço, pelo botão nativo) a encerra.
 */
export function montarIndicadorConcentracao(): HTMLElement {
  const dot = h("span", { class: "dot", "aria-hidden": "true" });
  const rotulo = h("span", { class: "rotulo" });
  const el = h(
    "button",
    {
      id: "concentracao-indicator",
      type: "button",
      hidden: true,
      onmousedown: (e) => {
        (e as MouseEvent).stopPropagation();
      },
      onclick: (e) => {
        (e as MouseEvent).stopPropagation();
        void encerrarConcentracao();
      },
    },
    dot,
    rotulo,
  );
  assinarConcentracao((estado) => desenhar(el, rotulo, estado));
  return el;
}
