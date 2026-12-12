// Os avisos do Windows (src-tauri/src/avisos_windows) → a página. Um aviso novo passa pelo portão de
// atenção (island/atencao.ts): livre, a pílula acende com o nome do app (nunca o texto do aviso), o Mochi
// sorri e o som "pop" toca, uma vez por rajada; calada a ilha (tela bloqueada, apresentação, tela cheia,
// "não perturbe"), o aviso espera na fila e vira o resumo "Enquanto você estava fora". A pílula volta
// a ficar quieta um minuto depois.

import { Bridge, onEvent } from "../core/bridge";
import {
  AVISOS_WINDOWS_ID,
  AvisosWindows,
  conversaDoAviso,
  type AvisoWindows,
  type AvisosIslandView,
  type AvisosPillEvent,
} from "../core/avisos-windows";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import { portao, type AtencaoHost } from "./atencao";

const RESET_AFTER_MS = 60_000;
let resetTimer: number | null = null;

function task() {
  return State.tasks.find((x) => x.id === AVISOS_WINDOWS_ID);
}

export function registerAvisosWindowsHandlers(island: AtencaoHost) {
  void onEvent<AvisosIslandView>("avisos-windows", applyAvisos);
  void onEvent<AvisosPillEvent>(
    "avisos-windows-pill",
    (e) => void handleNotice(island, e),
  );
  void Bridge.avisosWindowsIsland().then((view) => {
    if (view) applyAvisos(view);
  });
}

/** Um relato do Rust: o cartão se redesenha. */
export function applyAvisos(view: AvisosIslandView) {
  AvisosWindows.view = view;
  if (!view.enabled) {
    AvisosWindows.resumo = null;
    const t = task();
    if (t && t.state === "finished") {
      t.state = "idle";
      t.steps = [];
      t.stepIndex = 0;
      t.pillBadge = null;
    }
  }
  State.notify();
}

export async function handleNotice(island: AtencaoHost, e: AvisosPillEvent) {
  if (e.kind !== "notice" || !task() || State.paused) return;
  const n = e.notice;
  const decisao = await portao(
    { fonte: "windows", app: n.appName, conversa: conversaDoAviso(n) },
    () => light(island, n, true),
  );
  if (decisao === "mostrar") light(island, n, true);
  else if (decisao === "absorvido") light(island, n, false);
}

/** A pílula acende com o nome do app. `loud`: a ilha aparece, o Mochi sorri e o som toca. */
export function light(island: AtencaoHost, n: AvisoWindows, loud: boolean) {
  const t = task();
  if (!t || State.paused) return;
  t.state = "finished";
  t.steps = [n.appName];
  t.stepIndex = 0;
  if (State.focusId !== AVISOS_WINDOWS_ID) t.pillBadge = "finished";
  if (loud) {
    island.emote("happy");
    Sound.play("pop");
    island.reveal();
  }
  if (resetTimer != null) window.clearTimeout(resetTimer);
  resetTimer = window.setTimeout(() => {
    resetTimer = null;
    const x = task();
    if (!x || x.state !== "finished") return;
    x.state = "idle";
    x.steps = [];
    x.stepIndex = 0;
    if (x.pillBadge === "finished") x.pillBadge = null;
    State.notify();
  }, RESET_AFTER_MS);
  State.notify();
}
