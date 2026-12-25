// Local-only draft autosave store for Lumen Hub forms (Tasks, Notes, Routines).
// Stores versioned JSON entries in `localStorage` with debounced writes,
// synchronous flush on page leave, explicit clear on commit/discard, and a
// 7-day TTL for stale drafts. Zero network calls, zero telemetry.

import { statusBanner } from "../core/live-region";
import { h } from "../views/dom";
import { button } from "./ui";

export const HUB_DRAFTS_STORAGE_KEY = "lumen.hub.drafts.v1";
export const HUB_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const HUB_DRAFT_DEBOUNCE_MS = 250;

const SCHEMA_VERSION = 1 as const;

export interface DraftStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface DraftEntry<T = unknown> {
  v: typeof SCHEMA_VERSION;
  updatedAt: number;
  data: T;
}

interface DraftStorePayload {
  v: typeof SCHEMA_VERSION;
  entries: Record<string, DraftEntry>;
}

interface PendingWrite {
  getData: () => unknown | null;
  timer: ReturnType<typeof setTimeout>;
}

export interface HubDraftStoreOptions {
  storageKey?: string;
  ttlMs?: number;
  debounceMs?: number;
  storage?: () => DraftStorageLike | null | undefined;
  now?: () => number;
}

export interface HubDraftStore {
  load<T>(key: string): T | null;
  list<T>(prefix: string): Record<string, T>;
  save<T>(key: string, data: T): void;
  schedule<T>(key: string, getData: () => T | null, delayMs?: number): void;
  flush(key?: string): void;
  clear(key: string): void;
  prune(prefix: string, keepIds: ReadonlySet<string>): void;
  clearAll(): void;
}

function defaultStorage(): DraftStorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Só na memória do app: para texto que não pode ir ao disco sem cifra (conversas do WhatsApp). */
export function memoryDraftStorage(): DraftStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function emptyPayload(): DraftStorePayload {
  return { v: SCHEMA_VERSION, entries: {} };
}

function isValidEntry(value: unknown): value is DraftEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<DraftEntry>;
  return (
    candidate.v === SCHEMA_VERSION &&
    typeof candidate.updatedAt === "number" &&
    Number.isFinite(candidate.updatedAt) &&
    "data" in candidate
  );
}

export function createHubDraftStore(
  options: HubDraftStoreOptions = {},
): HubDraftStore {
  const storageKey = options.storageKey ?? HUB_DRAFTS_STORAGE_KEY;
  const ttlMs = options.ttlMs ?? HUB_DRAFT_TTL_MS;
  const defaultDelayMs = options.debounceMs ?? HUB_DRAFT_DEBOUNCE_MS;
  const getStorage = options.storage ?? defaultStorage;
  const now = options.now ?? (() => Date.now());
  const pending = new Map<string, PendingWrite>();

  function readPayload(): { payload: DraftStorePayload; mutated: boolean } {
    const storage = getStorage();
    if (!storage) return { payload: emptyPayload(), mutated: false };
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return { payload: emptyPayload(), mutated: false };
      const parsed: unknown = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as Partial<DraftStorePayload>).v !== SCHEMA_VERSION ||
        !(parsed as Partial<DraftStorePayload>).entries ||
        typeof (parsed as Partial<DraftStorePayload>).entries !== "object" ||
        Array.isArray((parsed as Partial<DraftStorePayload>).entries)
      ) {
        return { payload: emptyPayload(), mutated: true };
      }
      const rawEntries = (parsed as DraftStorePayload).entries;
      const entries: Record<string, DraftEntry> = {};
      const currentNow = now();
      let mutated = false;
      for (const [k, entry] of Object.entries(rawEntries)) {
        if (!isValidEntry(entry)) {
          mutated = true;
          continue;
        }
        if (currentNow - entry.updatedAt > ttlMs) {
          mutated = true;
          continue;
        }
        entries[k] = entry;
      }
      return { payload: { v: SCHEMA_VERSION, entries }, mutated };
    } catch {
      return { payload: emptyPayload(), mutated: false };
    }
  }

  function writePayload(payload: DraftStorePayload): void {
    const storage = getStorage();
    if (!storage) return;
    try {
      if (Object.keys(payload.entries).length === 0) {
        storage.removeItem(storageKey);
      } else {
        storage.setItem(storageKey, JSON.stringify(payload));
      }
    } catch {
      // Blocked or quota-exceeded storage: drafts remain in memory without crashing UI.
    }
  }

  function cancelPending(key: string): void {
    const existing = pending.get(key);
    if (!existing) return;
    clearTimeout(existing.timer);
    pending.delete(key);
  }

  function commitValue(key: string, value: unknown | null): void {
    if (value === null || value === undefined) {
      const { payload, mutated } = readPayload();
      if (key in payload.entries) {
        delete payload.entries[key];
        writePayload(payload);
      } else if (mutated) {
        writePayload(payload);
      }
      return;
    }
    const { payload } = readPayload();
    payload.entries[key] = {
      v: SCHEMA_VERSION,
      updatedAt: now(),
      data: value,
    };
    writePayload(payload);
  }

  function load<T>(key: string): T | null {
    const { payload, mutated } = readPayload();
    if (mutated) writePayload(payload);
    const entry = payload.entries[key];
    return entry ? (entry.data as T) : null;
  }

  function list<T>(prefix: string): Record<string, T> {
    const { payload, mutated } = readPayload();
    if (mutated) writePayload(payload);
    const out: Record<string, T> = {};
    for (const [k, entry] of Object.entries(payload.entries)) {
      if (k.startsWith(prefix)) {
        out[k.slice(prefix.length)] = entry.data as T;
      }
    }
    return out;
  }

  function save<T>(key: string, data: T): void {
    cancelPending(key);
    commitValue(key, data);
  }

  function schedule<T>(
    key: string,
    getData: () => T | null,
    delayMs = defaultDelayMs,
  ): void {
    cancelPending(key);
    const timer = setTimeout(() => {
      pending.delete(key);
      commitValue(key, getData());
    }, delayMs);
    pending.set(key, { getData, timer });
  }

  function flush(key?: string): void {
    if (key !== undefined) {
      const item = pending.get(key);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(key);
      commitValue(key, item.getData());
      return;
    }
    for (const [k, item] of [...pending.entries()]) {
      clearTimeout(item.timer);
      pending.delete(k);
      commitValue(k, item.getData());
    }
  }

  function clear(key: string): void {
    cancelPending(key);
    commitValue(key, null);
  }

  function prune(prefix: string, keepIds: ReadonlySet<string>): void {
    for (const k of [...pending.keys()]) {
      if (k.startsWith(prefix) && !keepIds.has(k.slice(prefix.length))) {
        cancelPending(k);
      }
    }
    const { payload, mutated } = readPayload();
    let changed = mutated;
    for (const k of Object.keys(payload.entries)) {
      if (k.startsWith(prefix) && !keepIds.has(k.slice(prefix.length))) {
        delete payload.entries[k];
        changed = true;
      }
    }
    if (changed) writePayload(payload);
  }

  function clearAll(): void {
    for (const key of [...pending.keys()]) {
      cancelPending(key);
    }
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.removeItem(storageKey);
    } catch {
      // Ignore storage errors on cleanup.
    }
  }

  return {
    load,
    list,
    save,
    schedule,
    flush,
    clear,
    prune,
    clearAll,
  };
}

