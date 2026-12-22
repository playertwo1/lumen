// Onde fica o menu "⋯" da ilha e quanta janela ele precisa. Puro (sem DOM), para testar no Node.
//
// A janela da ilha tem altura fixa (PANEL_H) e só aceita clique dentro do retângulo da ilha (ver
// island.rs, IslandRect). Um menu que passa desse retângulo ou da janela perde os itens de baixo.
// Então, com o menu aberto, a janela cresce por `room` px (Rust: set_island_menu_room) e o menu cabe
// inteiro nela. Em borda de baixo, ou em borda lateral com a ilha encostada no fim, o menu abre para
// cima. `maxHeight` só corta (com rolagem) se o teto de crescimento não bastar.

import { type Dock, dockOffset } from "./dock";

/** Onde o menu começa, em coordenadas da ilha: logo abaixo do cabeçalho (34 px) e um pouco de folga. */
export const MENU_TOP = 40;
/** Folga entre o menu e a ilha quando ele abre para cima. */
export const MENU_GAP = 6;
/** Quanto a janela pode crescer para o menu, em px lógicos (o mesmo teto do Rust). */
export const MENU_ROOM_MAX = 480;

export interface MenuFitInput {
  dock: Dock;
  /** A ilha, no tamanho que ela tem agora (px lógicos). */
  island: { w: number; h: number };
  /** A altura da janela sem o espaço do menu (PANEL_H). */
  baseH: number;
  /** O tamanho natural do menu. */
  menu: { w: number; h: number };
  /** Limite máximo de crescimento da janela em px lógicos (padrão: MENU_ROOM_MAX). */
  maxRoom?: number;
}

export interface MenuFit {
  /** Quanto a janela cresce, em px lógicos (0 se o menu cabe como está). */
  room: number;
  /** Topo do menu em coordenadas da ilha (negativo quando ele abre para cima). */
  top: number;
  /** Altura máxima do menu com o crescimento dado; menor que a natural só se o teto não bastar. */
  maxHeight: number;
  /** Se o menu abre para cima da ilha. */
  up: boolean;
}

/**
 * Onde o topo da ilha fica numa janela de altura `H`: `y(H) = a * H + b`. `dockOffset` é linear na
 * altura da janela, então a e b saem de duas medidas (a largura não entra no eixo vertical).
 */
function islandTopLine(
  dock: Dock,
  island: { w: number; h: number },
): { a: number; b: number } {
  const y = (H: number) => dockOffset(dock, 0, H, island.w, island.h).y;
  const b = y(0);
  const a = (y(1000) - b) / 1000;
  return { a, b };
}

/** Menor `H >= base` com `a*H + b >= c`, ou `Infinity` se nenhum H serve. */
function smallestHeightAtLeast(
  a: number,
  b: number,
  c: number,
  base: number,
): number {
  if (a <= 0) return b >= c ? base : Infinity;
  return Math.max(base, (c - b) / a);
}

/** Menor `H >= base` com `a*H + b + d <= H`, isto é, `(1 - a) * H >= b + d`, ou `Infinity`. */
function smallestHeightBelow(
  a: number,
  b: number,
  d: number,
  base: number,
): number {
  const need = b + d;
  if (a >= 1) return need <= 0 ? base : Infinity;
  return Math.max(base, need / (1 - a));
}

/**
 * Onde o menu cai e quanto a janela cresce para ele caber. Para baixo: o menu começa em `MENU_TOP` e
 * termina dentro da janela. Para cima: termina `MENU_GAP` acima da ilha e começa dentro da janela.
 * Escolhe o lado que pede menos crescimento (para baixo no empate).
 */
