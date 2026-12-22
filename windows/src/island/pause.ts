// Sincroniza State.paused com o controlador Rust na abertura da ilha e a cada transição.
// O ouvinte `mochi-paused` é registrado antes da consulta inicial (`proativo_silencio_estado`)
// para não perder nenhuma transição durante a partida.

import { SilencioBridge } from "../core/avisos";
import { onEvent } from "../core/bridge";
import { State } from "../core/state";

/**
 * Registra o ouvinte `mochi-paused` e hidrata `State.paused` com o estado atual do backend.
 * Se um evento `mochi-paused` chegar enquanto a consulta inicial ainda está em voo, o evento
 * mais recente prevalece.
 */
export async function registerPauseSync(): Promise<() => void> {
  let sawEvent = false;
  const unlisten = await onEvent<boolean>("mochi-paused", (on) => {
    sawEvent = true;
    State.applyPaused(Boolean(on));
  });
  const estado = await SilencioBridge.estado();
  if (!sawEvent && estado.ok) {
    State.applyPaused(estado.value.pausaGlobal);
  }
  return unlisten;
}
