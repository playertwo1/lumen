// Bounded two-tier priority queue for compact island notices.
// Separates proactive, Vigia, event, and quota alerts ("alert") from routine status toasts ("routine")
// so routine toasts never overwrite active alerts, and timers only start when visible in compact mode.

import type { CompactCenterAction } from "./compact";

export type CompactNoticePriority = "alert" | "routine";

export interface QueuedCompactNotice {
  text: string;
  color: string;
  action: CompactCenterAction | null;
  ttlMs: number;
  urgent: boolean;
  priority: CompactNoticePriority;
  /** Optional deduplication key (e.g. `plan:claude:fiveHour`) to update a queued item in place. */
  dedupeKey?: string;
  /** Optional side effect invoked when this notice actually starts displaying. */
  onShow?: () => void;
}

export const MAX_ALERT_QUEUE = 8;
export const MAX_ROUTINE_QUEUE = 8;

export class CompactNoticeQueue {
  private readonly alerts: QueuedCompactNotice[] = [];
  private readonly routines: QueuedCompactNotice[] = [];

  get size(): number {
    return this.alerts.length + this.routines.length;
  }

  get alertCount(): number {
    return this.alerts.length;
  }

  get routineCount(): number {
    return this.routines.length;
  }

  enqueue(item: QueuedCompactNotice): void {
    const target = item.priority === "alert" ? this.alerts : this.routines;
    const limit =
      item.priority === "alert" ? MAX_ALERT_QUEUE : MAX_ROUTINE_QUEUE;
    if (item.dedupeKey) {
      const idx = target.findIndex((x) => x.dedupeKey === item.dedupeKey);
      if (idx >= 0) {
        target[idx] = item;
        return;
      }
    }
    if (target.length >= limit) {
      target.shift();
    }
    target.push(item);
  }

  dequeue(): QueuedCompactNotice | null {
    if (this.alerts.length > 0) {
      return this.alerts.shift() ?? null;
    }
    if (this.routines.length > 0) {
      return this.routines.shift() ?? null;
    }
    return null;
  }

  clear(): void {
    this.alerts.length = 0;
    this.routines.length = 0;
  }
}
