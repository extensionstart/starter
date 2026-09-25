import { siteConfig } from "@/site.config";

/**
 * Where install opens the first-run tour: your website's welcome page
 * (siteConfig.urls.welcome), with the version and browser and nothing
 * identifying, since the tab opens without consent. `pnpm dev` builds send
 * v=dev, so your analytics can leave your own restarts out. Null while the
 * field is empty: install then opens no page.
 */
export function welcomeUrl(site: string = siteConfig.urls.welcome): string | null {
  if (!site) return null;
  const url = new URL(site);
  url.searchParams.set("v", import.meta.env.DEV ? "dev" : browser.runtime.getManifest().version);
  url.searchParams.set("b", import.meta.env.BROWSER);
  return url.href;
}

/**
 * The content-script exclude pattern for the website welcome page (the
 * extension opens it itself, like checkout), or null when unset.
 * "https://example.com/welcome/" → "https://example.com/welcome*".
 */
export function welcomeExcludePattern(site: string = siteConfig.urls.welcome): string | null {
  if (!site) return null;
  const url = new URL(site);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}*`;
}
