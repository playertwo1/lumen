// Where the island touches the screen, as Rust tells it (`island-dock`): the
// page draws the island as a tab coming out of that edge. The flat sides are the
// ones against the screen; only the corners facing the screen are rounded.

export type DockEdge = "top" | "bottom" | "left" | "right";
export type DockAlong = "start" | "center" | "end";

export interface Dock {
  edge: DockEdge;
  /** Along the edge: start = left (or top), end = right (or bottom). */
  along: DockAlong;
}

export const TOP_DOCK: Dock = { edge: "top", along: "center" };

const EDGES: readonly DockEdge[] = ["top", "bottom", "left", "right"];
const ALONG: readonly DockAlong[] = ["start", "center", "end"];

/** Anything unreadable from Rust is the notch at the top. */
export function readDock(raw: unknown): Dock {
  const d = raw as Partial<Dock> | null | undefined;
  const edge = EDGES.includes(d?.edge as DockEdge)
    ? (d?.edge as DockEdge)
    : "top";
  const along = ALONG.includes(d?.along as DockAlong)
    ? (d?.along as DockAlong)
    : "center";
  return { edge, along };
}

/** The screen sides the island lies against: its edge, and the next one at either end. */
export function touchedSides(dock: Dock): Set<DockEdge> {
  const sides = new Set<DockEdge>([dock.edge]);
  const across = dock.edge === "top" || dock.edge === "bottom";
  if (dock.along === "start") sides.add(across ? "left" : "top");
  if (dock.along === "end") sides.add(across ? "right" : "bottom");
  return sides;
}

/** CSS border-radius: a corner against the screen stays square. */
export function dockRadius(dock: Dock, r: number): string {
  const s = touchedSides(dock);
  const corner = (a: DockEdge, b: DockEdge) =>
    s.has(a) || s.has(b) ? "0" : `${r}px`;
  return [
    corner("top", "left"),
    corner("top", "right"),
    corner("bottom", "right"),
    corner("bottom", "left"),
  ].join(" ");
}

/** Top-left of a `w`×`h` island in a `vw`×`vh` window, as the CSS anchors it. */
export function dockOffset(
  dock: Dock,
  vw: number,
  vh: number,
  w: number,
  h: number,
): { x: number; y: number } {
  const place = (along: DockAlong, room: number) =>
    along === "start" ? 0 : along === "end" ? room : room / 2;
  switch (dock.edge) {
    case "bottom":
      return { x: place(dock.along, vw - w), y: vh - h };
    case "left":
      return { x: 0, y: place(dock.along, vh - h) };
    case "right":
      return { x: vw - w, y: place(dock.along, vh - h) };
    default:
      return { x: place(dock.along, vw - w), y: 0 };
  }
}
