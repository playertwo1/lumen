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
import { t } from "../i18n/runtime";
import {
  createStatusPill,
  type StatusPillController,
  type StatusPillMountOptions,
} from "./status-pill";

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
type EstadoConcentracao = "active" | "inactive";

let lido: EstadoSilencio | null = null;
let vence: ReturnType<typeof setTimeout> | null = null;
let estadoAnunciado: EstadoConcentracao = "inactive";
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

/**
 * Emite um único anúncio polido (role="status") a cada transição semântica da concentração,
 * evitando duplicatas entre o menu `itemFoco`, o indicador `#concentracao-indicator` e o evento
 * `proativo-silencio-changed`.
 */
function anunciarTransicaoConcentracao(
  estado: EstadoSilencio | null,
  opts?: { silent?: boolean; expirado?: boolean },
) {
  const agora = Date.now();
  const proximo: EstadoConcentracao =
    estado !== null && concentracaoAtiva(estado, agora) ? "active" : "inactive";
  const anterior = estadoAnunciado;
  estadoAnunciado = proximo;

  if (opts?.silent || proximo === anterior) return;

  if (proximo === "active") {
    announce(
      t("Focus until {time}", {
        time: horaMinuto(estado?.concentracaoAteMs ?? agora),
      }),
      { politeness: "polite" },
    );
  } else {
    announce(opts?.expirado ? t("Focus time ended") : t("Focus ended"), {
      politeness: "polite",
    });
  }
}

/** Guarda a leitura e agenda um aviso para o instante em que o prazo vence, se ainda houver prazo. */
function guardar(estado: EstadoSilencio, opts?: { silent?: boolean }) {
  lido = estado;
  if (vence !== null) clearTimeout(vence);
  vence = null;
  anunciarTransicaoConcentracao(estado, { silent: opts?.silent });
  const agora = Date.now();
  const ate = estado.concentracaoAteMs;
  if (ate === null || ate <= agora) {
    avisar();
    return;
  }
  const agendado = setTimeout(
    () => {
      vence = null;
      anunciarTransicaoConcentracao(lido, { expirado: true });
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
export async function lerConcentracao(opts?: {
  silent?: boolean;
}): Promise<void> {
  const res = await SilencioBridge.estado();
  if (res.ok) guardar(res.value, opts);
}

/** Pede a troca e guarda o estado que o Rust devolve; um erro aparece para leitores de tela. */
async function pedir(pedido: PedidoSilencio): Promise<void> {
  const res = await SilencioBridge.definir(pedido);
  if (res.ok) {
    guardar(res.value);
    return;
  }
  announce(res.error, { politeness: "assertive" });
  await lerConcentracao({ silent: true });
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
  await lerConcentracao({ silent: true });
  await onEvent("proativo-silencio-changed", () => {
    void lerConcentracao();
  });
}

/** Mostra ou esconde o indicador conforme o prazo da leitura, e diz a hora de término. */
function desenhar(
  pill: StatusPillController<EstadoConcentracao>,
  estado: EstadoSilencio | null,
) {
  const agora = Date.now();
  if (estado === null || !concentracaoAtiva(estado, agora)) {
    pill.update({ visible: false, state: "inactive" }, { silent: true });
    return;
  }
  const visivel = t("Focus until {time}", {
    time: horaMinuto(estado.concentracaoAteMs ?? agora),
  });
  pill.update(
    {
      visible: true,
      state: "active",
      visibleLabel: visivel,
      actionLabel: t("End focus"),
      title: t("End focus"),
    },
    { silent: true },
  );
}

/**
 * O indicador da concentração na ilha. Começa escondido; aparece com a concentração em curso e some
 * quando ela termina ou se encerra. O clique (ou Enter/Espaço, pelo botão nativo) a encerra.
 */
export function montarIndicadorConcentracao(
  options?: StatusPillMountOptions,
): HTMLButtonElement {
  const pill = createStatusPill<EstadoConcentracao>({
    id: "concentracao-indicator",
    initialState: "inactive",
    onActivate: () => {
      void encerrarConcentracao();
    },
    resolveFallbackFocus: options?.resolveFallbackFocus,
    onVisibilityChange: options?.onVisibilityChange,
  });
  assinarConcentracao((estado) => desenhar(pill, estado));
  return pill.el;
}
