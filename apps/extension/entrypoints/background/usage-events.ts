/**
 * Mirrors every paywall access to the server. Events queue in storage.local
 * and flush to POST /gate/events, which keeps a per-user usage record that
 * survives a reinstall: for your analytics, or a server-side cap you add.
 * Nothing in the kit reads it back; the engine's local counters time the UX.
 *
 * The queue flushes once it holds FLUSH_AT events (during the access that
 * queued the last one, while the worker is awake anyway) and hourly by
 * alarm. A shorter alarm would wake the worker all day, and every wake
 * restarts the whole background: SDK init, database listeners, billed reads.
 */
import { defineAlarm } from "@extensionstart/core-ext";
import { backend } from "#backend";
import { API_URL } from "@/utils/urls";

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
    if (response.ok) await browser.storage.local.remove(USAGE_EVENT_QUEUE_KEY);
    else console.warn(`[usage] POST /gate/events failed (${response.status}); the queue is kept for the next flush.`);
  });
}

// Without a backend there is nothing to flush, so no alarm wakes the worker.
if (API_URL) defineAlarm("usage-events-flush", { periodInMinutes: 60 }, flushQueue);
