// O chat "Mensagem para você mesmo" (J7) nos Ajustes: o que src-tauri/src/chat_proprio/mod.rs informa.
// Só estado e contagens; nenhum texto de conversa, nenhum PIN (só se existe e se está bloqueado).

import { t } from "../i18n/runtime";

/** ChatProprioView em src-tauri/src/chat_proprio/mod.rs. */
export interface ChatProprioView {
  enabled: boolean;
  hasPin: boolean;
  /** 3 PINs errados seguidos: o risco alto pelo WhatsApp fica bloqueado até desbloquear aqui. */
  locked: boolean;
  /** O WhatsApp pessoal está ligado e conectado. */
  linkReady: boolean;
  /** A ponte recusou a rota de envio para si (precisa da ponte com a J7.1). */
  routeMissing: boolean;
}

export function isValidPin(pin: string): boolean {
  return /^[0-9]{4}$/.test(pin);
}

/** O estado do PIN, em palavras. */
export function pinLine(v: ChatProprioView): string {
  if (!v.hasPin)
    return t(
      "No PIN created: high-risk actions can’t be approved from WhatsApp.",
    );
  if (v.locked)
    return t(
      "PIN created, but high-risk approval from WhatsApp is blocked after 3 wrong PINs.",
    );
  return t("PIN created.");
}

/** O que falta para o chat próprio funcionar, ou vazio. */
export function chatProprioProblem(v: ChatProprioView): string {
  if (!v.enabled) return "";
  if (v.routeMissing)
    return t(
      "The bridge has no send-to-yourself route. Update the bridge and restart it.",
    );
  if (!v.linkReady) return t("Needs the personal WhatsApp connected.");
  return "";
}
