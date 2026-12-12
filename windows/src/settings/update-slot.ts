// Lightweight shared slot decoupling the "update-status" Tauri IPC listener in
// settings/main.ts from the lazily loaded settings/updates.ts module.

import type { UpdateStatus } from "../core/update";

type Listener = (status: UpdateStatus) => void;

let listener: Listener | null = null;
let lastStatus: UpdateStatus | null = null;

export function registerUpdatesListener(fn: Listener | null) {
  listener = fn;
  if (fn && lastStatus) fn(lastStatus);
}

export function notifyUpdatesListener(status: UpdateStatus) {
  lastStatus = status;
  listener?.(status);
}

/** Test helper to reset module state between test cases. */
export function resetUpdatesSlot() {
  listener = null;
  lastStatus = null;
}
