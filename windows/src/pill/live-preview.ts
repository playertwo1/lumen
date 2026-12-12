import type { PillState } from "../core/flow";

export function livePreviewCard(
  state: Pick<PillState, "phase" | "edge" | "livePreview">,
): HTMLElement | null {
  const preview = state.livePreview;
  if (
    state.edge === "hidden" ||
    (state.phase !== "listening" && state.phase !== "locked")
  )
    return null;
  if (!preview || (!preview.confirmed && !preview.provisional)) return null;
  const card = document.createElement("div");
  card.className = "live-preview";
  card.setAttribute("aria-label", "Prévia do ditado");
  const label = document.createElement("div");
  label.className = "live-preview-label";
  label.textContent = "Ouvindo";
  const line = document.createElement("div");
  line.className = "live-preview-line";
  for (const [value, kind] of [
    [preview.confirmed, "confirmed"],
    [preview.provisional, "provisional"],
  ]) {
    if (!value) continue;
    const span = document.createElement("span");
    span.className = kind;
    span.textContent =
      kind === "provisional" && preview.confirmed ? " " + value : value;
    line.append(span);
  }
  card.append(label, line);
  return card;
}
