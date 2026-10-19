# Store-asset kit

Everything the Chrome Web Store, AMO and Edge Add-ons listings need, rendered
from HTML templates with the kit's colors and its bundled Google Sans (no
CDN), around captures of your real UI.

```sh
pnpm build                  # the extension with your .env
pnpm store-assets:capture   # your UI → store-assets/shots/
pnpm store-assets           # the listing images → store-assets/out/
```

(From the repo root; in `apps/extension`, the same scripts.) `store-assets`
writes pixel-exact PNGs to `store-assets/out/` (gitignored):

| File | Size | Store slot |
| --- | --- | --- |
| `screenshot-{n}-*.png` | 1280×800 | Screenshots (all three stores) |
| `promo-tile-small-440x280.png` | 440×280 | CWS small promo tile |
| `promo-marquee-1400x560.png` | 1400×560 | CWS marquee promo tile |

Uses the Playwright already installed for e2e. If the browser binary is
missing: `pnpm --filter @extensionstart/extension exec playwright install chromium`.

## What the capture takes

`store-assets:capture` loads the built extension (`.output/chrome-mv3`) in
a fresh browser and opens your website, `url` in `apps/site/src/site.ts`
(from its build in `apps/site/dist` when there is one, else live). It
saves into `store-assets/shots/`:

| Shot | What |
| --- | --- |
| `page.png` | your website, the page behind every popup screen |
| `hero.png` | the popup's Home tab |
| `auth.png` | the Account tab, signed out (needs the backend in `.env`) |
| `paywall.png` | the plan picker with your provider's prices (billing, a deployed API) |
| `settings.png` | the Settings tab |
| `onpage.png` | the page with the on-page demo's card, while the clone has it |

Popup screens are 360 px wide at their real height, at twice the pixels.
`pnpm store-assets` hangs each one under the toolbar icon of a browser
frame, over `page.png`, at the size it has in a 1280 px wide window, and
the frame's address bar shows your site's address. `--dark` captures the
dark theme (`pnpm store-assets:capture --dark`).

## Your own screens

The captures show the kit's screens; your feature at work sells it best.
Any PNG in `store-assets/shots/` named after a `SCREENSHOTS` entry in
`generate.mjs` fills that slot:

- An image narrower than 1000 px is a popup screen: capture the popup at
  360 px wide (a `page.screenshot()` in a Playwright script, as
  `capture.mjs` does), and it hangs over `page.png` at its real size.
- A wider image is a whole page (1280×800, or 2560×1600 for sharpness)
  and fills the frame, cropped from the top edge.

A new screenshot is one more `screenshot(…)` entry in `SCREENSHOTS`.
Until a slot's file exists, it shows the file name it waits for (fine for
drafts, not for a real listing).

## Editing copy and colors

- Each screenshot's headline and subline is its entry in `SCREENSHOTS` in
  `generate.mjs`, and the marquee's chips are `CHIPS` there. The name,
  description and paid plan name are read from `site.config.ts`. Keep
  claims truthful: stores reject listings that promise features the
  extension does not ship.
- `templates/store.css` carries the palette's colors, each marked with its
  token. The setup wizard's `--palette` rewrites them with the rest of the
  kit.
