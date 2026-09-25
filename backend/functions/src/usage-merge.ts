import type { UsageIncrements } from "./gate-events.js";

/**
 * The usage/{uid} set-merge for one /gate/events batch on Firestore (the
 * Supabase stack's increment_usage RPC does the same). The counters go in
 * as nested maps ({ actions: { export: inc(2) } }) because set() takes a
 * dotted key as one literal field name, not a path; merge then adds to
 * what is there. lastEventAt is written only when this batch is newer than
 * the stored one, the max the Supabase RPC keeps.
 * @param increment the store's atomic increment (FieldValue.increment)
 */
export function usageMerge<T>(
  increments: UsageIncrements,
  previousLastEventAt: unknown,
  increment: (by: number) => T,
): Record<string, unknown> {
  const merge: Record<string, unknown> = {};
  for (const [path, count] of Object.entries(increments.counts)) {
    const dot = path.indexOf(".");
    const group = (merge[path.slice(0, dot)] ??= {}) as Record<string, T>;
    group[path.slice(dot + 1)] = increment(count);
  }
  if (increments.sessions > 0) merge["sessions"] = increment(increments.sessions);
  const previous = typeof previousLastEventAt === "number" ? previousLastEventAt : 0;
  if (increments.lastEventAt > previous) merge["lastEventAt"] = increments.lastEventAt;
  return merge;
}
