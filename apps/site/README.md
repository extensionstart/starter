# Your extension's website

This is **your extension's** public website: the landing page you link from
your Chrome Web Store listing, plus the privacy-policy URL the store
requires, and the welcome page the extension opens on install. It is
deliberately minimal: a handful of pages, one config file, near-zero
JavaScript (a theme toggle and the install button's browser pick), and the
same design tokens and fonts as the extension.

## Customize (in order)

1. **`src/site.ts`**: name, tagline, canonical URL, support email, store
   links, and every section of the landing page: hero, how it works,
   feature rows, plans, reviews, FAQ, closing band. Everything on the site
   reads from here. It ships with sample copy for an AI side-panel
   assistant; replace it with yours. Rating, users, and reviews ship empty
   and their parts stay hidden until you fill them in.
2. **`public/screenshots/`**: your Chrome Web Store screenshots. The first
   one sits in the hero inside a drawn browser window; the feature rows
   crop the others (`crop` in `site.ts` picks the part in view). 1280x800
   works; 2560x1600 is sharper.
3. **`src/pages/privacy.astro`**: replace every highlighted
   `[FILL IN: …]` placeholder. The setup wizard already removed the parts
   your answers ruled out. This page becomes your Chrome Web Store
   privacy-policy URL.
4. **`src/pages/terms.astro`**: the same, shorter.
5. **`public/favicon.svg`**: replace it with your extension's icon.
6. Colors: the site imports the extension's palette from
   `packages/ui/palettes/`. The setup wizard's color question (`--palette`)
   switches both apps at once.
7. **`src/content/help/*.md`**: the help center at `/help/`, with starter
   articles for getting started, your account, privacy and
   troubleshooting (and plans and billing when the extension sells one).
   Replace every highlighted `[FILL IN]`, delete what your extension
   doesn't have, add an article by adding a Markdown file (`order` sorts
   the index). The extension's "Help & support" item opens it once
   `urls.docs` in its `site.config.ts` is `https://<your-site>/help/`.
8. **`src/pages/welcome.astro`**: the first-run page, one screen with no
   scroll. The extension opens it on install once `urls.welcome` in its
   `site.config.ts` is `https://<your-site>/welcome/`.
<!-- module:backend-firebase:start -->
   The setup wizard's Firebase step points both at your Hosting site.
<!-- module:backend-firebase:end -->
   Every install arrives with `?v=<version>&b=<browser>` (`v=dev` from
   `pnpm dev`), so the analytics you add to `src/layouts/Layout.astro`
   count installs. It stays out of search results and the sitemap.

## The install button

Every install button links to `urls.chromeWebStore` and says "Coming soon"
while it is empty. `public/install.js` adapts it to the visitor's browser:
Edge gets "Add to Edge" (your `urls.edgeAddons` listing, or the Chrome Web
Store, which Edge installs from), Firefox gets "Add to Firefox" when
`urls.firefoxAddons` is set, and phones get "Send to my computer", which
opens the share sheet with the site's address. Without the script every
button stays "Add to Chrome".

## Commands

```sh
pnpm --filter @extensionstart/site dev        # local dev server
pnpm --filter @extensionstart/site build      # static output in dist/
pnpm --filter @extensionstart/site preview    # preview the built site
```

## Deploy

`astro build` emits a fully static `dist/`. Deploy it anywhere static:

<!-- module:backend-firebase:start -->
- **Firebase stack**: the backend's Hosting site already serves this
  website. `pnpm firebase:deploy` in `backend/functions` builds it and
  stages it next to the sign-in, checkout and uninstall pages
  (`backend/firebase-hosting/stage.mjs`). Don't deploy `dist` to that site
  on its own: it would replace those pages.
<!-- module:backend-firebase:end -->
- **Netlify / Cloudflare Pages / Vercel**: point the build at
  `pnpm --filter @extensionstart/site build`, publish `apps/site/dist`.

After deploying, set `url` in `src/site.ts` to the real origin and rebuild
(sitemap, robots.txt, and canonical URLs derive from it).

Don't need a full website? Keep at least the privacy page: the Chrome Web
Store asks for a privacy policy URL.