export function menuFit(i: MenuFitInput): MenuFit {
  const { a, b } = islandTopLine(i.dock, i.island);
  const h = i.menu.h;
  const maxRoom = Math.max(0, i.maxRoom ?? MENU_ROOM_MAX);
  const maxH = i.baseH + maxRoom;

  // Para baixo: y(H) + MENU_TOP + h <= H.
  const downH = smallestHeightBelow(a, b, MENU_TOP + h, i.baseH);
  // Para cima: y(H) - MENU_GAP - h >= 0.
  const upH = smallestHeightAtLeast(a, b, MENU_GAP + h, i.baseH);

  let up: boolean;
  let room: number;
  if (Math.min(downH, upH) <= maxH) {
    up = upH < downH;
    const needH = up ? upH : downH;
    room = Math.min(maxRoom, Math.max(0, Math.ceil(needH - i.baseH)));
  } else {
    const downSpace = Math.max(0, maxH - (a * maxH + b + MENU_TOP));
    const upSpace = Math.max(0, a * maxH + b - MENU_GAP);
    up = upSpace > downSpace;
    room = maxRoom;
  }

  const H = i.baseH + room;
  const maxHeight = Math.max(
    0,
    up ? a * H + b - MENU_GAP : H - (a * H + b + MENU_TOP),
  );
  const shown = Math.min(h, maxHeight);
  return {
    room,
    top: up ? -(MENU_GAP + shown) : MENU_TOP,
    maxHeight,
    up,
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A área que aceita clique: a ilha e o menu, juntos num só retângulo (Rust só testa um). */
export function clickArea(island: Rect, menu: Rect): Rect {
  const x0 = Math.min(island.x, menu.x);
  const y0 = Math.min(island.y, menu.y);
  const x1 = Math.max(island.x + island.w, menu.x + menu.w);
  const y1 = Math.max(island.y + island.h, menu.y + menu.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Inclui um retângulo auxiliar visível (ex.: indicador de observação) na área de clique. */
export function clickAreaWith(
  base: Rect,
  extra: Rect | null | undefined,
): Rect {
  if (!extra || extra.w <= 0 || extra.h <= 0) return base;
  return clickArea(base, extra);
}

/** Une o retângulo base com todos os retângulos extras visíveis (como pílulas de status). */
export function unionClickBoxes(base: Rect, extras: readonly Rect[]): Rect {
  let box = base;
  for (const extra of extras) {
    box = clickAreaWith(box, extra);
  }
  return box;
}

export interface OverlayFitInput {
  dock: Dock;
  /** Retângulo atual da ilha em coordenadas da janela (px lógicos). */
  island: { x: number; y: number; w: number; h: number };
  /** Altura base da janela da ilha fora do Painel grande (PANEL_H). */
  baseH: number;
  /** Quando o Painel grande está aberto, a janela já tem altura própria e ignora menu_room(). */
  windowBig: boolean;
  /** Altura atual da viewport (window.innerHeight). */
  viewportH: number;
  /** Posição horizontal relativa à ilha e dimensões naturais do overlay ativo. */
  overlay: { offsetLeft: number; w: number; h: number };
}

export interface OverlayFitResult {
  fit: MenuFit;
  /** Espaço extra pedido ao Rust (sempre 0 no Painel grande). */
  room: number;
  /** Área combinada de clique da ilha + overlay ativo. */
  box: { x: number; y: number; w: number; h: number };
}

/**
 * Calcula encaixe, espaço de janela e retângulo de clique para o overlay ativo da ilha
 * (menu "⋯" do cabeçalho ou popover de ações do companheiro).
 */
export function fitOverlay(i: OverlayFitInput): OverlayFitResult {
  const baseH = i.windowBig
    ? i.viewportH > 0
      ? i.viewportH
      : Math.max(i.baseH, i.island.h)
    : i.baseH;
  const fit = menuFit({
    dock: i.dock,
    island: { w: i.island.w, h: i.island.h },
    baseH,
    maxRoom: i.windowBig ? 0 : MENU_ROOM_MAX,
    menu: { w: i.overlay.w, h: i.overlay.h },
  });
  const room = i.windowBig ? 0 : fit.room;
  const shown = Math.min(i.overlay.h, fit.maxHeight);
  const overlay = {
    x: i.island.x + i.overlay.offsetLeft,
    y: i.island.y + fit.top,
    w: i.overlay.w,
    h: shown,
  };
  return {
    fit,
    room,
    box: clickArea(i.island, overlay),
  };
}

export interface IslandPinSources {
  holdingOpen: boolean;
  painelPinned: boolean;
  companionPopoverOpen: boolean;
  userPinned: boolean;
  hasPendingApproval: boolean;
}

/** Reconcilia todas as fontes que mantêm a ilha fixada aberta. */
export function shouldPinIsland(s: IslandPinSources): boolean {
  return (
    s.holdingOpen ||
    s.painelPinned ||
    s.companionPopoverOpen ||
    s.userPinned ||
    s.hasPendingApproval
  );
}

/** Decide se fechar um overlay deve devolver o foco da janela ao sistema. */
export function shouldReleaseOverlayFocus(
  mode: string,
  isTypingView: boolean,
  hasOpenOverlay: boolean,
): boolean {
  return !hasOpenOverlay && mode === "expanded" && !isTypingView;
}
