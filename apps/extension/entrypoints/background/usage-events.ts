/**
 * Mirrors every paywall access to the server. Events queue in storage.local
 * and flush to POST /gate/events, which keeps a per-user usage record that
 * survives a reinstall: for your analytics, or a server-side cap you add.
 * Nothing in the kit reads it back; the engine's local counters time the UX.
 *
 * The queue flushes during the access that queues an event, while the worker
 * is awake anyway: once it holds FLUSH_AT events, or once its oldest event
 * is FLUSH_AFTER_MS old (a browser start queues a session event, so it sends
 * what the last session left). No alarm: it would take the `alarms`
 * permission and wake the worker for a record nothing waits on.
 */
import { backend } from "#backend";
import { API_URL } from "@/utils/urls";

export const USAGE_EVENT_QUEUE_KEY = "usageEventQueue";
const MAX_QUEUED = 200; // the server takes at most 200 per request
const FLUSH_AT = 25;
const FLUSH_AFTER_MS = 60 * 60 * 1000;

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

/**
 * Firefox asks the user at install whether the extension may send technical
 * and interaction data (`data_collection_permissions` in wxt.config.ts lists
 * it as optional), and feature usage is that data. A Firefox user who
 * declined sends none; other browsers have no such switch.
 */
async function usageAllowed(): Promise<boolean> {
  if (import.meta.env.BROWSER !== "firefox") return true;
  const consent = { data_collection: ["technicalAndInteraction"] };
  return browser.permissions
    .contains(consent as unknown as Parameters<typeof browser.permissions.contains>[0])
    .catch(() => false);
}

export async function enqueueUsageEvent(event: Omit<QueuedUsageEvent, "at">): Promise<void> {
  if (!(await usageAllowed())) return;
  const now = Date.now();
  const due = await withQueue(async (queue) => {
    const next = [...queue, { ...event, at: now }].slice(-MAX_QUEUED);
    await browser.storage.local.set({ [USAGE_EVENT_QUEUE_KEY]: next });
    return next.length >= FLUSH_AT || now - (next[0]?.at ?? now) >= FLUSH_AFTER_MS;
  });
  if (due) {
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
      signal: AbortSignal.timeout(20_000), // Chrome stops a worker whose fetch waits 30 seconds
    });
    if (response.ok) await browser.storage.local.remove(USAGE_EVENT_QUEUE_KEY);
    else console.warn(`[usage] POST /gate/events failed (${response.status}); the queue is kept for the next flush.`);
  });
}
