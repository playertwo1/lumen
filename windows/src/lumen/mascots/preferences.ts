import type {
  AraraStyle,
  MascotMotionMode,
  MascotPreferences,
  MascotStyle,
} from "./types";

const STORAGE_KEY = "lumen.mascots.v3.prefs";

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

export function getMascotPreferences(): MascotPreferences {
  if (!cached) {
    cached = readStorage();
  }
  return cached;
}

export function setMascotPreferences(
  patch: Partial<MascotPreferences>,
): MascotPreferences {
  const next = sanitizeMascotPreferences({
    ...getMascotPreferences(),
    ...patch,
  });
  cached = next;
  writeStorage(next);
  for (const fn of listeners) fn(next);
  return next;
}

export function resetMascotPreferences(): MascotPreferences {
  const next = { ...DEFAULT_MASCOT_PREFERENCES };
  cached = next;
  writeStorage(next);
  for (const fn of listeners) fn(next);
  return next;
}

export function subscribeMascotPreferences(
  fn: (prefs: MascotPreferences) => void,
): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function reloadMascotPreferencesForTests(): MascotPreferences {
  cached = readStorage();
  return cached;
}
