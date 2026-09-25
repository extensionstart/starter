/**
 * Broadcasts — console-authored announcements delivered without a
 * store review (remote DATA is CWS-exempt; remote code never is).
 *
 * Firestore `broadcasts/{id}` (public read-only, see firestore.rules):
 *   message      string   — banner text
 *   level        string   — info | warning | promo (styling only)
 *   link         string?  — optional https URL ("Learn more")
 *   activeFrom   number?  — epoch ms; hidden before this
 *   activeUntil  number?  — epoch ms; hidden after this
 *   minVersion   string?  — only shown on extension versions >= this
 *
 * The background mirrors the collection into storage.local.broadcasts;
 * dismissals are per-message and local (storage.local.broadcastDismissals).
 */

export type BroadcastLevel = "info" | "warning" | "promo";

export interface Broadcast {
  id: string;
  message: string;
  level: BroadcastLevel;
  link: string | null;
  activeFrom: number | null;
  activeUntil: number | null;
  minVersion: string | null;
}

export const BROADCASTS_STORAGE_KEY = "broadcasts";
export const BROADCAST_DISMISSALS_KEY = "broadcastDismissals";

const LEVELS: ReadonlySet<string> = new Set(["info", "warning", "promo"]);

export function normalizeBroadcast(id: string, raw: unknown): Broadcast | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source["message"] !== "string" || source["message"].length === 0) return null;
  const link = typeof source["link"] === "string" ? source["link"] : null;
  return {
    id,
    message: source["message"],
    level:
      typeof source["level"] === "string" && LEVELS.has(source["level"]) ? (source["level"] as BroadcastLevel) : "info",
    // Only https links — a broadcast must never become a javascript: vector.
    link: link !== null && link.startsWith("https://") ? link : null,
    activeFrom: typeof source["activeFrom"] === "number" ? source["activeFrom"] : null,
    activeUntil: typeof source["activeUntil"] === "number" ? source["activeUntil"] : null,
    minVersion: typeof source["minVersion"] === "string" ? source["minVersion"] : null,
  };
}

/** Dotted-version compare: -1 | 0 | 1 (missing segments count as 0). */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function isBroadcastActive(
  broadcast: Broadcast,
  now: number,
  extensionVersion: string,
  dismissedIds: readonly string[],
): boolean {
  if (dismissedIds.includes(broadcast.id)) return false;
  if (broadcast.activeFrom !== null && now < broadcast.activeFrom) return false;
  if (broadcast.activeUntil !== null && now > broadcast.activeUntil) return false;
  if (broadcast.minVersion !== null && compareVersions(extensionVersion, broadcast.minVersion) < 0) return false;
  return true;
}
