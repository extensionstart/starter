/**
 * Checkout/portal tab tracking for background/billing.ts.
 *
 * Close the checkout tab when the provider returns it to the success,
 * cancel or portal page. The page cannot close itself — window.close() only
 * works for script-opened windows, and the provider's redirect chain
 * disqualifies the tab — but WE created it, so the tabs API may remove it.
 * Tabs live in storage.session (falls back to local where session storage
 * is unavailable, e.g. Firefox MV2) so the handoff survives service-worker
 * restarts mid-checkout.
 */
const CHECKOUT_TABS_KEY = "billing:checkoutTabs";
const RETURN_PAGES = ["success", "cancel", "portal"];
const RETURN_PATH_RE = /\/(success|cancel|portal)(\.html)?$/;
const RETURN_PAGE_LINGER_MS = 1500; // long enough to read the confirmation

/**
 * The same paths as RETURN_PATH_RE, as navigation filters: the browser wakes
 * the worker only for a page that ends in one of them, never for the rest
 * of the user's browsing.
 */
const RETURN_PAGE_FILTERS = RETURN_PAGES.flatMap((page) => [
  { pathSuffix: `/${page}` },
  { pathSuffix: `/${page}.html` },
]);

/** A tab we opened, and the provider origin it was opened on. */
interface CheckoutTab {
  id: number;
  origin: string;
}

/** The origin of a URL whose path is a /success, /cancel or /portal page; null otherwise. */
function returnPageOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return RETURN_PATH_RE.test(parsed.pathname) ? parsed.origin : null;
  } catch {
    return null;
  }
}

/**
 * True for our return page: a /success, /cancel or /portal path on another
 * origin than the provider's page the tab was opened on. The origin check
 * keeps provider pages with the same path (Polar's customer portal lives at
 * /<org>/portal) open.
 */
export function isReturnPage(url: string, openedOrigin: string): boolean {
  const origin = returnPageOrigin(url);
  return origin !== null && origin !== openedOrigin;
}

function tabStore() {
  return browser.storage.session ?? browser.storage.local;
}
async function readCheckoutTabs(): Promise<CheckoutTab[]> {
  const stored = await tabStore().get(CHECKOUT_TABS_KEY);
  const tabs = stored[CHECKOUT_TABS_KEY];
  return Array.isArray(tabs)
    ? tabs.filter(
        (tab): tab is CheckoutTab =>
          typeof tab === "object" && tab !== null && typeof tab.id === "number" && typeof tab.origin === "string",
      )
    : [];
}
async function writeCheckoutTabs(tabs: CheckoutTab[]) {
  await tabStore().set({ [CHECKOUT_TABS_KEY]: tabs });
}

/** Open `url` in a new tab and track it for auto-close on return. */
export async function openTrackedCheckoutTab(url: string): Promise<void> {
  const tab = await browser.tabs.create({ url });
  if (tab.id === undefined) return;
  // A tab closed before it returned is dropped here rather than by a
  // tabs.onRemoved listener, which would wake the worker for every tab the
  // user closes.
  const tracked = await Promise.all(
    (await readCheckoutTabs()).map((open) =>
      browser.tabs.get(open.id).then(
        () => open,
        () => null,
      ),
    ),
  );
  const stillOpen = tracked.filter((open) => open !== null);
  await writeCheckoutTabs([...stillOpen, { id: tab.id, origin: new URL(url).origin }]);
}

/**
 * Register the navigation listener. Call at the TOP LEVEL of a background
 * module so it re-registers on every SW wake — a checkout that outlives the
 * worker still gets its tab closed.
 */
export function registerCheckoutTabAutoClose(): void {
  browser.webNavigation.onCommitted.addListener(
    ({ tabId, frameId, url }) => {
      if (frameId !== 0) return;
      void (async () => {
        const tabs = await readCheckoutTabs();
        const tracked = tabs.find((tab) => tab.id === tabId);
        if (!tracked || !isReturnPage(url, tracked.origin)) return;
        await writeCheckoutTabs(tabs.filter((tab) => tab.id !== tabId));
        setTimeout(() => void browser.tabs.remove(tabId).catch(() => {}), RETURN_PAGE_LINGER_MS);
      })();
    },
    { url: RETURN_PAGE_FILTERS },
  );
}
