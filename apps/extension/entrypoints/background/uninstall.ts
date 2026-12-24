/**
 * Points runtime.setUninstallURL at the uninstall survey on your Firebase
 * Hosting (backend/firebase-hosting/public/uninstall.html). The query string
 * carries only anonymous context: version, browser, days installed, a coarse
 * plan tier, and the store listing for the page's reinstall button. Never a
 * uid or email: the page opens without consent, so anything identifying
 * would be a GDPR problem. Firefox asks the user before an extension may
 * send even that anonymous context, so there only the listing goes along.
 *
 * Set again on every worker start: Firefox forgets the URL when its
 * background restarts, and the days-installed count goes stale. Browsers cap
 * the URL at 1023 characters; this one stays well under. No permission needed.
 */
import { siteConfig } from "@/site.config";
import { FIREBASE_HOSTING_URL as HOSTING_URL } from "@/utils/urls";

const INSTALLED_AT_KEY = "uninstallSurveyInstalledAt";
const DAY_MS = 86_400_000;

/** The coarse plan tier, read raw from the mirrored entitlements: the billing module may be pruned. */
function planTier(entitlements: unknown): string {
  if (typeof entitlements !== "object" || entitlements === null) return "free";
  const { paid, status } = entitlements as { paid?: unknown; status?: unknown };
  if (status === "trialing") return "trial";
  return paid === true ? "paid" : "free";
}

async function refreshUninstallUrl(): Promise<void> {
  // Skipped until Hosting is configured (never point the browser at a
  // placeholder origin), and in dev builds, where an uninstall is noise in
  // the survey.
  if (!HOSTING_URL || import.meta.env.DEV) return;
  const stored = await browser.storage.local.get([INSTALLED_AT_KEY, "entitlements"]);
  let installedAt = stored[INSTALLED_AT_KEY] as number | undefined;
  if (installedAt === undefined) {
    installedAt = Date.now();
    await browser.storage.local.set({ [INSTALLED_AT_KEY]: installedAt });
  }
  const params = new URLSearchParams();
  if (import.meta.env.BROWSER !== "firefox") {
    params.set("v", browser.runtime.getManifest().version);
    params.set("b", import.meta.env.BROWSER);
    params.set("d", String(Math.max(0, Math.floor((Date.now() - installedAt) / DAY_MS))));
    params.set("p", planTier(stored["entitlements"]));
  }
  if (siteConfig.urls.storeListing) params.set("s", siteConfig.urls.storeListing);
  await browser.runtime.setUninstallURL(`${HOSTING_URL}/uninstall?${params.toString()}`);
}

void refreshUninstallUrl();
