import { emitEvent, onEvent } from "../../core/bridge";
import { reducedMotion } from "../../core/motion";
import type {
  AraraStyle,
  MascotMotionMode,
  MascotPreferences,
  MascotStyle,
} from "./types";

const STORAGE_KEY = "lumen.mascots.v3.prefs";
export const MASCOT_PREFERENCES_STORAGE_KEY = STORAGE_KEY;
export const MASCOT_PREFERENCES_EVENT = "mascot-preferences-changed";

export const DEFAULT_MASCOT_PREFERENCES: Readonly<MascotPreferences> = {
  style: "v3",
  araraStyle: "v3",
  motion: "full",
  idleAnimations: true,
  completionReactions: true,
  mouseReactions: true,
};

const VALID_STYLES = new Set<MascotStyle>(["v3", "classic"]);
const VALID_ARARA_STYLES = new Set<AraraStyle>(["v3", "pixel", "none"]);
const VALID_MOTION = new Set<MascotMotionMode>([
  "full",
  "subtle",
  "reduced",
  "static",
]);

export function sanitizeMascotPreferences(raw: unknown): MascotPreferences {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    style: VALID_STYLES.has(obj.style as MascotStyle)
      ? (obj.style as MascotStyle)
      : DEFAULT_MASCOT_PREFERENCES.style,
    araraStyle: VALID_ARARA_STYLES.has(obj.araraStyle as AraraStyle)
      ? (obj.araraStyle as AraraStyle)
      : DEFAULT_MASCOT_PREFERENCES.araraStyle,
    motion: VALID_MOTION.has(obj.motion as MascotMotionMode)
      ? (obj.motion as MascotMotionMode)
      : DEFAULT_MASCOT_PREFERENCES.motion,
    idleAnimations:
      typeof obj.idleAnimations === "boolean"
        ? obj.idleAnimations
        : DEFAULT_MASCOT_PREFERENCES.idleAnimations,
    completionReactions:
      typeof obj.completionReactions === "boolean"
        ? obj.completionReactions
        : DEFAULT_MASCOT_PREFERENCES.completionReactions,
    mouseReactions:
      typeof obj.mouseReactions === "boolean"
        ? obj.mouseReactions
        : DEFAULT_MASCOT_PREFERENCES.mouseReactions,
  };
}

let cached: MascotPreferences | null = null;
const listeners = new Set<(prefs: MascotPreferences) => void>();
let boundStorageAddEventListener:
  | ((type: string, listener: EventListenerOrEventListenerObject) => void)
  | null = null;
let tauriSyncStarted = false;

function areMascotPreferencesEqual(
  a: MascotPreferences,
  b: MascotPreferences,
): boolean {
  return (
    a.style === b.style &&
    a.araraStyle === b.araraStyle &&
    a.motion === b.motion &&
    a.idleAnimations === b.idleAnimations &&
    a.completionReactions === b.completionReactions &&
    a.mouseReactions === b.mouseReactions
  );
}

function notifyListeners(prefs: MascotPreferences): void {
  for (const fn of listeners) fn(prefs);
}

function applyExternalPreferences(raw: unknown): boolean {
  const next = sanitizeMascotPreferences(raw);
  if (cached && areMascotPreferencesEqual(cached, next)) {
    return false;
  }
  cached = next;
  notifyListeners(next);
  return true;
}

function onStorageEvent(event: Event): void {
  const e = event as StorageEvent;
  if (e.key === null) {
    applyExternalPreferences(readStorage());
    return;
  }
  if (e.key !== STORAGE_KEY) return;
  if (e.newValue === null) {
    applyExternalPreferences(DEFAULT_MASCOT_PREFERENCES);
    return;
  }
  try {
    applyExternalPreferences(JSON.parse(e.newValue));
  } catch {
    applyExternalPreferences(DEFAULT_MASCOT_PREFERENCES);
  }
}

function ensureCrossWindowSync(): void {
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function" &&
    boundStorageAddEventListener !== window.addEventListener
  ) {
    boundStorageAddEventListener = window.addEventListener;
    window.addEventListener("storage", onStorageEvent);
  }
  if (!tauriSyncStarted) {
    tauriSyncStarted = true;
    void onEvent<unknown>(MASCOT_PREFERENCES_EVENT, (payload) => {
      applyExternalPreferences(payload);
    }).catch(() => {
      tauriSyncStarted = false;
    });
  }
}

function readStorage(): MascotPreferences {
  try {
    if (typeof localStorage === "undefined") {
      return { ...DEFAULT_MASCOT_PREFERENCES };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MASCOT_PREFERENCES };
    return sanitizeMascotPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_MASCOT_PREFERENCES };
  }
}

function writeStorage(prefs: MascotPreferences): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignorar falha de armazenamento (ex.: contexto restrito/teste).
  }
}

ensureCrossWindowSync();

export function getMascotPreferences(): MascotPreferences {
  ensureCrossWindowSync();
  if (!cached) {
    cached = readStorage();
  }
  return cached;
}

export function isMascotStaticMotion(
  prefs?: Pick<MascotPreferences, "motion">,
): boolean {
  return (
    reducedMotion() || (prefs ?? getMascotPreferences()).motion === "static"
  );
}

export function setMascotPreferences(
  patch: Partial<MascotPreferences>,
): MascotPreferences {
  ensureCrossWindowSync();
  const next = sanitizeMascotPreferences({
    ...getMascotPreferences(),
    ...patch,
  });
  cached = next;
  writeStorage(next);
  notifyListeners(next);
  void emitEvent(MASCOT_PREFERENCES_EVENT, next);
  return next;
}

export function resetMascotPreferences(): MascotPreferences {
  ensureCrossWindowSync();
  const next = { ...DEFAULT_MASCOT_PREFERENCES };
  cached = next;
  writeStorage(next);
  notifyListeners(next);
  void emitEvent(MASCOT_PREFERENCES_EVENT, next);
  return next;
}

export function subscribeMascotPreferences(
  fn: (prefs: MascotPreferences) => void,
): () => void {
  ensureCrossWindowSync();
  if (!cached) {
    cached = readStorage();
  }
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function reloadMascotPreferencesForTests(): MascotPreferences {
  ensureCrossWindowSync();
  cached = readStorage();
  return cached;
}
