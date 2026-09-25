/**
 * Server-side usage mirror: every paywall access is queued locally and
 * flushed to POST /gate/events, where it lands in usage/{uid}: a uid-keyed
 * record of feature use that survives a reinstall, for your analytics and
 * for any server-side cap you add. Nothing in the kit reads it back; the
 * local counters in the paywall engine time the UX.
 *
 * The queue flushes once it holds FLUSH_AT events (the worker is awake for
 * the access that queued the last one) and hourly by alarm. A short alarm
 * would wake the worker every few minutes for the life of the browser, and
 * every wake restarts the whole background: SDK init, Firestore listeners,
 * billed reads.
 */
import { defineAlarm } from "@extensionstart/core-ext";
import { backend } from "#backend";

const API_URL = import.meta.env.WXT_API_URL;

export const USAGE_EVENT_QUEUE_KEY = "usageEventQueue";
const MAX_QUEUED = 200; // the server takes at most 200 per request
const FLUSH_AT = 25;

interface QueuedUsageEvent {
  type: "feature" | "session";
  name: string;
  at: number;
}

// Queue reads and writes run one at a time: two accesses landing together,
// or one landing mid-flush, would otherwise overwrite each other's events.
let queueTail: Promise<unknown> = Promise.resolve();
function withQueue<T>(task: (queue: QueuedUsageEvent[]) => Promise<T>): Promise<T> {
  const run = queueTail.then(async () => {
    const stored = await browser.storage.local.get(USAGE_EVENT_QUEUE_KEY);
    return task((stored[USAGE_EVENT_QUEUE_KEY] as QueuedUsageEvent[] | undefined) ?? []);
  });
  queueTail = run.catch(() => undefined);
  return run;
}

export async function enqueueUsageEvent(event: Omit<QueuedUsageEvent, "at">): Promise<void> {
  const queued = await withQueue(async (queue) => {
    const next = [...queue, { ...event, at: Date.now() }].slice(-MAX_QUEUED);
    await browser.storage.local.set({ [USAGE_EVENT_QUEUE_KEY]: next });
    return next.length;
  });
  if (queued >= FLUSH_AT) {
    await flushQueue().catch((error: unknown) => console.warn("[usage] flush failed; the queue is kept:", error));
  }
}

function flushQueue(): Promise<void> {
  return withQueue(async (queue) => {
    if (!API_URL || queue.length === 0) return;
    const token = await backend.strategy.getToken();
    if (token === null) return; // signed out: the events wait for a session

    const response = await fetch(`${API_URL}/gate/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ events: queue }),
    });
    // Keep the queue on failure: the next alarm retries.
    if (response.ok) await browser.storage.local.remove(USAGE_EVENT_QUEUE_KEY);
  });
}

// No backend, nothing to flush: no alarm to wake the worker for.
if (API_URL) defineAlarm("usage-events-flush", { periodInMinutes: 60 }, flushQueue);
