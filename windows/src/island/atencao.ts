// O portão de atenção da ilha: o caminho único por onde os avisos novos (do Windows, WhatsApp e e-mail)
// passam antes de aparecer. Com a tela bloqueada, numa apresentação, num app em tela cheia ou com o "não
// perturbe" do Windows, o aviso espera numa fila (core/atencao.ts); quando o dono volta, sai um resumo só.
//
// Sem laço: o Rust avisa quando a tela bloqueia ou desbloqueia (evento "quiet-lock"), e o estado do
// Windows é perguntado só quando chega um aviso e, enquanto houver fila, a cada 15 s por um timer que
// morre quando a fila esvazia. Com a ilha escondida e nada na fila, nada roda.

import { Bridge, onEvent } from "../core/bridge";
import {
  FilaAtencao,
  resumoTitulo,
  grupoLinha,
  silencioDe,
  type Decisao,
  type FonteAtencao,
  type Silencio,
} from "../core/atencao";
import { AVISOS_WINDOWS_ID, AvisosWindows } from "../core/avisos-windows";
import type { IslandViewName } from "../core/layout";
import { State } from "../core/state";
import { lightPillTask, type PillAlertHost } from "./pill-alert";

export type AtencaoHost = PillAlertHost & {
  /** Desbloqueou: os personagens voltam a se mover (island.ts). */
  ensureRunning?(): void;
};

const RECHECA_MS = 15_000;

const fila = new FilaAtencao<() => void>();
let bloqueada = false;
let timer: number | null = null;
let host: AtencaoHost | null = null;
let aoLiberarSilencio: (() => void) | null = null;

export function registerAtencaoHandlers(
  island: AtencaoHost,
  onQuietReleased?: () => void,
) {
  host = island;
  aoLiberarSilencio = onQuietReleased ?? null;
  void onEvent<boolean>("quiet-lock", (locked) => {
    bloqueada = locked;
    if (!locked) {
      island.ensureRunning?.();
      void aoDesbloquear();
    }
  });
}

/** Se o último evento `quiet-lock` reportou a tela bloqueada. */
export function estaBloqueada(): boolean {
  return bloqueada;
}

/** Limpa fila e estado pendente (usado em testes). */
export function limparFilaAtencao() {
  fila.limpar();
  bloqueada = false;
  if (timer != null && typeof window !== "undefined") {
    window.clearTimeout(timer);
  }
  timer = null;
}

async function aoDesbloquear() {
  if (!fila.vazia) {
    await verificar();
    return;
  }
  if ((await silencioAgora()) === null) {
    aoLiberarSilencio?.();
  }
}

/** O estado de agora: o bloqueio que o Rust anunciou e o que o Windows diz neste instante. */
export async function silencioAgora(): Promise<Silencio> {
  const estado = await Bridge.quietState();
  return silencioDe({
    locked: bloqueada || (estado?.locked ?? false),
    busy: estado?.busy ?? null,
  });
}

/** Se a ilha está livre para abrir um cartão proativo sem interromper o dono. */
export function ilhaQuieta(quietViews: ReadonlySet<IslandViewName>): boolean {
  if (State.paused || State.pendingApproval) return false;
  return State.mode !== "expanded" || quietViews.has(State.view);
}

/** O estado de foco do Windows (tela bloqueada, tela cheia, apresentação ou "não perturbe"). */
export async function emSilencioOs(): Promise<boolean> {
  try {
    return (await silencioAgora()) !== null;
  } catch {
    return false;
  }
}

export interface SilencioProativoOptions {
  /** Se `true`, resposta `null` do bridge conta como silêncio (fail-closed). */
  failClosedOnNull?: boolean;
  /** Chamado apenas quando `Bridge.proativoEmSilencio()` devolve explicitamente `true`. */
  onSilent?: () => void;
}

/**
 * O silêncio programado do dono (horário de silêncio proativo): falha fechado em caso de erro.
 * Por padrão trata `null` como não silencioso; passe `failClosedOnNull: true` para falhar fechado em `null`.
 */
export async function emSilencioProativo(
  options?: SilencioProativoOptions,
): Promise<boolean> {
  try {
    const emSilencio = await Bridge.proativoEmSilencio();
    if (emSilencio === true) {
      options?.onSilent?.();
      return true;
    }
    return options?.failClosedOnNull ? emSilencio !== false : false;
  } catch {
    return true;
  }
}

export interface InfoAtencao {
  fonte: FonteAtencao;
  app: string;
  conversa: string;
}

/**
 * Um aviso novo. Devolve o que fazer agora: "mostrar" (a ilha pode aparecer), "absorvido" (já apareceu há
 * pouco: só entra na lista) ou "fila" (calada: `repetir` roda quando o dono voltar, ou vira o resumo).
 * `limitar: false` deixa o ritmo das aparições com quem já o controla (WhatsApp, e-mail).
 */
export async function portao(
  info: InfoAtencao,
  repetir: () => void,
  limitar = true,
): Promise<Decisao> {
  const silencio = await silencioAgora();
  const agora = Date.now();
  const decisao = fila.oferecer(
    { ...info, quando: agora, carga: repetir },
    silencio,
    agora,
    limitar,
  );
  if (decisao === "fila") agendar();
  return decisao;
}

function agendar() {
  if (timer != null || fila.vazia) return;
  timer = window.setTimeout(() => {
    timer = null;
    void verificar();
  }, RECHECA_MS);
}

/** Calada a ilha ainda? Se não, o que esperava aparece. */
async function verificar() {
  if (fila.vazia) return;
  if ((await silencioAgora()) !== null) {
    agendar();
    return;
  }
  const resumo = fila.liberar(Date.now());
  if (!resumo) return;
  const task = State.tasks.find((x) => x.id === AVISOS_WINDOWS_ID);
  if (resumo.total === 1 || !task) {
    // Sem o cartão dos avisos na ilha, cada origem aparece como aparecia: o último de cada uma.
    for (const item of resumo.ultimos) item.carga();
    aoLiberarSilencio?.();
    return;
  }
  AvisosWindows.resumo = {
    total: resumo.total,
    linhas: resumo.grupos.slice(0, 12).map(grupoLinha),
    aberto: false,
  };
  lightPillTask(task, resumoTitulo(resumo.total), host, {
    announce: !State.paused,
    reveal: !State.paused,
  });
  State.notify();
  aoLiberarSilencio?.();
}
