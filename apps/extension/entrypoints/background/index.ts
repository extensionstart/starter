// Module-per-concern background. Import order matters:
// migrations → the backend stack → auth → entitlements → billing → prices →
// paywall → uninstall.
// `#backend` resolves to firebase/index.ts or supabase/index.ts at build
// time from WXT_BACKEND (wxt.config.ts alias): one stack per build.
import "./migrations";
import "#backend";
import "./auth";
import "./entitlements"; // module:billing
import "./billing"; // module:billing
import "./prices"; // module:billing
import "./paywall"; // module:billing
import "./uninstall"; // module:uninstall-feedback
import { welcomeUrl } from "@/utils/welcome";

export default defineBackground(() => {
  console.info("Background started", { id: browser.runtime.id });

  // First-run tour: your website's welcome page (siteConfig.urls.welcome),
  // so your site's analytics count installs. Unset, install opens nothing.
  browser.runtime.onInstalled.addListener(({ reason }) => {
    const url = welcomeUrl();
    if (reason === "install" && url) void browser.tabs.create({ url });
  });

  // module:sidepanel:start
  // Side panel setup, open on action click (Chromium-only API — the
  // `browser.sidePanel?.` guard keeps Firefox builds safe).
  if (browser.sidePanel?.setPanelBehavior) {
    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
  // module:sidepanel:end
});
