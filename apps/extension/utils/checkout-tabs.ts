/**
 * Closes the checkout or portal tab that background/billing.ts opened once
 * the provider sends it back to our success, cancel or portal page. The page
 * cannot close itself (window.close() only works in a window a script
 * opened, and the provider's redirects rule that out), but the extension
 * created the tab, so it may remove it. The tracked tabs live in
 * storage.session (storage.local where there is none, as in Firefox MV2), so
 * a checkout survives a worker restart.
 */
const CHECKOUT_TABS_KEY = "billing:checkoutTabs";
const RETURN_PAGES = ["success", "cancel", "portal"];
const RETURN_PATH_RE = /\/(success|cancel|portal)(\.html)?$/;
const RETURN_PAGE_LINGER_MS = 1500; // long enough to read the confirmation

/**
 * The same paths as RETURN_PATH_RE, as navigation filters: the browser starts
 * the worker only for a page that ends in one of them, never for the rest of
 * the user's browsing.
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
 * keeps a provider's own page with the same path (a customer portal at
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
 * Registers the navigation listener. Call it at the top level of a background
 * module, so it is registered on every worker start and a checkout that
 * outlives the worker still gets its tab closed.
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
        // A short delay within this wake; the user may have closed the tab already.
        setTimeout(() => void browser.tabs.remove(tabId).catch(() => {}), RETURN_PAGE_LINGER_MS);
      })();
    },
    { url: RETURN_PAGE_FILTERS },
  );
}
