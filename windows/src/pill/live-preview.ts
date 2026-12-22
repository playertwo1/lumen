import type { LivePreviewStatus, PillState } from "../core/flow";
import { announce } from "../core/live-region";
import { t } from "../i18n/runtime";

const PREVIEW_THROTTLE_MS = 600;
const MIN_OVERLAP_CHARS = 8;

let lastSessionId: number | null = null;
let lastSeq = -1;
let lastAnnouncedConfirmed = "";
let lastConfirmedOffset: number | null = null;
let lastConfirmedLength = 0;
let lastStatus: LivePreviewStatus | null = null;

export type LivePreviewState = Pick<
  PillState,
  "phase" | "edge" | "livePreview" | "commandMode"
>;

export function resetLivePreviewState(): void {
  lastSessionId = null;
  lastSeq = -1;
  lastAnnouncedConfirmed = "";
  lastConfirmedOffset = null;
  lastConfirmedLength = 0;
  lastStatus = null;
}

/**
 * Computes only the newly confirmed suffix to announce to assistive technology,
 * avoiding full 360-char re-announcements when the backend trims the prefix.
 */
export function computeConfirmedDelta(
  prevConfirmed: string,
  nextConfirmed: string,
  prevOffset: number | null,
  prevLength: number,
  nextOffset?: number,
): string {
  const next = nextConfirmed.trim();
  if (!next) return "";
  const prev = prevConfirmed.trim();
  if (!prev) return next;
  if (next === prev) return "";

  if (next.startsWith(prev)) {
    return next.slice(prev.length).trim();
  }

  // Suffix-prefix overlap handles tail(360) prefix trimming when confirmedOffset is absent or shifted.
  const maxOverlap = Math.min(prev.length, next.length);
  for (let k = maxOverlap; k >= MIN_OVERLAP_CHARS; k--) {
    const prefix = next.slice(0, k);
    if (prev.endsWith(prefix)) {
      return next.slice(k).trim();
    }
  }

  if (nextOffset !== undefined && prevOffset !== null) {
    const prevEnd =
      prevOffset < prevLength ? prevOffset + prevLength : prevOffset;
    const nextEnd =
      nextOffset < next.length ? nextOffset + next.length : nextOffset;
    const addedChars = nextEnd - prevEnd;
    if (addedChars <= 0) return "";
    if (addedChars < next.length) {
      return next.slice(next.length - addedChars).trim();
    }
    return next;
  }

  return next;
}

function isPreviewPhase(phase: PillState["phase"]): boolean {
  return phase === "listening" || phase === "locked" || phase === "thinking";
}

function statusBadgeText(status: LivePreviewStatus): string | null {
  switch (status) {
    case "delayed":
      return "Prévia atrasada";
    case "unavailable":
      return "Prévia indisponível";
    default:
      return null;
  }
}

function preparePreviewState(state: LivePreviewState): {
  status: LivePreviewStatus;
  confirmed: string;
  provisional: string;
} | null {
  const preview = state.livePreview;
  if (state.edge === "hidden" || !isPreviewPhase(state.phase) || !preview) {
    resetLivePreviewState();
    return null;
  }

  if (preview.sessionId !== undefined && preview.sessionId !== lastSessionId) {
    lastSessionId = preview.sessionId;
    lastSeq = -1;
    lastAnnouncedConfirmed = "";
    lastConfirmedOffset = null;
    lastConfirmedLength = 0;
    lastStatus = null;
  }

  if (
    preview.sessionId !== undefined &&
    preview.seq !== undefined &&
    lastSeq >= 0 &&
    preview.seq < lastSeq
  ) {
    return null;
  }

  if (preview.seq !== undefined) {
    lastSeq = preview.seq;
  }

  const status: LivePreviewStatus = preview.status ?? "active";
  if (!preview.confirmed && !preview.provisional && status === "active") {
    lastAnnouncedConfirmed = "";
    lastConfirmedOffset = preview.confirmedOffset ?? null;
    lastConfirmedLength = 0;
    lastStatus = null;
    return null;
  }

  const confirmed = preview.confirmed.trim();
  if (confirmed && confirmed !== lastAnnouncedConfirmed) {
    const delta = computeConfirmedDelta(
      lastAnnouncedConfirmed,
      confirmed,
      lastConfirmedOffset,
      lastConfirmedLength,
      preview.confirmedOffset,
    );
    lastAnnouncedConfirmed = confirmed;
    lastConfirmedOffset = preview.confirmedOffset ?? null;
    lastConfirmedLength = confirmed.length;
    if (delta) {
      announce(delta, {
        politeness: "polite",
        throttleMs: PREVIEW_THROTTLE_MS,
        coalesceKey: "live-preview:delta",
      });
    }
  } else if (!confirmed) {
    lastAnnouncedConfirmed = "";
    lastConfirmedOffset = preview.confirmedOffset ?? null;
    lastConfirmedLength = 0;
  } else if (preview.confirmedOffset !== undefined) {
    lastConfirmedOffset = preview.confirmedOffset;
  }

  const badgeText = statusBadgeText(status);
  if (badgeText && status !== lastStatus) {
    announce(badgeText, {
      politeness: "polite",
      throttleMs: PREVIEW_THROTTLE_MS,
      coalesceKey: "live-preview:status",
    });
  }
  lastStatus = status;

  return {
    status,
    confirmed: preview.confirmed,
    provisional: preview.provisional,
  };
}

