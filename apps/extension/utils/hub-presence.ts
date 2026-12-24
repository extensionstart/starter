/**
 * Whether a popup or side panel (a hub) is open right now. Each hub connects
 * a runtime port when it mounts (`connectHub`), and the port closing tells
 * the background it is gone. The background is the single writer of
 * `storage.local.hubOpen`; content scripts read it to keep walls off the page
 * while a hub shows the same wall.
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
 * Called once per page by mountHub (components/HubPage.tsx). The port closes
 * with the page, and also when the worker stops. The popup then reconnects,
 * so its close is still seen, and so does a side panel where the browser
 * does not report side panel closes. Chrome 142 and later do
 * (sidePanel.onClosed starts the worker), so there the side panel stays
 * disconnected until someone uses it again: it can be open all day, and each
 * reconnect would start the idle worker again.
 */
export function connectHub(surface: "popup" | "sidepanel"): void {
  const reconnect = surface === "popup" || browser.sidePanel?.onClosed === undefined;
  let connected = false;
  const connect = () => {
    if (connected) return;
    connected = true;
    const port = browser.runtime.connect({ name: HUB_PORT });
    port.onDisconnect.addListener(() => {
      connected = false;
      // The worker stopped (idle or an update) while the page is still open.
      // A page that is closing takes this timer with it.
      if (reconnect) setTimeout(connect, 250);
    });
  };
  connect();
  // Starts a stopped worker, which catches up on the plan and today's counts.
  window.addEventListener("focus", connect);
}
