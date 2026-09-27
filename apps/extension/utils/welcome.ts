import { siteConfig } from "@/site.config";

/**
 * The page a new install opens: your website's welcome page
 * (siteConfig.urls.welcome), tagged with the version and browser and nothing
 * identifying, since the tab opens without consent. `pnpm dev` builds send
 * v=dev, so your analytics can leave out your own reloads. Null while the
 * field is empty: then install opens no page.
 */
export function welcomeUrl(): string | null {
  const site: string = siteConfig.urls.welcome;
  if (!site) return null;
  const url = new URL(site);
  url.searchParams.set("v", import.meta.env.DEV ? "dev" : browser.runtime.getManifest().version);
  url.searchParams.set("b", import.meta.env.BROWSER);
  return url.href;
}

/**
 * The content script's exclude pattern for the welcome page (the extension
 * opens it itself), or null while it is unset.
 * "https://example.com/welcome/" → "https://example.com/welcome*".
 */
export function welcomeExcludePattern(): string | null {
  const site: string = siteConfig.urls.welcome;
  if (!site) return null;
  const url = new URL(site);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}*`;
}
