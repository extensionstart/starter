/**
 * The UI's views of the two storage.local keys the background writes:
 *
 * - `access`: the Access snapshot (plan, trial, per-feature allowed,
 *   remaining and resetsAt, credits), recomputed on every auth, entitlement
 *   or usage change. Every hook and component reads it here.
 * - `paywall`: the active wall, set when one fires and removed when it is
 *   dismissed or no longer applies. It carries where it was raised
 *   (`origin`): the popup and side panel render every wall; a page renders
 *   only walls raised on its own tab or by the engine, and none while a
 *   popup or side panel is open.
 */
import { defineStorageView } from "@extensionstart/core-ext";
import type { Access, Wall, WallReason } from "./evaluator";

export const ACCESS_STORAGE_KEY = "access";
export const PAYWALL_STORAGE_KEY = "paywall";

function normalizeAccess(raw: unknown): Access | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  if (source["plan"] !== "free" && source["plan"] !== "pro") return null;
  if (typeof source["features"] !== "object" || source["features"] === null) return null;
  return raw as Access;
}

const WALL_REASONS: ReadonlySet<unknown> = new Set<WallReason>([
  "pro",
  "limit",
  "credits",
  "signin",
  "prompt",
  "trialEnded",
]);

/** A wall with a reason this build does not know (written by an older or newer one) is no wall. */
function normalizeWall(raw: unknown): Wall | null {
  if (typeof raw !== "object" || raw === null) return null;
  return WALL_REASONS.has((raw as Record<string, unknown>)["reason"]) ? (raw as Wall) : null;
}

export const accessSource = defineStorageView(ACCESS_STORAGE_KEY, normalizeAccess);
export const paywallSource = defineStorageView(PAYWALL_STORAGE_KEY, normalizeWall);
