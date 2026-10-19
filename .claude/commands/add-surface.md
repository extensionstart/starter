---
description: Add a new WXT entrypoint (extension page or content script) following kit conventions
argument-hint: surface name + kind, e.g. "stats page" or "reader content script"
---

Add a new extension surface: **$ARGUMENTS**

WXT generates `manifest.json` from the `apps/extension/entrypoints/` directory tree and
`apps/extension/wxt.config.ts`. Never hand-edit a manifest.

**For a page surface** (popup-style HTML page):
1. Create `apps/extension/entrypoints/<name>/index.html` (copy `entrypoints/popup/index.html`)
   and `main.tsx`, modeled on `mountHub` in `apps/extension/components/HubPage.tsx`.
2. In `main.tsx`: import `"~/assets/tailwind.css"` and `"@extensionstart/ui/fonts.css"`, and wrap
   the tree in `<AppProviders>` (theme, toasts, error boundary).
   <!-- module:billing:start -->
   Mount `<PaywallOverlay />` so the paywall renders on this surface too (it reads
   `storage.local.paywall`). If the account hub lives on this page, as on the popup, also
   call `connectHub` and add the page's path to `HUB_PAGES` (both in
   `utils/hub-presence.ts`): walls then stay off web pages while it is open.
   <!-- module:billing:end -->
3. UI reads state from storage through the hooks in `apps/extension/hooks/` (`useAuth`, …),
   never the backend SDK directly, never with an ID token.

**For a content script:**
1. Create `apps/extension/entrypoints/<name>.content/index.tsx`:
   ```tsx
   import "~/assets/tailwind.css";
   import { OWN_PAGES } from "@/utils/own-pages";
   import { mountShadowUi } from "@/utils/shadow-ui";

   export default defineContentScript({
     matches: ["https://example.com/*"],
     excludeMatches: [...OWN_PAGES],
     cssInjectionMode: "ui",
     async main(ctx) {
       await mountShadowUi(ctx, { name: "<name>-ui", render: () => <MyFeature /> });
     },
   });
   ```
   `OWN_PAGES` (`apps/extension/utils/own-pages.ts`) keeps on-page UI off the pages the
   extension opens itself: Google sign-in, the checkout pages, your hosted pages and the
   welcome page, where it would block the user mid-flow.
2. Narrow `matches` to the sites the feature actually needs (broad matches are the
   biggest review-time escalator). Prefer `activeTab` + programmatic injection for
   user-invoked features. Set `cssInjectionMode: "ui"`.
3. Mount UI only through `mountShadowUi` from `@/utils/shadow-ui`, never raw
   `createShadowRootUi`. It pins font-size, applies our theme class (host page classes
   must not decide our theme), and passes `render` the container for portals and toasts.
4. SPA navigation: `ctx.addEventListener(window, "wxt:locationchange", …)`, never
   monkey-patched pushState. DOM watching: `observeDom` from `@/utils/observe`.
   Page DOM writes: DOM APIs only (innerHTML sinks are lint-banned).
5. The MAIN world is the last resort; if you need it, use `@/utils/page-bridge.ts` for
   postMessage.

**Both kinds:**
- Guard Chromium-only APIs for Firefox builds (`browser.sidePanel?.…`); Firefox has no
  `offscreen`/`sidePanel`/`getAuthToken`.
- A new `chrome.*` API needs its permission in `wxt.config.ts` and the owning
  `module.json` before the code lands: run /add-permission (a missing permission kills the
  entire background graph; the e2e suite guards this).
- Give the surface a `module.json` under `apps/extension/modules/<id>/` that owns its
  files and permissions (shape: `tooling/config/module.schema.json`; example:
  `apps/extension/modules/broadcasts/module.json`). See
  https://extensionstart.com/docs/guides/modules/.
- Add an e2e assertion for the new surface (at minimum: it loads and the background
  answers a message), in a spec of its own (`apps/extension/e2e/<id>.spec.ts`, listed in
  the module's `files`, so it goes with the module) or in `e2e/extension.spec.ts`.

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
