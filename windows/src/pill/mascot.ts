// Original pixel art, drawn for Lúmen. No Arara Voice assets are used.
export const pillMascots = [
  ["none", "Sem mascote"],
  ["caninde", "Canindé"],
  ["azul", "Azul"],
  ["vermelha", "Vermelha"],
  ["de_lear", "De-lear"],
  ["maracana", "Maracanã"],
] as const;

export type PillMascot = (typeof pillMascots)[number][0];
type Bird = Exclude<PillMascot, "none">;
type Plumage = {
  head: string;
  wing: string;
  belly: string;
  crest: string;
  face: string;
};
const plumage: Record<Bird, Plumage> = {
  caninde: {
    head: "#1fa9ec",
    wing: "#3bc9ff",
    belly: "#ffca4c",
    crest: "#52bf59",
    face: "#fef3dc",
  },
  azul: {
    head: "#436bfa",
    wing: "#648fff",
    belly: "#243fb3",
    crest: "#759cfe",
    face: "#ffd73f",
  },
  vermelha: {
    head: "#ea433d",
    wing: "#ff9c3b",
    belly: "#f4504d",
    crest: "#fd7060",
    face: "#ffe7cd",
  },
  de_lear: {
    head: "#435ec9",
    wing: "#485bfa",
    belly: "#6479ce",
    crest: "#8493e7",
    face: "#eebe38",
  },
  maracana: {
    head: "#37a75b",
    wing: "#73d56c",
    belly: "#579d49",
    crest: "#3eabd3",
    face: "#f1e7bd",
  },
};

export function knownPillMascot(value: unknown): PillMascot {
  return pillMascots.find(([id]) => id === value)?.[0] ?? "none";
}

const NS = "http://www.w3.org/2000/svg";
export function drawPillMascot(value: unknown): HTMLElement | null {
  const name = knownPillMascot(value);
  if (name === "none") return null;
  const c = plumage[name];
  const sprite = document.createElement("span");
  sprite.className = "pill-mascot";
  sprite.setAttribute("aria-hidden", "true");
  sprite.dataset.mascot = name;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("focusable", "false");
  const shape = (d: string, fill: string, moving = false) => {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", fill);
    if (moving) path.setAttribute("class", "pill-mascot-wing");
    svg.append(path);
  };
  shape("M5 3h7v1h2v2h2v4h-2v2h-1v2h-1v3H8v-2H5v-2H4v-2H3V6h1V4h1z", "#141922");
  shape("M6 4h6v1h2v5h-2v3h-2v3H9v-2H6v-2H5V6h1z", c.head);
  shape("M8 9h4v3h-1v2H8z", c.belly);
  shape("M6 4h5v1H6z", c.crest);
  shape("M10 5h3v4h-3z", c.face);
  shape("M11 6h1v1h-1zM13 7h2v2h-1v1h-1z", "#1d2432");
  shape("M5 8h4v2H8v2H6v1H5z", c.wing, true);
  shape("M7 14h2v1H7zM11 13h2v1h-2z", "#e8ad57");
  sprite.append(svg);
  return sprite;
}

export function listeningMascot(
  value: unknown,
  phase: string,
  edge: string,
): HTMLElement | null {
  return edge !== "hidden" && (phase === "listening" || phase === "locked")
    ? drawPillMascot(value)
    : null;
}
