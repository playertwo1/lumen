/**
 * Mantém uma lista rolável (a conversa do WhatsApp) presa na última mensagem.
 *
 * Rolar uma vez ao montar não basta: a ilha anima a altura com mola, a lista pode
 * ainda não ter tamanho (ou estar escondida) nesse momento, e o conteúdo pode crescer
 * depois (fontes, mídia, anexos, re-renders). Enquanto está presa, toda mudança de
 * tamanho da lista ou do conteúdo volta ao fim; se o usuário rolar para cima, solta
 * e não é puxada de volta até voltar ao fim (ou até uma nova chamada de `stick()`).
 */
export interface BottomPin {
  /** Prende e vai ao fim (ao abrir ou trocar de conversa). */
  stick(): void;
  /** Vai ao fim só se ainda estiver presa (depois de redesenhar as mensagens). */
  follow(): void;
  isStuck(): boolean;
  /** Desliga os observers (a lista foi trocada por outra). */
  destroy(): void;
}

/** Distância do fim, em px, que ainda conta como "no fim". */
const NEAR_END = 24;

export function pinToBottom(el: HTMLElement): BottomPin {
  let stuck = true;
  let lastScrollTop = el.scrollTop;
  let rafId: number | null = null;

  const cancelFrame = () => {
    if (
      rafId != null &&
      typeof globalThis.cancelAnimationFrame === "function"
    ) {
      globalThis.cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const toEnd = () => {
    el.scrollTop = el.scrollHeight;
    lastScrollTop = el.scrollTop;
  };

  const scheduleSettle = () => {
    if (typeof globalThis.requestAnimationFrame !== "function") return;
    cancelFrame();
    rafId = globalThis.requestAnimationFrame(() => {
      rafId = null;
      if (stuck) toEnd();
    });
  };

  el.addEventListener(
    "scroll",
    () => {
      // Escondida ou ainda sem altura (ex.: antes do layout / mola): não solta.
      if (el.clientHeight === 0) return;
      const top = el.scrollTop;
      const gap = el.scrollHeight - top - el.clientHeight;
      if (gap < NEAR_END) {
        stuck = true;
      } else if (top < lastScrollTop) {
        // O usuário rolou para cima: solta e não puxa de volta.
        stuck = false;
        cancelFrame();
      } else if (stuck) {
        // O scrollTop não subiu: o espaço abriu por crescimento de conteúdo ou
        // redução da área visível (mídia, fonte, aviso, mola da ilha). Volta ao fim.
        toEnd();
        return;
      }
      lastScrollTop = top;
    },
    { passive: true },
  );

  // Mídia interna que termina de carregar (`load` não borbulha; precisa de captura).
  el.addEventListener(
    "load",
    () => {
      if (stuck) toEnd();
    },
    true,
  );

  // A lista (mola da ilha, ilha reaparecendo) e seus filhos diretos (texto/mídia/fonte)
  // mudam de altura: volta ao fim se presa.
  const Observer = globalThis.ResizeObserver;
  let resizeObserver: ResizeObserver | null = null;
  if (Observer) {
    resizeObserver = new Observer(() => {
      if (stuck) toEnd();
    });
    resizeObserver.observe(el);
    if (el.children) {
      for (const child of Array.from(el.children)) {
        resizeObserver.observe(child);
      }
    }
  }

  // Filhos adicionados/removidos: acompanha o tamanho dos novos e volta ao fim se presa.
  const Mutation = globalThis.MutationObserver;
  let mutationObserver: MutationObserver | null = null;
  if (Mutation) {
    mutationObserver = new Mutation((records) => {
      if (resizeObserver) {
        for (const record of records) {
          for (const node of Array.from(record.removedNodes)) {
            if (node.nodeType === 1) {
              resizeObserver.unobserve?.(node as Element);
            }
          }
          for (const node of Array.from(record.addedNodes)) {
            if (node.nodeType === 1) {
              resizeObserver.observe(node as Element);
            }
          }
        }
      }
      if (stuck) toEnd();
    });
    mutationObserver.observe(el, { childList: true });
  }

  return {
    stick() {
      stuck = true;
      toEnd();
      scheduleSettle();
    },
    follow() {
      if (stuck) toEnd();
    },
    isStuck: () => stuck,
    destroy() {
      stuck = false;
      cancelFrame();
      resizeObserver?.disconnect?.();
      mutationObserver?.disconnect?.();
    },
  };
}