function writePreviewCard(
  card: HTMLElement,
  phase: PillState["phase"],
  data: { status: LivePreviewStatus; confirmed: string; provisional: string },
  commandMode = false,
): void {
  card.className = commandMode ? "live-preview command-mode" : "live-preview";
  card.setAttribute("role", "region");
  card.setAttribute(
    "aria-label",
    commandMode ? t("Command mode preview") : "Prévia do ditado",
  );
  card.dataset.previewStatus = data.status;

  let header = card.querySelector<HTMLElement>(".live-preview-header");
  if (!header) {
    header = document.createElement("div");
    header.className = "live-preview-header";
    card.append(header);
  }

  let label = header.querySelector<HTMLElement>(".live-preview-label");
  if (!label) {
    label = document.createElement("div");
    label.className = "live-preview-label";
    header.append(label);
  }
  const labelText = commandMode
    ? phase === "thinking"
      ? t("Transforming…")
      : t("Command mode")
    : phase === "thinking"
      ? "Transcrevendo"
      : "Ouvindo";
  if (label.textContent !== labelText) label.textContent = labelText;

  const badgeText = statusBadgeText(data.status);
  let badge = header.querySelector<HTMLElement>(".live-preview-status");
  if (badgeText) {
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "live-preview-status";
      header.append(badge);
    }
    badge.dataset.status = data.status;
    if (badge.textContent !== badgeText) badge.textContent = badgeText;
  } else if (badge) {
    badge.remove();
  }

  let line = card.querySelector<HTMLElement>(".live-preview-line");
  if (!line) {
    line = document.createElement("div");
    line.className = "live-preview-line";
    card.append(line);
  }

  let confirmedEl = line.querySelector<HTMLElement>(".confirmed");
  if (data.confirmed) {
    if (!confirmedEl) {
      confirmedEl = document.createElement("span");
      confirmedEl.className = "confirmed";
      line.prepend(confirmedEl);
    }
    if (confirmedEl.textContent !== data.confirmed) {
      confirmedEl.textContent = data.confirmed;
    }
  } else if (confirmedEl) {
    confirmedEl.remove();
  }

  let provisionalEl = line.querySelector<HTMLElement>(".provisional");
  if (data.provisional) {
    const text = data.confirmed ? " " + data.provisional : data.provisional;
    if (!provisionalEl) {
      provisionalEl = document.createElement("span");
      provisionalEl.className = "provisional";
      line.append(provisionalEl);
    }
    if (provisionalEl.textContent !== text) {
      provisionalEl.textContent = text;
    }
  } else if (provisionalEl) {
    provisionalEl.remove();
  }
}

export function livePreviewCard(state: LivePreviewState): HTMLElement | null {
  const prepared = preparePreviewState(state);
  if (!prepared) return null;
  const card = document.createElement("div");
  writePreviewCard(card, state.phase, prepared, Boolean(state.commandMode));
  return card;
}

/**
 * Updates an existing `.live-preview` node in place or creates one if needed,
 * returning null when no preview should be displayed.
 */
export function syncLivePreviewCard(
  existing: HTMLElement | null,
  state: LivePreviewState,
): HTMLElement | null {
  const prepared = preparePreviewState(state);
  if (!prepared) return null;
  const card = existing ?? document.createElement("div");
  writePreviewCard(card, state.phase, prepared, Boolean(state.commandMode));
  return card;
}
