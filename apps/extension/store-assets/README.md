# Store-asset kit

Everything the Chrome Web Store, AMO and Edge Add-ons listings need, rendered
from HTML templates with the kit's colors and its bundled Google Sans (no
CDN).

```sh
pnpm --filter @extensionstart/extension store-assets
```

writes pixel-exact PNGs to `store-assets/out/` (gitignored):

| File | Size | Store slot |
| --- | --- | --- |
| `screenshot-{1-5}-*.png` | 1280×800 | Screenshots (all three stores) |
| `promo-tile-small-440x280.png` | 440×280 | CWS small promo tile |
| `promo-marquee-1400x560.png` | 1400×560 | CWS marquee promo tile |

Uses the Playwright already installed for e2e. If the browser binary is
missing: `pnpm --filter @extensionstart/extension exec playwright install chromium`.

## Dropping in real screenshots

Each 1280×800 screenshot is a headline, a subline and a browser frame with
a slot for a real UI capture. Until you provide one, the slot shows the
file name it waits for (fine for drafts, not for a real listing).

1. Capture the real UI: the popup, the side panel, or the status card on a
   page (`page.screenshot()` in a Playwright script works too).
2. Save it as `store-assets/shots/<name>.png`: `hero.png`, `auth.png`,
   `paywall.png`, `onpage.png`, `settings.png`. The marquee tile uses
   `hero.png` too. Aim for about 1000×620 or larger; the slot crops from
   the top edge.
3. Re-run `pnpm store-assets`.

## Editing copy and colors

- Each screenshot's headline and subline is its entry in `TARGETS` in
  `generate.mjs`. The name, description and paid plan name are read from
  `site.config.ts`. Keep claims truthful: stores reject listings that
  promise features the extension does not ship.
- `templates/store.css` carries the palette's colors, each marked with its
  token. The setup wizard's `--palette` rewrites them with the rest of the
  kit.
- A new screenshot is one more `screenshot(…)` entry in `TARGETS`.
