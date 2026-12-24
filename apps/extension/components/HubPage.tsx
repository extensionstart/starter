import React from "react";
import ReactDOM from "react-dom/client";
import "~/assets/tailwind.css";
import "@extensionstart/ui/fonts.css";
import AccountHub from "@/components/account/AccountHub";
import AppProviders from "@/components/AppProviders";
import BroadcastBanner from "@/components/BroadcastBanner";
import PaywallOverlay from "@/components/PaywallOverlay"; // module:billing
import YourFeature from "@/components/YourFeature";
import { siteConfig } from "@/site.config";
import { connectHub } from "@/utils/hub-presence"; // module:billing

/**
 * The popup's and the side panel's page, mounted by each one's main.tsx:
 * your feature inside the hub's tabs, with the broadcast banner above them.
 * The side panel is as tall as the window, so the hub fills it; the popup
 * sizes to its content.
 */
export function mountHub(surface: "popup" | "sidepanel"): void {
  document.title = siteConfig.name; // screen readers announce it when the page opens
  // module:billing:start
  // Walls render over this page, and while it is open they stay off web
  // pages (utils/hub-presence.ts).
  connectHub(surface);
  // module:billing:end
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <AppProviders>
        <div className={surface === "sidepanel" ? "flex min-h-screen flex-col bg-background" : undefined}>
          <BroadcastBanner />
          <AccountHub>
            <YourFeature />
          </AccountHub>
        </div>
        <PaywallOverlay /> {/* module:billing */}
      </AppProviders>
    </React.StrictMode>,
  );
}
