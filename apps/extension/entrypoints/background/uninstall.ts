/**
 * Uninstall survey — points runtime.setUninstallURL at the hosting page
 * (backend/firebase-hosting/public/uninstall.html) with anonymous context
 * in the query string: version, browser, days installed, coarse plan tier,
 * and the store-listing URL for the page's reinstall button. Never a uid or
 * email: the URL opens without consent at uninstall time, so anything
 * identifying would be a GDPR problem.
 *
 * Re-set on every worker start: Firefox doesn't persist the URL across
 * background restarts, and the days-installed number goes stale. The URL
 * hard-cap is 1023 chars (Chrome and Firefox); this one stays far under.
 * No manifest permission needed.
 */
import { siteConfig } from "@/site.config";

const HOSTING_URL = import.meta.env.WXT_FIREBASE_HOSTING_URL;
const INSTALLED_AT_KEY = "uninstallSurveyInstalledAt";
const DAY_MS = 86_400_000;

/** Coarse tier from the mirrored entitlements snapshot; billing may be pruned. */
function planTier(entitlements: unknown): string {
  if (typeof entitlements !== "object" || entitlements === null) return "free";
  const { paid, status } = entitlements as { paid?: unknown; status?: unknown };
  if (status === "trialing") return "trial";
  return paid === true ? "paid" : "free";
}

async function refreshUninstallUrl(): Promise<void> {
  // Unset until the buyer configures hosting — never point Chrome at a
  // placeholder origin. Also unset in dev builds: a dev uninstall is noise
  // in the survey, and the hosting page may not be deployed yet.
  if (!HOSTING_URL || import.meta.env.DEV) return;
  const stored = await browser.storage.local.get([INSTALLED_AT_KEY, "entitlements"]);
  let installedAt = stored[INSTALLED_AT_KEY] as number | undefined;
  if (installedAt === undefined) {
    installedAt = Date.now();
    await browser.storage.local.set({ [INSTALLED_AT_KEY]: installedAt });
  }
  const params = new URLSearchParams({
    v: browser.runtime.getManifest().version,
    b: import.meta.env.BROWSER,
    d: String(Math.max(0, Math.floor((Date.now() - installedAt) / DAY_MS))),
    p: planTier(stored["entitlements"]),
  });
  if (siteConfig.urls.storeListing) params.set("s", siteConfig.urls.storeListing);
  await browser.runtime.setUninstallURL(`${HOSTING_URL}/uninstall?${params.toString()}`);
}

void refreshUninstallUrl();
