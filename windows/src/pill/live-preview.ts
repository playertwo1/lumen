import type { PillState } from "../core/flow";
import { announce } from "../core/live-region";

const PREVIEW_THROTTLE_MS = 600;
let lastAnnouncedConfirmed = "";

export function livePreviewCard(
  state: Pick<PillState, "phase" | "edge" | "livePreview">,
): HTMLElement | null {
  const preview = state.livePreview;
  if (
    state.edge === "hidden" ||
    (state.phase !== "listening" &&
      state.phase !== "locked" &&
      state.phase !== "thinking")
  ) {
    lastAnnouncedConfirmed = "";
    return null;
  }
  if (!preview || (!preview.confirmed && !preview.provisional)) {
    lastAnnouncedConfirmed = "";
    return null;
  }
  const confirmed = preview.confirmed.trim();
  if (confirmed && confirmed !== lastAnnouncedConfirmed) {
    const delta =
      lastAnnouncedConfirmed && confirmed.startsWith(lastAnnouncedConfirmed)
        ? confirmed.slice(lastAnnouncedConfirmed.length).trim()
        : confirmed;
    lastAnnouncedConfirmed = confirmed;
    if (delta)
      announce(delta, {
        politeness: "polite",
        throttleMs: PREVIEW_THROTTLE_MS,
      });
  } else if (!confirmed) {
    lastAnnouncedConfirmed = "";
  }
  const card = document.createElement("div");
  card.className = "live-preview";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "Prévia do ditado");
  const label = document.createElement("div");
  label.className = "live-preview-label";
  label.textContent = state.phase === "thinking" ? "Transcrevendo" : "Ouvindo";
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
