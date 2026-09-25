/**
 * Whether a popup or side panel is open right now. The popup and side panel
 * connect a runtime port when they mount (`connectHub`), and the port
 * closing tells the background they are gone; the background is the single
 * writer of `storage.local.hubOpen`. Content scripts read it to keep walls
 * off the page while one of those surfaces shows the same wall, so the UI
 * is never doubled.
 */
import { defineStorageView } from "@extensionstart/core-ext";

export const HUB_PORT = "hub";
export const HUB_OPEN_KEY = "hubOpen";

/** The pages that connect as hubs, by path. */
export const HUB_PAGES = [
  "/popup.html",
  "/sidepanel.html", // module:sidepanel
];

export const hubOpenSource = defineStorageView(HUB_OPEN_KEY, (raw) => raw === true);

/**
 * Called once per page by mountHub (components/HubPage.tsx). The
 * port closes with the page. A service worker that stops drops the port
 * too: the popup reconnects so its close is still seen, and so does a side
 * panel where the browser does not report side panel closes. Chrome 142 and
 * later do (sidePanel.onClosed wakes the worker), so there the side panel
 * stays disconnected: it can be open all day, and each reconnect would
 * start the idle worker again.
 */
export function connectHub(surface: "popup" | "sidepanel"): void {
  const reconnect = surface === "popup" || browser.sidePanel?.onClosed === undefined;
  const connect = () => {
    const port = browser.runtime.connect({ name: HUB_PORT });
    port.onDisconnect.addListener(() => {
      // The worker went away (idle stop or update) while the page is still
      // open; a page that is closing takes this timer with it.
      if (reconnect) setTimeout(connect, 250);
    });
  };
  connect();
}
