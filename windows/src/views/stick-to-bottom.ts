/**
 * Mantém uma lista rolável (a conversa do WhatsApp) presa na última mensagem.
 *
 * Rolar uma vez ao montar não basta: a ilha anima a altura com mola e a lista pode
 * ainda não ter tamanho (ou estar escondida) nesse momento, então o fim escapa e a
 * lista para no meio. Enquanto está presa, toda mudança de tamanho volta ao fim; se o
 * usuário rolar para cima, solta e não é puxada de volta até voltar ao fim.
 */
export interface BottomPin {
  /** Prende e vai ao fim (ao abrir uma conversa). */
  stick(): void;
  /** Vai ao fim só se ainda estiver presa (depois de redesenhar as mensagens). */
  follow(): void;
  isStuck(): boolean;
}

/** Distância do fim, em px, que ainda conta como "no fim". */
const NEAR_END = 24;

export function pinToBottom(el: HTMLElement): BottomPin {
  let stuck = true;
  const toEnd = () => {
    el.scrollTop = el.scrollHeight;
  };
  el.addEventListener(
    "scroll",
    () => {
      stuck = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END;
    },
    { passive: true },
  );
  // A lista muda de altura (mola da ilha, ilha reaparecendo): volta ao fim se presa.
  const Observer = globalThis.ResizeObserver;
  if (Observer)
    new Observer(() => {
      if (stuck) toEnd();
    }).observe(el);
  return {
    stick() {
      stuck = true;
      toEnd();
    },
    follow() {
      if (stuck) toEnd();
    },
    isStuck: () => stuck,
  };
}
