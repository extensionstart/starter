/**
 * Parses and totals the paywall events POST /gate/events receives. The
 * extension counts uses locally for the UX, and a reinstall or devtools can
 * reset those counters, so each account's events also land in a server
 * usage record. The kit only records it (card trials and credits are
 * enforced on the customer record); a server-side cap you add reads it.
 */

export type GateEventType = "action" | "feature" | "session";

export interface GateEventInput {
  type: GateEventType;
  name: string;
  /** Epoch ms as the client reports it: informational, never trusted. */
  at: number;
}

const EVENT_TYPES: ReadonlySet<string> = new Set(["action", "feature", "session"]);
const MAX_EVENTS_PER_REQUEST = 200;
const MAX_NAME_LENGTH = 64;

/** The events in an untrusted request body. Malformed items are dropped, not fatal. */
export function parseGateEvents(body: unknown): GateEventInput[] {
  if (typeof body !== "object" || body === null) return [];
  const events = (body as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  const parsed: GateEventInput[] = [];
  for (const item of events.slice(0, MAX_EVENTS_PER_REQUEST)) {
    if (typeof item !== "object" || item === null) continue;
    const { type, name, at } = item as Record<string, unknown>;
    if (typeof type !== "string" || !EVENT_TYPES.has(type)) continue;
    if (typeof name !== "string" || name.length === 0 || name.length > MAX_NAME_LENGTH) continue;
    parsed.push({
      type: type as GateEventType,
      name,
      at: typeof at === "number" && Number.isFinite(at) ? at : 0,
    });
  }
  return parsed;
}

/** One batch's increments, keyed by dotted counter path ("actions.export") as the stores take them. */
export interface UsageIncrements {
  counts: Record<string, number>;
  sessions: number;
  lastEventAt: number;
}

export function aggregateEvents(events: GateEventInput[]): UsageIncrements {
  const counts: Record<string, number> = {};
  let sessions = 0;
  let lastEventAt = 0;
  for (const event of events) {
    if (event.type === "session") sessions += 1;
    else {
      const key = `${event.type}s.${event.name}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    if (event.at > lastEventAt) lastEventAt = event.at;
  }
  return { counts, sessions, lastEventAt };
}
