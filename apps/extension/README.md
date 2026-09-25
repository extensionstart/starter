# @extensionstart/extension

The browser extension: WXT + React 19 + Tailwind 4 (Material 3), built for
Chrome, Edge and Firefox from this folder. Start with the repo root's
`AGENTS.md` (architecture map, commands, MV3 pitfalls) and the guides at
https://extensionstart.com/docs.

- `pnpm dev` from the repo root, then load `.output/chrome-mv3` unpacked.
- `pnpm test` (unit, vitest) and `pnpm e2e` (Playwright against the built
  extension).
- Your product starts in `components/YourFeature.tsx`; the paywall
  decision lives in `paywall.config.ts`; names and links in
  `site.config.ts`.
