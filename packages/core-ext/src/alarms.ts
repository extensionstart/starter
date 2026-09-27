/**
 * chrome.alarms with one handler per alarm name. Work that must survive a
 * service-worker restart belongs on an alarm, never on setTimeout or
 * setInterval (the worker sleeps after about 30 seconds idle). Short timers
 * inside one activation, like a debounce, are fine. The minimum period is
 * 30 seconds (Chrome 120 and later).
 *
 *   defineAlarm("sync-settings", { periodInMinutes: 30 }, async () => { ... });
 *
 * The onAlarm listener registers synchronously, so call defineAlarm at the
 * top level of the service worker. On every worker start it creates the
 * alarm only if it does not exist yet, so a restart never reschedules it.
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
    throw new Error(
      `[core-ext] alarm "${name}": Chrome enforces a ${MIN_PERIOD_MINUTES} minute (30 second) minimum period`,
    );
  }

  assertSyncRegistration(`alarm "${name}"`);
  if (handlers.has(name)) {
    throw new Error(`[core-ext] duplicate alarm handler for "${name}"`);
  }
  handlers.set(name, handler);
  ensureRootListener();

  chrome.alarms.get(name, (existing) => {
    if (!existing) void chrome.alarms.create(name, schedule as chrome.alarms.AlarmCreateInfo);
  });
}
