// Resumable local-only onboarding state (`lumen.hub.onboarding.v2`) with
// legacy migration from `lumen.hub.onboarding.dismissed` and first-run
// workspace data detection.

import { TasksBridge } from "../core/bridge";
import { FlowBridge, type FlowStatus, dictationModel } from "../core/flow";
import { ONBOARDING_MIC_TESTED_KEY, hasMicTested } from "./mic-sandbox";

export const ONBOARDING_STATE_KEY = "lumen.hub.onboarding.v2";
export const ONBOARDING_DISMISSED_KEY = "lumen.hub.onboarding.dismissed";

export type OnboardingStepId = "welcome" | "dictation" | "voice" | "workflow";

export const ONBOARDING_STEPS: readonly OnboardingStepId[] = [
  "welcome",
  "dictation",
  "voice",
  "workflow",
] as const;

export type OnboardingStatus =
  | "pending"
  | "in_progress"
  | "skipped"
  | "completed";

export interface OnboardingState {
  status: OnboardingStatus;
  currentStep: OnboardingStepId;
  completedSteps: OnboardingStepId[];
  dismissedAt: string | null;
}

const VALID_STEPS = new Set<string>(ONBOARDING_STEPS);
const VALID_STATUSES = new Set<string>([
  "pending",
  "in_progress",
  "skipped",
  "completed",
]);

function defaultState(): OnboardingState {
  return {
    status: "pending",
    currentStep: "welcome",
    completedSteps: [],
    dismissedAt: null,
  };
}

function normalizeStep(value: unknown): OnboardingStepId {
  return typeof value === "string" && VALID_STEPS.has(value)
    ? (value as OnboardingStepId)
    : "welcome";
}

function normalizeStatus(value: unknown): OnboardingStatus {
  return typeof value === "string" && VALID_STATUSES.has(value)
    ? (value as OnboardingStatus)
    : "pending";
}

function normalizeCompletedSteps(value: unknown): OnboardingStepId[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<OnboardingStepId>();
  const out: OnboardingStepId[] = [];
  for (const item of value) {
    if (typeof item === "string" && VALID_STEPS.has(item)) {
      const step = item as OnboardingStepId;
      if (!seen.has(step)) {
        seen.add(step);
        out.push(step);
      }
    }
  }
  return out;
}

export function writeOnboardingState(state: OnboardingState): void {
  try {
    globalThis.localStorage?.setItem(
      ONBOARDING_STATE_KEY,
      JSON.stringify(state),
    );
  } catch {
    // Blocked storage: keep state in memory for the current view.
  }
}

/**
 * Reads persisted onboarding state from `lumen.hub.onboarding.v2`.
 * Automatically migrates the legacy `lumen.hub.onboarding.dismissed = "1"` key
 * into a skipped v2 state on first read.
 */
export function readOnboardingState(): OnboardingState {
  try {
    const raw = globalThis.localStorage?.getItem(ONBOARDING_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OnboardingState> | null;
      if (parsed && typeof parsed === "object") {
        return {
          status: normalizeStatus(parsed.status),
          currentStep: normalizeStep(parsed.currentStep),
          completedSteps: normalizeCompletedSteps(parsed.completedSteps),
          dismissedAt:
            typeof parsed.dismissedAt === "string" ? parsed.dismissedAt : null,
        };
      }
    }
    if (globalThis.localStorage?.getItem(ONBOARDING_DISMISSED_KEY) === "1") {
      const migrated: OnboardingState = {
        status: "skipped",
        currentStep: "welcome",
        completedSteps: [],
        dismissedAt: new Date().toISOString(),
      };
      writeOnboardingState(migrated);
      return migrated;
    }
  } catch {
    // Malformed JSON or blocked storage: fall back safely to default.
  }
  return defaultState();
}

export function updateOnboardingState(
  updater:
    | Partial<OnboardingState>
    | ((prev: OnboardingState) => OnboardingState),
): OnboardingState {
  const prev = readOnboardingState();
  const next =
    typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
  const normalized: OnboardingState = {
    status: normalizeStatus(next.status),
    currentStep: normalizeStep(next.currentStep),
    completedSteps: normalizeCompletedSteps(next.completedSteps),
    dismissedAt: typeof next.dismissedAt === "string" ? next.dismissedAt : null,
  };
  writeOnboardingState(normalized);
  return normalized;
}

export function markOnboardingStepCompleted(
  step: OnboardingStepId,
): OnboardingState {
  return updateOnboardingState((prev) => {
    const completed = prev.completedSteps.includes(step)
      ? prev.completedSteps
      : [...prev.completedSteps, step];
    return {
      ...prev,
      status: prev.status === "completed" ? "completed" : "in_progress",
      completedSteps: completed,
    };
  });
}

