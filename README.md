# ExtensionStart

A browser extension built on the ExtensionStart starter kit: WXT + React 19 + Tailwind 4, Manifest V3, with its own backend.

## Get started

```sh
pnpm install
pnpm create extstart   # the setup wizard: name, palette, backend, side panel, sign-in, billing, payments, on-page demo
pnpm dev               # builds apps/extension/.output/chrome-mv3-dev and rebuilds it as you edit
```

`pnpm dev` does not open a browser (`webExt.disabled` in `apps/extension/wxt.config.ts`). Load the build once: `chrome://extensions` → Developer mode → Load unpacked → `apps/extension/.output/chrome-mv3-dev`. From then on every edit reloads it.

The wizard removes what you didn't choose, writes `apps/extension/.env`, and can set up your backend project and payment provider. The [quickstart](https://extensionstart.com/docs/getting-started/quickstart/) walks through it.

## Make it yours

- Your product's UI and logic: `apps/extension/components/YourFeature.tsx` (the Home tab). Your first feature takes its place: rename it, as the `add-feature` recipe in `.claude/commands/` shows.
- Name, description, support email and links: `apps/extension/site.config.ts`.
<!-- module:billing:start -->
- What is free, limited or paid, and trials: `apps/extension/paywall.config.ts`. Plan names and the refund line: `pricing` in `site.config.ts`.
<!-- module:billing:end -->
- API URL, sign-in settings and feature switches: `apps/extension/.env` (`.env.example` explains every variable).
- Permissions and the manifest: `apps/extension/wxt.config.ts` (the manifest is generated from it).
- Your website, help center and privacy policy: `apps/site/src/site.ts` and `apps/site/src/content/help/`.

## How it fits together

- **The UI never calls your backend.** The extension's pages and on-page UI read `chrome.storage` and send typed messages (`apps/extension/utils/messaging.ts`) to the background service worker.
- **The background owns sessions and network calls.** `apps/extension/entrypoints/background/` has one module per concern (auth, billing, paywall, and so on). It holds the sign-in session, is the only place that sees an ID token, and writes the state the UI reads.
- **One backend stack per build.** `WXT_BACKEND` picks `entrypoints/background/firebase/` or `entrypoints/background/supabase/`, and each implements the same small contract in `entrypoints/background/backend.ts`. Everything else is shared.
<!-- module:billing:start -->
- **The server decides who has paid.** The API checks the user's token on every request. Payment webhooks are the only thing that grants a plan, prices are looked up on the server, and credits are spent there. The extension keeps a copy for the UI, never the final say.
<!-- module:billing:end -->

## Layout

- `apps/extension`: the extension (WXT). The manifest is generated from `wxt.config.ts`.
- `apps/site`: your website template (Astro, static): landing page, help center, Chrome-Web-Store-ready privacy and terms, changelog, and the welcome page every install opens. Rebrand it in `src/site.ts`.
- `packages/`: the kit's libraries (storage and messaging, auth, UI, and billing when it ships), one folder each. Each module carries a `module.json` that lists its files and permissions ([modules guide](https://extensionstart.com/docs/guides/modules/)).
<!-- module:backend-firebase:start -->
- `backend/functions`: the API, a Hono app on Firebase Cloud Functions. `backend/firebase-hosting`: the hosted pages (checkout return, sign-in fallback) and your website's host.
<!-- module:backend-firebase:end -->
<!-- module:backend-supabase:start -->
- `backend/supabase`: the API as a Supabase Edge Function (Hono), with the database schema and the checkout return pages.
<!-- module:backend-supabase:end -->
- `backend/payments`: the payment provider's product seeds and webhook setup, which the wizard's payments step runs.
- `tooling/`: shared lint and TypeScript config (`tooling/config`) and the `create-extstart` setup wizard (`tooling/create`).

## Checks and releases

Before you commit: `pnpm format`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm e2e` (the extension in a real Chromium). CI runs the same on every push.

To release: bump `version` in `apps/extension/wxt.config.ts`, then push a `v1.2.3` tag. `release.yml` runs CI and builds the store zips into a GitHub Release. When you are ready, run "Publish to stores" in the Actions tab with that tag to upload them. The one-time store and GitHub setup is in `.claude/commands/prep-store-submission.md`.

## The files at the root

You rarely edit these. Each has one job:

- `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`: the pnpm workspace (the root scripts, the package folders, the pinned versions and install safety settings).
- `.prettierignore`, `.editorconfig`: formatting (`pnpm format`; the settings are the `prettier` key in `package.json`).
- `eslint.config.js`: the lint rules for `packages/` (`pnpm lint`).
- `.nvmrc`: the Node version.
- `.gitignore`: what git never tracks, such as build output and `.env` files.
- `AGENTS.md`, `CLAUDE.md`, `.claude/commands/`, `.mcp.json`: instructions and recipes for AI coding agents (below).
- `.github/workflows/`: CI on every push (`ci.yml`), the store release on a version tag (`release.yml`), and the store upload you start by hand (`publish-to-stores.yml`).
- `LICENSE`: the kit's license in short (one developer per license, unlimited products, the kit itself never redistributed); the full terms are at [extensionstart.com/license](https://extensionstart.com/license/).
- `SECURITY.md`: where to report a security problem in the kit.

## AI agents

Agent instructions live in `AGENTS.md`, which Cursor, Codex and Copilot read as is; `CLAUDE.md` is a symlink to it for Claude Code. Tested agent recipes for common tasks live in `.claude/commands/`: slash commands in Claude Code, copy-paste prompts anywhere else. `.mcp.json` preconfigures the [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) server, which lets an agent drive a live Chrome to debug the extension. Claude Code picks it up on first run; see the [AI agents guide](https://extensionstart.com/docs/guides/ai-agents/).
