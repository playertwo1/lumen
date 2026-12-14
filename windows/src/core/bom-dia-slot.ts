// Zero-dependency slot decoupling Island.syncDom() from core/bom-dia.ts so
// leaving a non-fala view is a synchronous no-op until bom-dia actually loads.

let onLeaveFala: (() => void) | null = null;

export function registerFalaLeaveHandler(fn: (() => void) | null) {
  onLeaveFala = fn;
}

export function notifyFalaLeave() {
  onLeaveFala?.();
}

export function isFalaLeaveHandlerRegistered(): boolean {
  return onLeaveFala !== null;
}

/** Test helper to reset slot state between test cases. */
export function resetFalaLeaveSlot() {
  onLeaveFala = null;
}
