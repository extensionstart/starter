import React from "react";
import ReactDOM from "react-dom/client";
import "~/assets/tailwind.css";
import "@extensionstart/ui/fonts.css";
import AccountHub from "@/components/account/AccountHub";
import AppProviders from "@/components/AppProviders";
import BroadcastBanner from "@/components/BroadcastBanner"; // module:broadcasts
import PaywallOverlay from "@/components/PaywallOverlay"; // module:paywall
import YourFeature from "@/components/YourFeature";
import { connectHub } from "@/utils/hub-presence"; // module:paywall

/**
 * The popup's and the side panel's page, mounted by each one's main.tsx:
 * your feature inside the hub's tabs, the broadcast banner above them, and
 * the walls over everything. The side panel is as tall as the window, so
 * the hub fills it; the popup sizes to its content.
 */
export function mountHub(surface: "popup" | "sidepanel"): void {
  // Walls stay off the page while this surface is open (utils/hub-presence.ts).
  connectHub(surface); // module:paywall
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <AppProviders>
        <div className={surface === "sidepanel" ? "flex min-h-screen flex-col bg-background" : undefined}>
          <BroadcastBanner /> {/* module:broadcasts */}
          <AccountHub>
            <YourFeature />
          </AccountHub>
        </div>
        <PaywallOverlay /> {/* module:paywall */}
      </AppProviders>
    </React.StrictMode>,
  );
}
