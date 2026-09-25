/**
 * Simple allow-all robots.txt + sitemap pointer. Stores and search engines
 * like a real site; nothing here should need customizing.
 */
import type { APIRoute } from "astro";
import { siteConfig } from "../site";

export const GET: APIRoute = () =>
  new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteConfig.url}/sitemap-index.xml\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
