# ExtensionStart

<!-- module:starter-repo:start -->
A free, open-source starter kit for browser extensions that charge money. You get a working Manifest V3 extension with sign-in, payments, a paywall that follows Chrome Web Store policy, and a backend you own, plus a setup wizard that removes what you don't use.

![pnpm create extstart my-extension runs the setup wizard; the extension's popup then counts free uses and opens the plan picker](https://extensionstart.com/media/first-run-960x540.gif)

## Try it in two minutes

No accounts needed, only Node 22.13+ and pnpm 11+:

```sh
pnpm create extstart my-extension --yes
cd my-extension
pnpm dev
```

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `my-extension/apps/extension/.output/chrome-mv3-dev`. The popup runs: the free action counts down its free uses, the premium one asks for sign-in, and the Account tab names the file that turns sign-in on.

`--yes` takes every default (Firebase, Stripe, the sample paywall) and skips the cloud steps. Connect them when you are ready, from inside the folder:

```sh
pnpm create extstart --firebase         # creates your Firebase project and turns on sign-in
pnpm create extstart --payments-setup   # Stripe products and webhook, in test mode
```

## Set it up for your extension

```sh
pnpm create extstart my-extension
```

Without `--yes`, the setup wizard asks a few questions (name, color palette, backend, side panel, sign-in, free or paid, payment provider), removes what you don't use, then creates your Firebase or Supabase project and sets up payments. The [quickstart](https://extensionstart.com/docs/getting-started/quickstart/) walks through it, and the [demo extension](https://chromewebstore.google.com/detail/extensionstart-demo-exten/kelbnhfpnbmlnhgpffcelllgdflapnbn) shows the result in the Chrome Web Store.

Made your copy with **Use this template**? Clone it, then run `pnpm install` and `pnpm create extstart` inside it.

## What is inside

- **Extension:** WXT, React 19, Tailwind 4 and Material 3 components; popup and side panel; builds for Chrome, Firefox and Edge.
- **Sign-in:** Google (through `chrome.identity`) and email, with the session kept in the background service worker.
- **Payments:** Stripe, or Polar and Paddle (beta), with subscriptions, lifetime plans and credits. Entitlements are written by the payment webhook on your server, never decided by the extension.
- **Paywall:** one config file for what is free, limited or paid, and trials, with six tested recipes.
- **Backend:** Firebase (Cloud Functions and Firestore) or Supabase (beta: Edge Functions and Postgres).
- **Website template:** landing page, help center, privacy policy and terms, ready for the store listing.
- **Checks and releases:** 250+ automated tests, CI, store zips on a version tag, and instructions for AI coding agents.

You already have an extension? The free [payments skill](https://github.com/extensionstart/skills) helps your coding agent add Stripe, Polar or Paddle to it, without this kit.

[Docs](https://extensionstart.com/docs) · [Changelog](https://extensionstart.com/changelog/) · [Discussions](https://github.com/extensionstart/starter/discussions) · [Contributing](CONTRIBUTING.md) · MIT License (the fonts in `packages/ui/fonts/` are SIL OFL 1.1)

---

Everything below is the README your clone keeps after the wizard runs.

<!-- module:starter-repo:end -->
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

To release: bump `version` in `apps/extension/wxt.config.ts`, then tag it: `git tag v1.2.3 && git push origin v1.2.3`. `release.yml` runs CI and builds the store zips into a GitHub Release, from the committed `apps/extension/.env`. When you are ready, run "Publish to stores" in the Actions tab with that tag to upload them. The one-time store and GitHub setup is in `.claude/commands/prep-store-submission.md`.

To bring a new release of the kit into your project, follow [Kit updates](https://extensionstart.com/docs/guides/updates/).

## The files at the root

You rarely edit these. Each has one job:

- `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`: the pnpm workspace (the root scripts, the package folders, the pinned versions and install safety settings).
- `.prettierignore`, `.editorconfig`: formatting (`pnpm format`; the settings are the `prettier` key in `package.json`).
- `eslint.config.js`: the lint rules for `packages/` (`pnpm lint`).
- `.nvmrc`: the Node version.
- `.gitignore`: what git never tracks, such as build output and the backend's `.env` files.
- `.gitattributes`: the same line endings on every computer.
- `AGENTS.md`, `CLAUDE.md`, `.claude/commands/`, `.mcp.json`: instructions and recipes for AI coding agents (below).
- `.github/workflows/`: CI on every push (`ci.yml`), the store release on a version tag (`release.yml`), and the store upload you start by hand (`publish-to-stores.yml`).
- `LICENSE`: the kit's MIT license. Keep it with the kit's code; what you build on top is yours to license as you like. The fonts in `packages/ui/fonts/` carry their own license, `OFL.txt`.
- `SECURITY.md`: where to report a security problem in the kit.

## AI agents

Agent instructions live in `AGENTS.md`, which Cursor, Codex and Copilot read as is; `CLAUDE.md` imports it for Claude Code. Tested agent recipes for common tasks live in `.claude/commands/`: slash commands in Claude Code, copy-paste prompts anywhere else. `.mcp.json` preconfigures the [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) server, which lets an agent drive a live Chrome to debug the extension. Claude Code picks it up on first run; see the [AI agents guide](https://extensionstart.com/docs/guides/ai-agents/).