export function setOnboardingCurrentStep(
  step: OnboardingStepId,
): OnboardingState {
  return updateOnboardingState((prev) => ({
    ...prev,
    status: prev.status === "completed" ? "completed" : "in_progress",
    currentStep: step,
  }));
}

export function skipOnboarding(): OnboardingState {
  const now = new Date().toISOString();
  try {
    globalThis.localStorage?.setItem(ONBOARDING_DISMISSED_KEY, "1");
  } catch {
    // Blocked storage: ignore silently.
  }
  return updateOnboardingState((prev) => ({
    ...prev,
    status: "skipped",
    dismissedAt: now,
  }));
}

export function completeOnboarding(): OnboardingState {
  try {
    globalThis.localStorage?.setItem(ONBOARDING_DISMISSED_KEY, "1");
  } catch {
    // Blocked storage: ignore silently.
  }
  return updateOnboardingState((prev) => ({
    ...prev,
    status: "completed",
    currentStep: "workflow",
    completedSteps: [...ONBOARDING_STEPS],
    dismissedAt: null,
  }));
}

/**
 * Clears all local onboarding persistence keys so the user can restart the
 * setup flow from step 1.
 */
export function resetOnboardingState(): void {
  try {
    globalThis.localStorage?.removeItem(ONBOARDING_STATE_KEY);
    globalThis.localStorage?.removeItem(ONBOARDING_DISMISSED_KEY);
    globalThis.localStorage?.removeItem(ONBOARDING_MIC_TESTED_KEY);
  } catch {
    // Blocked storage: ignore silently.
  }
}

export function isOnboardingDismissed(): boolean {
  const state = readOnboardingState();
  return state.status === "skipped" || state.status === "completed";
}

export function isOnboardingIncomplete(): boolean {
  return readOnboardingState().status !== "completed";
}

export function isDictationSetupComplete(
  status:
    | Partial<Pick<FlowStatus, "prefs" | "models" | "platform">>
    | null
    | undefined,
): boolean {
  if (!status?.prefs?.enabled || !status.models) return false;
  return (
    dictationModel({
      prefs: status.prefs,
      models: status.models,
      platform: status.platform,
    }).state === "ready"
  );
}

/**
 * Computes which step should be shown when opening or resuming the onboarding
 * page, taking both persisted completion and live local dictation readiness
 * into account.
 */
export function resolveResumeStep(
  state: OnboardingState,
  status?: Partial<Pick<FlowStatus, "prefs" | "models" | "platform">> | null,
): OnboardingStepId {
  const done = new Set<OnboardingStepId>(state.completedSteps);
  if (isDictationSetupComplete(status)) {
    done.add("dictation");
  }
  if (hasMicTested() && isDictationSetupComplete(status)) {
    done.add("voice");
  }
  if (state.status === "in_progress" && !done.has(state.currentStep)) {
    return state.currentStep;
  }
  for (const step of ONBOARDING_STEPS) {
    if (!done.has(step)) return step;
  }
  return "workflow";
}

/**
 * Returns true on startup only when onboarding has not been completed or
 * skipped AND the local workspace has no prior board cards, tasks, notes, or
 * dictations.
 */
export async function shouldAutoRouteToOnboarding(): Promise<boolean> {
  const state = readOnboardingState();
  if (state.status === "completed" || state.status === "skipped") {
    return false;
  }

  const [kanbanRes, orbitRes, tasksState, notesState, flowStats] =
    await Promise.all([
      import("../core/kanban")
        .then((m) => m.KanbanBridge.board())
        .catch(() => null),
      import("../core/orbit")
        .then((m) => m.OrbitBridge.board())
        .catch(() => null),
      TasksBridge.state().catch(() => null),
      FlowBridge.notes().catch(() => null),
      FlowBridge.stats().catch(() => null),
    ]);

  const hasBoardCards =
    kanbanRes?.ok === true &&
    Array.isArray(kanbanRes.value?.cards) &&
    kanbanRes.value.cards.length > 0;
  if (hasBoardCards) return false;

  const hasOrbitCards =
    orbitRes?.ok === true &&
    Array.isArray(orbitRes.value?.cards) &&
    orbitRes.value.cards.length > 0;
  if (hasOrbitCards) return false;

  const hasTasks =
    Array.isArray(tasksState?.items) &&
    tasksState.items.some((item) => !item.deleted_at);
  if (hasTasks) return false;

  const hasNotes =
    Array.isArray(notesState?.notes) && notesState.notes.length > 0;
  if (hasNotes) return false;

  const hasDictations = (flowStats?.all?.dictations ?? 0) > 0;
  if (hasDictations) return false;

  return true;
}
