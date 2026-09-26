# ExtensionStart

A browser extension built on the ExtensionStart starter kit: WXT + React 19 + Tailwind 4, Manifest V3, with its own backend.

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
<!-- module:billing:start -->
- `backend/payments`: the payment provider's product seeds and webhook setup, which the wizard's payments step runs.
<!-- module:billing:end -->
- `tooling/`: shared lint and TypeScript config (`tooling/config`) and the `create-extstart` setup wizard (`tooling/create`).

## Commands

```sh
pnpm install
pnpm create extstart   # the setup wizard: name, palette, backend, side panel, sign-in, billing, payments
pnpm dev
```

Your product starts in `apps/extension/components/YourFeature.tsx`; names, links and store copy live in `apps/extension/site.config.ts`.
<!-- module:billing:start -->
What is free, limited or paid lives in `apps/extension/paywall.config.ts`.
<!-- module:billing:end -->

Before you commit: `pnpm format`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm e2e` (the extension against a real Chromium). The wizard writes `apps/extension/.env`; the variables are in the [env reference](https://extensionstart.com/docs/reference/env/).

To release: bump `version` in `apps/extension/wxt.config.ts`, then push a `v1.2.3` tag. `release.yml` runs CI, builds the store zips and waits for your approval before it uploads. The one-time store and GitHub setup is in `.claude/commands/prep-store-submission.md`.

## The files at the root

You rarely edit these. Each has one job:

- `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`: the pnpm workspace (the root scripts, the package folders, the pinned versions and install safety settings).
- `.prettierignore`, `.editorconfig`: formatting (`pnpm format`; the settings are the `prettier` key in `package.json`).
- `eslint.config.js`: the lint rules for `packages/` (`pnpm lint`).
- `.nvmrc`: the Node version.
- `.gitignore`: what git never tracks, such as build output and `.env` files.
- `AGENTS.md`, `CLAUDE.md`, `.claude/commands/`, `.mcp.json`: instructions and recipes for AI coding agents (below).
- `.github/workflows/`: CI on every push (`ci.yml`) and the store release on a version tag (`release.yml`).

## AI agents

Agent instructions live in `AGENTS.md`, which Cursor, Codex and Copilot read as is; `CLAUDE.md` is a symlink to it for Claude Code. Tested agent recipes for common tasks live in `.claude/commands/`: slash commands in Claude Code, copy-paste prompts anywhere else. `.mcp.json` preconfigures the [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) server, which lets an agent drive a live Chrome to debug the extension. Claude Code picks it up on first run; see the [AI agents guide](https://extensionstart.com/docs/guides/ai-agents/).
