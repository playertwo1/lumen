// Helper compartilhado do Hub para painéis inspetores responsivos que viram
// diálogo modal em viewports estreitos (<= 980px por padrão), mantendo
// isolamento com `inert` até `document.body` sem afetar `[data-live-region]`.

import type { Msg } from "../i18n/runtime";
import type { ReleaseTrapOptions } from "../views/a11y-focus";
import { createModalHost } from "../views/a11y-modal";

export const DEFAULT_INSPECTOR_MODAL_MEDIA_QUERY = "(max-width: 980px)";

export interface ResponsiveInspectorModalOptions {
  /** Container do inspetor que recebe semântica de diálogo quando ativo. */
  container: HTMLElement;
  /** Raiz da página no Hub usada como ponto de partida da travessia de ancestrais. */
  pageRoot: HTMLElement;
  /** Elementos base dentro da página que devem ficar `inert` no modo modal. */
  baseInertTargets: readonly (HTMLElement | null | undefined)[];
  /** Rótulo acessível do diálogo modal. */
  label: string | Msg;
  /** Indica se o estado lógico do inspetor está aberto. */
  isOpen: () => boolean;
  /** Resolve o primeiro campo/elemento focável do inspetor. */
  getInitialFocus: () => HTMLElement | null;
  /** Callback acionado ao pressionar Escape com o modal ativo. */
  onEscape: () => void;
  /** Guarda opcional para decidir se o modal deve tratar Escape. */
  shouldHandleEscape?: () => boolean;
  /** Predicado opcional para detectar se um elemento está dentro do inspetor. */
  isInsideInspector?: (el: HTMLElement | null) => boolean;
  /** Media query opcional que define o modo estreito (padrão: `(max-width: 980px)`). */
  mediaQuery?: string;
}

export interface ResponsiveInspectorModalHandle {
  /** Sincroniza ativação/desativação do modal e gerenciamento de foco. */
  sync(focusField: boolean): void;
  /** Indica se o host modal está ativo no momento. */
  isActive(): boolean;
  /** Desativa o host modal diretamente. */
  deactivate(releaseOpts?: ReleaseTrapOptions): void;
  /** Remove o listener de media query e desativa o modal sem restaurar foco. */
  dispose(): void;
}

/**
 * Coleta os alvos `inert` iniciais e sobe pelos ancestrais de `pageRoot` até
 * `document.body`, incluindo todos os irmãos que não possuem `data-live-region`.
 */
export function collectAncestorInertTargets(
  pageRoot: HTMLElement | null | undefined,
  baseInertTargets: readonly (HTMLElement | null | undefined)[] = [],
): HTMLElement[] {
  const targets: HTMLElement[] = [];
  for (const target of baseInertTargets) {
    if (target) targets.push(target);
  }
  let current: HTMLElement | null = pageRoot ?? null;
  while (current?.parentElement) {
    const parent: HTMLElement = current.parentElement;
    for (const child of Array.from(parent.children)) {
      if (child !== current && !child.hasAttribute("data-live-region")) {
        targets.push(child as HTMLElement);
      }
    }
    if (typeof document !== "undefined" && parent === document.body) break;
    current = parent;
  }
  return targets;
}

/**
 * Cria o controlador responsivo de modal para inspetores do Hub sobre
 * `createModalHost`, reagindo a mudanças de viewport e centralizando limpeza.
 */
export function createResponsiveInspectorModal(
  opts: ResponsiveInspectorModalOptions,
): ResponsiveInspectorModalHandle {
  const { container } = opts;
  const isInsideInspector =
    opts.isInsideInspector ??
    ((el: HTMLElement | null): boolean =>
      Boolean(el && container.contains(el)));

  const modalHost = createModalHost({
    container,
    role: "dialog",
    label: opts.label,
    semanticsWhileActive: true,
    getInertTargets: () =>
      collectAncestorInertTargets(opts.pageRoot, opts.baseInertTargets),
    shouldHandleEscape: opts.shouldHandleEscape,
    onEscape: opts.onEscape,
  });

  const mediaQuery = opts.mediaQuery ?? DEFAULT_INSPECTOR_MODAL_MEDIA_QUERY;
  const narrowQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(mediaQuery)
      : null;
  let isNarrow = Boolean(narrowQuery?.matches);
  let disposed = false;

  function sync(focusField: boolean): void {
    const open = !container.hidden && opts.isOpen();
    const firstField = open ? (opts.getInitialFocus() ?? null) : null;

    if (open && isNarrow) {
      if (!modalHost.isActive()) {
        const activeEl =
          typeof document !== "undefined"
            ? (document.activeElement as HTMLElement | null)
            : null;
        const initialFocus = focusField
          ? firstField
          : isInsideInspector(activeEl)
            ? activeEl
            : firstField;
        modalHost.activate({ initialFocus });
      } else if (focusField) {
        firstField?.focus();
      }
      return;
    }

    if (modalHost.isActive()) {
      modalHost.deactivate({ restoreFocus: false });
    }
    if (open && focusField) {
      firstField?.focus();
    }
  }

  const onNarrowChange = (e: MediaQueryListEvent) => {
    if (disposed) return;
    isNarrow = Boolean(e.matches);
    sync(false);
  };
  narrowQuery?.addEventListener?.("change", onNarrowChange);

  return {
    sync,
    isActive: () => modalHost.isActive(),
    deactivate: (releaseOpts?: ReleaseTrapOptions) =>
      modalHost.deactivate(releaseOpts),
    dispose() {
      disposed = true;
      narrowQuery?.removeEventListener?.("change", onNarrowChange);
      modalHost.deactivate({ restoreFocus: false });
    },
  };
}