export const hubDrafts = createHubDraftStore();

/**
 * Quiet translucent amber recovery strip for restored local drafts.
 * Follows the flat editorial dark palette in DESIGN.md with warm ivory text
 * and an amber inline discard action.
 */
export function createDraftRecoveryStrip(
  message: string,
  discardLabel: string,
  onDiscard: () => void,
): HTMLElement {
  const discardBtn = h("button", {
    type: "button",
    class: "hub-draft-strip-action",
    text: discardLabel,
    onclick: onDiscard,
  });
  return statusBanner(
    {
      class: "hub-draft-strip",
    },
    h("span", { class: "hub-draft-strip-text", text: message }),
    discardBtn,
  );
}

export interface DraftDiscardConfirmOptions {
  /** Optional host container; when provided, appends the strip and focuses the keep button synchronously. */
  host?: HTMLElement;
  /** Whether to move focus to the safe keep button on mount (default: true). */
  autoFocus?: boolean;
}

/**
 * Compact inline dirty-confirmation strip (no blocking modal).
 * Places initial focus on the safe keep action on mount and handles Escape
 * to keep editing (WCAG 2.2 SC 2.4.3, Technique G59, Failure F85).
 */
export function createDraftDiscardConfirm(
  prompt: string,
  keepLabel: string,
  discardLabel: string,
  onKeep: () => void,
  onDiscard: () => void,
  opts: DraftDiscardConfirmOptions = {},
): HTMLElement {
  const keepBtn = button(keepLabel, onKeep, "", true);
  keepBtn.setAttribute("data-draft-keep", "true");
  keepBtn.setAttribute("data-focus-key", "draft-discard-keep");
  const discardBtn = button(discardLabel, onDiscard, "danger", true);
  discardBtn.setAttribute("data-focus-key", "draft-discard-confirm");

  const el = h(
    "div",
    {
      class: "hub-draft-confirm",
      role: "region",
      "aria-label": prompt,
    },
    h("span", { class: "hub-draft-confirm-text", text: prompt }),
    h("div", { class: "hub-draft-confirm-actions" }, keepBtn, discardBtn),
  );
  el.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onKeep();
    }
  });

  if (opts.host) {
    opts.host.append(el);
    if (opts.autoFocus !== false) {
      keepBtn.focus?.();
    }
  } else if (opts.autoFocus !== false) {
    queueMicrotask(() => {
      if (el.parentNode && el.isConnected !== false) {
        keepBtn.focus?.();
      }
    });
  }

  return el;
}
