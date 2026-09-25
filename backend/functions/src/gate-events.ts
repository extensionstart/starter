/**
 * Server-side usage counters — pure parsing/aggregation, no I/O.
 *
 * The extension's paywall engine evaluates locally for UX, but local
 * counters can be wiped (reinstall) or forged (devtools). Events are
 * mirrored into usage/{uid} as a per-account record that survives both.
 * The kit does not read it back: card trials and credits are enforced on
 * the customer record; a server-side cap you add reads usage/{uid}.
 */

export type GateEventType = "action" | "feature" | "session";

export interface GateEventInput {
  type: GateEventType;
  name: string;
  /** Client-reported epoch ms — informational only, never trusted for auth. */
  at: number;
}

const EVENT_TYPES: ReadonlySet<string> = new Set(["action", "feature", "session"]);
const MAX_EVENTS_PER_REQUEST = 200;
const MAX_NAME_LENGTH = 64;

/** Parse an untrusted request body; malformed items are dropped, not fatal. */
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

/** One batch's increments: dotted counter paths ("actions.export"), as the Supabase RPC takes them. */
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
