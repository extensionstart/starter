// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";

import { siteConfig } from "./src/site";

// Fully static output — deploy `dist/` to any static host (Firebase
// Hosting, Netlify, Cloudflare Pages). The canonical origin comes from
// src/site.ts so rebranding stays a one-file edit.
export default defineConfig({
  site: siteConfig.url,
  output: "static",
  // /welcome/ is the extension's first-run page: new users only, not search.
  integrations: [sitemap({ filter: (page) => !page.includes("/welcome/") })],
  vite: {
    plugins: [tailwindcss()],
  },
});
