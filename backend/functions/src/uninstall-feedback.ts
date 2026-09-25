/**
 * Uninstall-survey intake — pure parsing/sanitizing, no I/O.
 *
 * The uninstall page (backend/firebase-hosting/public/uninstall.html) posts
 * one submission per uninstall. Anonymous by design: no uid, no browsing
 * data; the optional metadata (version, browser, days installed) rides in
 * from the page's query string, which the background set via
 * runtime.setUninstallURL.
 */

export interface UninstallFeedback {
  /** One of the page's fixed reason IDs (free-form tolerated, capped). */
  reason: string;
  /** Optional free-text detail. */
  details: string | null;
  /** Extension version at uninstall time. */
  version: string;
  /** Browser the extension ran in (chrome | firefox | edge | unknown). */
  browser: string;
  /** Coarse plan tier at uninstall (free | trial | paid | unknown) — never a uid. */
  plan: string;
  /** Whole days between install and uninstall, -1 when unknown. */
  daysInstalled: number;
}

const MAX_REASON = 64;
const MAX_DETAILS = 2000;
const MAX_VERSION = 32;
const MAX_BROWSER = 16;
const MAX_PLAN = 16;
const MAX_DAYS = 10_000;

export function parseUninstallFeedback(body: unknown): UninstallFeedback | null {
  if (typeof body !== "object" || body === null) return null;
  const { reason, details, version, browser, plan, daysInstalled } = body as Record<string, unknown>;
  if (typeof reason !== "string" || reason.length === 0) return null;
  const days =
    typeof daysInstalled === "number" && Number.isInteger(daysInstalled) && daysInstalled >= 0
      ? Math.min(daysInstalled, MAX_DAYS)
      : -1;
  return {
    reason: reason.slice(0, MAX_REASON),
    details: typeof details === "string" && details.length > 0 ? details.slice(0, MAX_DETAILS) : null,
    version: typeof version === "string" && version.length > 0 ? version.slice(0, MAX_VERSION) : "unknown",
    browser: typeof browser === "string" && browser.length > 0 ? browser.slice(0, MAX_BROWSER) : "unknown",
    plan: typeof plan === "string" && plan.length > 0 ? plan.slice(0, MAX_PLAN) : "unknown",
    daysInstalled: days,
  };
}
