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
import { Sound } from "../core/sound";
import { State } from "../core/state";
import type { BotEmoteName } from "../core/layout";

export interface AtencaoHost {
  reveal(): void;
  emote(name: BotEmoteName): void;
}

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
    if (!locked) void aoDesbloquear();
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
  task.state = "finished";
  task.steps = [resumoTitulo(resumo.total)];
  task.stepIndex = 0;
  if (State.focusId !== AVISOS_WINDOWS_ID) task.pillBadge = "finished";
  if (!State.paused) {
    host?.emote("happy");
    Sound.play("pop");
    host?.reveal();
  }
  State.notify();
  aoLiberarSilencio?.();
}
