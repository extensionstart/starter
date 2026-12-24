// The background: one module per concern, each registering its listeners at
// the top level. The imports run in order (migrations, the backend stack, auth,
// then the rest). `#backend` is the stack folder WXT_BACKEND picked at build
// time (wxt.config.ts), so a build carries one stack's SDK.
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

  // A new install opens your website's welcome page (siteConfig.urls.welcome),
  // so your site's analytics count installs. Left empty, it opens nothing.
  browser.runtime.onInstalled.addListener(({ reason }) => {
    const url = welcomeUrl();
    if (reason === "install" && url) void browser.tabs.create({ url });
  });

  // module:sidepanel:start
  // Without a popup, the toolbar icon opens the side panel. Chromium only:
  // Firefox has no sidePanel API.
  const { action } = browser.runtime.getManifest();
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: !action?.default_popup });
  // module:sidepanel:end
});
