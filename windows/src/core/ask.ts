// O invoke do Tauri devolvendo `{ ok, value }` ou `{ ok: false, error }`, para as pontes dos módulos
// de `core/`. Fora do aplicativo (navegador puro) devolve o erro de "só no aplicativo".

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { N_, t } from "../i18n/runtime";

export type AskResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/** As mensagens em português puro, escritas direto (sem passar por `t`). */
export async function ask<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<AskResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return {
      ok: false,
      error: typeof err === "string" ? err : "Falha ao falar com o aplicativo.",
    };
  }
}

/** Igual a `ask`, mas as mensagens (inclusive a que o Rust devolve, já em inglês) passam por `t`. */
export async function askT<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<AskResult<T>> {
  if (!IS_TAURI) return { ok: false, error: t("Available only in the app.") };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return {
      ok: false,
      error: t(typeof err === "string" ? err : N_("Could not reach the app.")),
    };
  }
}
