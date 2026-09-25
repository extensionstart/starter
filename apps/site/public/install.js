// Picks the install button's state from the visitor's browser. Loaded as a
// blocking script in <head> so <html data-browser> is set before first
// paint; the CSS in global.css shows the matching label and mark. Without
// this script every button stays "Add to Chrome".
(() => {
  const ua = navigator.userAgent;
  // iPadOS reports a desktop Mac; touch points give it away.
  const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  const mobile = navigator.userAgentData?.mobile ?? (/Android|iPhone|iPad|iPod|Mobile/.test(ua) || touchMac);
  const browser = mobile ? "mobile" : /Edg\//.test(ua) ? "edge" : /Firefox\//.test(ua) ? "firefox" : "chrome";
  document.documentElement.dataset.browser = browser;

  // Delegated so the listener can attach before the buttons exist.
  document.addEventListener("click", async (event) => {
    const link = event.target instanceof Element ? event.target.closest("[data-install]") : null;
    if (!link) return;
    if (browser === "mobile") {
      // Extensions install on desktop: send the page to the visitor's computer.
      event.preventDefault();
      const url = `${location.origin}/`;
      if (navigator.share) {
        await navigator.share({ title: document.title, url }).catch(() => {});
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        const label = link.querySelector("[data-share-label]");
        if (label) label.textContent = "Link copied";
      } catch {
        /* no clipboard either: the store link below still works */
        location.href = link.href;
      }
      return;
    }
    // Edge and Firefox get their own store when one is set.
    const own = link.getAttribute(`data-${browser}`);
    if (own) link.setAttribute("href", own);
  });
})();
