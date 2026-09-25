/**
 * Chrome.alarms wrapper. Never use setTimeout/setInterval for work
 * that must survive a service-worker restart — alarms are the sanctioned
 * mechanism (30s minimum period, Chrome 120+). Short timers *within* one
 * activation (debounce, UI delays) are fine; anything meant to outlive the
 * activation is not.
 *
 *   defineAlarm("sync-entitlements", { periodInMinutes: 30 }, async () => { ... });
 *
 * The onAlarm listener registers synchronously; alarm creation is idempotent
 * and re-verified on every worker start.
 */
import { assertSyncRegistration } from "./registration";

const MIN_PERIOD_MINUTES = 0.5;

/** Exactly one of `when` / `delayInMinutes` may start the alarm (Chrome's contract). */
export type AlarmSchedule =
  | { periodInMinutes: number }
  | { delayInMinutes: number; periodInMinutes?: number }
  | { when: number; periodInMinutes?: number };

const handlers = new Map<string, (alarm: chrome.alarms.Alarm) => void | Promise<void>>();
let rootListenerRegistered = false;

function ensureRootListener(): void {
  if (rootListenerRegistered) return;
  rootListenerRegistered = true;
  chrome.alarms.onAlarm.addListener((alarm) => {
    const handler = handlers.get(alarm.name);
    if (!handler) return;
    Promise.resolve(handler(alarm)).catch((err: unknown) => {
      console.error(`[core-ext] alarm "${alarm.name}" handler failed:`, err);
    });
  });
}

export function defineAlarm(
  name: string,
  schedule: AlarmSchedule,
  handler: (alarm: chrome.alarms.Alarm) => void | Promise<void>,
): void {
  if (
    "periodInMinutes" in schedule &&
    schedule.periodInMinutes !== undefined &&
    schedule.periodInMinutes < MIN_PERIOD_MINUTES
  ) {
    throw new Error(`[core-ext] alarm "${name}": Chrome enforces a ${MIN_PERIOD_MINUTES}min (30s) minimum period`);
  }

  assertSyncRegistration(`alarm "${name}"`);
  if (handlers.has(name)) {
    throw new Error(`[core-ext] duplicate alarm handler for "${name}"`);
  }
  handlers.set(name, handler);
  ensureRootListener();

  // Safe on every worker start: an existing alarm keeps its schedule.
  chrome.alarms.get(name, (existing) => {
    if (!existing) void chrome.alarms.create(name, schedule as chrome.alarms.AlarmCreateInfo);
  });
}
