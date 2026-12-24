# ExtensionStart agent instructions

Single source of truth for AI agents working in this repo. Cursor, Codex and Copilot read it as is; `CLAUDE.md` imports it for Claude Code, so edit only `AGENTS.md`.

## Architecture map (pnpm workspace)

- `apps/extension`: WXT + React 19 + Tailwind 4 extension app. WXT **generates** `manifest.json` from `wxt.config.ts` (per-browser function); never hand-edit a manifest. Stack-specific background code lives in `entrypoints/background/<stack>/`, reached through the `#backend` alias that `WXT_BACKEND` resolves; a build carries one stack's SDK only.
<!-- module:backend-firebase:start -->
<!-- module:backend-supabase:start -->
  - Both stacks ship until the wizard drops one: `WXT_BACKEND=firebase` (default) or `supabase` picks `background/firebase/` or `background/supabase/` per build.
<!-- module:backend-supabase:end -->
<!-- module:backend-firebase:end -->
  - `entrypoints/background/`: one module per concern, imported by `index.ts` in order (all listeners top-level, see pitfalls): `migrations` → `#backend` (the stack folder: its auth strategy + email flows and the `broadcasts` mirror; `backend.ts` is the contract a stack satisfies) → `auth`. Everything outside the stack folder is stack-agnostic: it gets the stack through `#backend`, so a fix lands once.
<!-- module:billing:start -->
  - Billing, after `auth`: `entitlements` (mirrors the signed-in user's entitlements through the stack's `watchEntitlements`) → `billing` (checkout, portal, credits) → `prices` (the plan picker's catalog cache) → `paywall` (+`usage-events` server mirror).
<!-- module:billing:end -->
<!-- module:uninstall-feedback:start -->
  - Last: `uninstall` (sets the uninstall survey URL).
<!-- module:uninstall-feedback:end -->
<!-- module:backend-firebase:start -->
  - `firebase/offscreen-signin.ts` is the Chromium-only Google sign-in fallback, served by the `offscreen` surface.
<!-- module:backend-firebase:end -->
  - Surfaces: `popup` calls `mountHub` from `components/HubPage.tsx`, which renders `AccountHub`: Home | Account | Settings tabs in-surface (Home is your feature and opens first, Account is the profile + menu, no separate options page). `/add-surface` adds a surface, an on-page content script included. The first-run welcome page is a website page, not an extension surface: install opens `site.config.ts` `urls.welcome` (the site template's `/welcome/`, so the product's analytics count installs), and nothing while it is empty.
<!-- module:sidepanel:start -->
  - `sidepanel` mounts the same hub (`mountHub`).
<!-- module:sidepanel:end -->
<!-- module:billing:start -->
  - `components/PlanPicker.tsx` is the one upgrade dialog: every paywall a signed-in user meets opens it, headed by the wall's reason, and so does Account's Upgrade (Account shows one plan row). `hooks/useBilling.ts` reads billing state for the UI.
  - The on-page demo, while the clone has it (module `on-page`, `modules/on-page/module.json`: `entrypoints/content/`, `components/content/StatusCard.tsx`, `e2e/on-page.spec.ts`), is a content script on every https page that renders the status card and the page's walls in a shadow root. It needs billing, so a free extension has none, and it carries no wiring markers, so the wizard's On-page UI answer removes it on any run: commit, then `pnpm create extstart --on-page no --yes`.
<!-- module:billing:end -->
  - `utils/`: messaging protocol, settings store, URL settings (`urls.ts`), the pages on-page UI stays off (`own-pages.ts`), shadow-ui mount, observer, page bridge. `hooks/`: `useAuth`, `useTheme`.
- `apps/site`: the product's website template (Astro, static, module `site`, always shipped): landing + help center (`/help/`, Markdown articles in `src/content/help`) + CWS-ready privacy/terms templates + changelog + `/welcome/` (the install page `urls.welcome` points at), rebranded via `src/site.ts`, on the extension's design tokens. Deliberately minimal: keep it simple. The extension's Help & support (`urls.docs`), privacy link (`urls.privacy`), welcome page (`urls.welcome`) and `supportEmail` in `site.config.ts` must be the product's own: `prep-store-submission` flags any kit address left (empty hides the link); the kit's extensionstart.com values are for its own demo only.
<!-- module:backend-firebase:start -->
  - The wizard's Firebase step points the links at the Hosting site; `supportEmail` is set by hand.
<!-- module:backend-firebase:end -->
<!-- module:backend-supabase:start -->
  - On Supabase, the links and `supportEmail` are set by hand.
<!-- module:backend-supabase:end -->
- `packages/`: framework-free cores + thin React subpaths (`/react`), lint-enforced entrypoint imports:
  - `core-ext`: defineStore/defineStorageView/defineMessaging/defineAlarm/defineMigrations + `/testing` (the chrome mock and the packages' shared test setup). One idiom per problem: typed messages for calls, `defineStore` for read-write state, `defineStorageView` for background-written read-only state.
  - `core-auth`: typed AuthErrors, anonymous-first linking, and the web-auth-flow Google sign-in (`web-auth.ts`) every stack uses.
<!-- module:backend-firebase:start -->
  - `core-auth` for Firebase: the AuthStrategy (`strategy.ts`: web-auth-flow first, offscreen fallback), `google.ts`, `email.ts`.
<!-- module:backend-firebase:end -->
<!-- module:backend-supabase:start -->
  - `core-auth/supabase`: the same strategy surface for the Supabase stack.
<!-- module:backend-supabase:end -->
<!-- module:billing:start -->
  - `core-billing`: EntitlementSnapshot + states matrix, billing API client, storage-backed hooks (`useEntitlement('paid')`). No SDK: each stack's entitlement watcher lives in its background folder.
  - `paywall`: (owned by the `billing` module) the three-question config (`features` / `trial` / `prompt`), the pure evaluator (per-period limits, no-card trials, prompt cooldown, sign-in chaining), `definePaywall` shell, and the `Paywall` / `LockBadge` / `UsageMeter` / `TrialBanner` UI (`/react`).
<!-- module:billing:end -->
  - `ui`: Material 3 primitives (CVA over Base UI): Button, Card, TextField, Modal (+ DialogBody), ListItem, Badge, Skeleton, Toast (an M3 snackbar). The popup's tab bar (AccountHub) and the theme buttons (SettingsView) are deliberately plain markup. `Modal` is the one dialog overlay (every dialog in the kit uses it): fixed in the local tree, no portal, and in an extension page it sizes `<html>` so a popup grows to fit it. It always renders its header row (`mark`, title, and the corner X from the required `onClose`), `action` the full-width confirming button, `closeLabel` the "Maybe later" text button under it, so no button moves when a label changes and every dialog closes the same way. Never hand-roll a `fixed inset-0` dialog or its buttons.
  - `ui` design assets: the color palettes (`palettes/`: ember default, blue, violet, teal, pink, mono), one CSS file each that the extension's `assets/tailwind.css` and the site's `global.css` import on their first lines, and the fonts (`fonts/fonts.css`, imported by the hub page and the site, never by the content script). Files outside those builds (the hosted pages, the store-asset `store.css`) mark each color with its token (`--eyebrow: #dd2c00; /* palette: accent-800 */`), and a new color there needs a mark. The wizard's Color palette question (`--palette`) rewrites the imports and the marked values; `tooling/create/guards/palettes.test.js` checks every palette's contrast in both themes and that the marked values match the imported palette.
<!-- module:backend-firebase:start -->
- `backend/functions`: ONE Hono app on Cloud Functions v2 (self-contained; can't import workspace TS: Firebase packs it standalone, and Cloud Build installs it with npm under `backend/functions/.npmrc`: `omit=dev` + `legacy-peer-deps`, mirrored by CI's install-parity step; after a dependency change refresh `package-lock.json` with `npm install --package-lock-only --ignore-scripts` there). The routes every stack serves live in `src/routes.ts` (`createApi(ports)`: token check, sign-out, body reading), tested once against fake ports in `test/routes.test.ts`; `src/index.ts` wires the ports to firebase-admin. Routes: `/health`, `/auth/revoke`.
<!-- module:uninstall-feedback:start -->
  - `/uninstall` (Firebase only): the uninstall survey, with its page in `backend/firebase-hosting/public/uninstall.html`.
<!-- module:uninstall-feedback:end -->
- `backend/firebase-hosting`: the Hosting site: checkout return pages, the offscreen sign-in page, and the website template's build at the root (`stage.mjs`, the predeploy).
<!-- module:backend-firebase:end -->
<!-- module:backend-supabase:start -->
- `backend/supabase`: the API as a Supabase Edge Function: `functions/api/app.ts` wires the shared routes' ports to Postgres (schema: `migrations/`). It also serves the checkout return pages (`/return/success|cancel|portal`) as plain text, since Supabase shows a function's HTML as source on its own domain; checkout needs no website.
<!-- module:backend-firebase:start -->
  - The routes, the pure billing/usage modules, the Stripe gateway and the provider switch are GENERATED copies of `backend/functions/src`, made by `scripts/sync-core.mjs`, which also pins their `hono` and `stripe` imports to the versions in `backend/functions/package-lock.json`; CI fails on drift. Edit the originals, then rerun the sync.
<!-- module:backend-firebase:end -->
  - In a clone that ships only this stack, those copies are plain source: edit them in place.
<!-- module:backend-supabase:end -->
- Billing routes, served by the shared routes with the rest: `/billing/checkout|portal|prices|webhook`, `/credits/consume|balance`, `/gate/events` (paywall usage mirror); their ports are the entitlement store, credit spend and usage. A free extension keeps them, switched off by `BILLING_DISABLED=true` in the deploy's settings. Billing is a provider port (BillingAdapter), one provider per deploy via `PAYMENT_PROVIDER`: Stripe (the default, part of `billing`, always ships), plus the provider module the wizard kept, if any.
<!-- module:payments-polar:start -->
  - `payments-polar`: Polar (merchant of record), `src/billing/polar.ts` + `backend/payments/polar/`.
<!-- module:payments-polar:end -->
<!-- module:payments-paddle:start -->
  - `payments-paddle`: Paddle (merchant of record), `src/billing/paddle.ts` + `backend/payments/paddle/` + the website's `/pay` page. Its checkout's custom data can be changed in the buyer's browser: it says who bought, never what.
<!-- module:payments-paddle:end -->
- `backend/payments`: the provider catalog seeds (`<provider>/seed-products.mjs`) and the Stripe webhook module (`stripe/webhook.mjs`), owned by the `billing` module so either stack keeps them; each provider other than Stripe is its own `payments-<provider>` module, manifest in its folder. The wizard's payments step (`pnpm create extstart --payments-setup`) runs them.
<!-- module:backend-firebase:start -->
  - Firebase: the step stores the secrets in Secret Manager, runs `firebase:deploy` and the doctor; `backend/functions`' `seed:*` / `stripe:webhook` scripts point here.
<!-- module:backend-firebase:end -->
<!-- module:backend-supabase:start -->
  - Supabase: the step sets function secrets through the Management API; no deploy.
<!-- module:backend-supabase:end -->
- Docs are hosted at **https://extensionstart.com/docs** (guides: auth, billing, paywall, billing-credits, broadcasts, surfaces, content-scripts, modules, theming; reference: env, messaging, cli; publishing runbooks). **Read the matching guide before touching a subsystem.** Every page is also plain Markdown at its URL plus `.md` (https://extensionstart.com/docs/guides/paywall.md): fetch those, because a summarized fetch of the HTML page can drop the code samples. All pages in one file: https://extensionstart.com/docs/llms-full.txt (https://extensionstart.com/docs/llms-small.txt is the abridged set; https://extensionstart.com/docs/llms.txt only links the two). The invariants agents must not violate (security, paywall policy, permissions) are folded into this file below.
<!-- module:starter-repo:start -->
- `tooling/starter-repo/module.json` (module `starter-repo`, `"starterOnly": true`) owns the public starter repository's own files: the introduction at the top of `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `.github/PULL_REQUEST_TEMPLATE.md` and `.github/ISSUE_TEMPLATE/`. The wizard always prunes it, so a configured clone's README and issue forms are its own.
<!-- module:starter-repo:end -->
- Every feature module has a `module.json` (files, wiring, dependsOn, npmDependencies, env, permissions): keep it in sync when adding files/permissions/env. The setup wizard pruned the clone by these manifests: it removes only what an answer rules out (`billing`, which is checkout, entitlements AND the paywall, on billing model `free`; `sidepanel` on Side panel `no`; `on-page` on On-page UI `no`, and with billing; each `payments-<provider>` module the Payment provider answer did not pick, Stripe always staying; the unchosen backend stack, with any module that needs it), and a module you add is always kept. `tooling/create/guards/manifests.test.js` fails CI when `wxt.config.ts` requests a permission no module owns (or misses one a module declares), when a `WXT_` variable has no owning module, when a test imports a module's file but would outlive it, when a manifest names a path that doesn't exist (a renamed or deleted file stays listed in every manifest that names it until you change those too), or when a manifest breaks the schema. A feature that adds a permission or an env variable gets its own module: `apps/extension/modules/<id>/module.json` listing its files, with the reason in `description` (markers are optional for your own module).
- Tested agent recipes for common tasks live in `.claude/commands/*.md` (add-feature, add-surface, add-permission, add-migration, prep-store-submission): slash commands in Claude Code, copy-paste prompts elsewhere; prefer a recipe over improvising the same task. `.mcp.json` preconfigures the chrome-devtools-mcp server for live-Chrome debugging (guide: https://extensionstart.com/docs/guides/ai-agents/).
<!-- module:billing:start -->
  - `change-paywall-recipe` switches the paywall recipe or mixes its sections safely.
<!-- module:billing:end -->

## Commands

pnpm is pinned in `packageManager` (pnpm 12): pnpm 11 or newer (and 10.34.5) switches to that version on its own; an earlier one stops with an error. Upgrade the global pnpm; never lower the pin or `engines.pnpm`.
From root: `pnpm build` / `pnpm typecheck` / `pnpm lint` / `pnpm test` (each runs that script in every workspace package with `pnpm -r`: vitest in the packages and apps, node --test in the wizard) / `pnpm format` (Prettier; CI runs `pnpm format:check`). Unit tests run in Node without a DOM: keep page parsing and other logic in pure functions the unit tests can call, and cover what needs a real page or the extension in the e2e suite.
Extension (root aliases forward to the package): `pnpm dev` (builds `.output/chrome-mv3-dev` and rebuilds on every edit; it opens no browser, so load that folder once in `chrome://extensions`) · `pnpm e2e` (builds, then the Playwright suite against the real extension) · `pnpm zip`/`zip:firefox`/`zip:edge` · `pnpm audit:remote-code` (scans built output) · `pnpm store-assets:capture` then `pnpm store-assets` (the store images, from a `pnpm build`).
Release: bump `version` in `wxt.config.ts`, push that one tag (`git push origin v1.2.3`; GitHub starts no run for more than three tags at once, and `--tags` sends the starter's too); `release.yml` runs CI and packages the zips into a GitHub Release. Uploading them is a second step a person starts: Actions → "Publish to stores" with the tag (`publish-to-stores.yml`). The pre-flight, the one-time store setup and every secret: `/prep-store-submission` (`.claude/commands/prep-store-submission.md`).
Kit updates: on a clean git tree, `pnpm create extstart --update` brings the newest starter release into a clone as one commit, then prints what is left to do (guide: https://extensionstart.com/docs/guides/updates/). Never merge or cherry-pick a starter tag: the wizard rewrote files at setup, so it stops in files nobody edited.
<!-- module:backend-supabase:start -->
Supabase function: `DENO_NO_PACKAGE_JSON=1 deno test --allow-read backend/supabase/tests` (the routes on `functions/api/app.ts`'s wiring, the store and the migrations, on a Postgres that runs in memory; CI's deno job runs it).
<!-- module:backend-supabase:end -->
<!-- module:backend-firebase:start -->
Backend (`backend/functions`): `test` · `test:rules` (Firestore emulator, needs Java 25; CI runs it) · `serve` · `firebase:deploy` (the functions deploy runs with `--force`: the 1-day container-image cleanup policy is applied on the first deploy instead of prompting, and functions gone from the source are deleted without asking) · `doctor`.
Billing scripts there: `test:lifecycle` (live Stripe test clock, needs `STRIPE_SECRET_KEY`) · `seed:stripe` · `stripe:webhook` · `stripe:listen`.
<!-- module:backend-firebase:end -->
**Definition of done for any change: format + typecheck + lint + unit tests + (if it touches the extension) `e2e` all green.** The e2e suite has caught real bugs unit tests cannot (missing manifest permission → dead background).

## MV3 pitfalls (verified, do not relearn these the hard way)

### Service worker lifecycle
- The background is an **ephemeral service worker**: killed after ~30s idle, ~5min max task, ~30s per fetch. Events revive it; design for restart at any moment.
- **All listeners must be registered synchronously at the top level.** Top-level `await` is disabled; await hydration *inside* handlers (store `ready`).
- Never `setTimeout`/`setInterval` across SW wakeups; use `defineAlarm` (chrome.alarms, 30s min). The kit sets no alarm and does not request the `alarms` permission: add it first (`/add-permission`). Keeping the worker alive for good is a Chrome policy violation (`setInterval` is lint-banned there); staying up until a task the user started is done is allowed.
- **A new chrome.* API needs its manifest permission BEFORE the code lands**: a missing permission (e.g. `alarms`) makes the API `undefined`, a module-scope throw kills the ENTIRE background graph, and every message hangs forever. The e2e suite guards this now.
- `chrome.storage` is the source of truth; module globals are a rehydratable cache. `storage.session` for ephemeral/token data; `storage.sync` quotas: 100KB/8KB/512 items/120 writes-min.
- Storage shapes are versioned: data a user already has stored must change shape (a rename, a restructure, a removed key, a new key whose value comes from stored data) → bump `defineMigrations` in `background/migrations.ts` with a numbered migration (`/add-migration`). A brand-new key that its code reads with a default (`defineStore`'s `defaults`) needs none: there is nothing stored to transform.

### Auth
- Google sign-in runs through `chrome.identity.launchWebAuthFlow` (implicit flow; never ship an OAuth client secret).
<!-- module:backend-firebase:start -->
- `signInWithRedirect` **never works** in MV3. Primary: `createAuthStrategy` + `googleWebAuthFlow`. Offscreen `signInWithPopup` is the Chromium-only fallback when `WXT_GOOGLE_OAUTH_CLIENT_ID` is unset.
- Use `firebase/auth/web-extension`. Every gated read awaits `authStateReady()` (the strategy does this).
- firebase-functions body-parses before Hono: routes read the body through the `readJson`/`readRawBody` ports, and Firebase's read `c.env.incoming.body`/`.rawBody`, never `c.req.json()`/`text()`.
<!-- module:backend-firebase:end -->
- `background/auth.ts` is the single writer of `storage.local.user`. UI reads storage, never the backend SDK directly.
- Anonymous-first (`WXT_ANONYMOUS_AUTH`): sign-in LINKS in place (uid preserved); link conflicts fall back to the existing account, never silent merges.
- Sign-in timing is one knob, `siteConfig.auth.signIn` (`"when-needed"` default: the hub opens on Home and the Account tab is the sign-in form, opening on "Create account" · `"first-screen"`: the form is the first screen). It decides only the first screen. Never add another standalone sign-in gate.
- ID tokens are background-only (lint-enforced): UI/content call the backend via background messages, never with a token.

<!-- module:billing:start -->
### Billing
- `background/entitlements.ts` mirrors `storage.local.entitlements` (a credit consume writes the fresh balance the server returned). The paywall chains sign-in in front of checkout and on `signin: true` features.
- Amounts are never in the bundle: `site.config.ts → pricing.plans` holds a lookup key and a name per plan, `background/prices.ts` is the single writer of `storage.local.prices` (the public `GET /billing/prices`, refreshed on picker open when older than an hour), and the picker renders the provider's amount. A price change is a provider-side change, no release. A plan with nothing purchasable behind it (archived price or product) renders as unavailable and checkout answers 409 `plan unavailable`; `pnpm run doctor` names it, `pnpm seed:stripe` reactivates an archived product.
- **Client state is UX; the server is authority** (see Security invariants): entitlements are webhook-written only, card trials are `trialUsed`-enforced server-side, prices resolve by `lookup_key` server-side. Never add a client-trusted purchasable check.

### Paywall & CWS policy
- The whole paywall decision lives in `apps/extension/paywall.config.ts`: `features` (every id with its value: `"free"` · `"pro"` · `{ free: N, per: "day"|"week"|"month"|"ever" }` · `{ credits: N }`, plus the `signin` option), `trial` (`{ days }` no-card from install · `{ days, card: true }` at checkout · `false`), `prompt` (`{ after: { actions, days }, cooldown }` · `"first-run"` · `false`). Recipes (freemium default = the core action `{ free: 10, per: "ever" }` + Pro extras, no prompt; free-trial; daily-limit; credits; paid-only; manual) are combinations; mixing is normal. `background/paywall.ts` only wires identity, publishing, and the usage mirror.
- One callsite message: `sendMessage("access", { feature })` → `Verdict` (`allowed`, `reason`, `remaining`, `resetsAt`). It checks, counts free uses, and consumes credits before the work: call it right before the step that delivers the value, after anything that can fail through no fault of the user (reading a page the browser refuses, a network error), so a failure never spends a free use or a credit. Feature ids are a typed union from the config.
- The background is the single writer of `storage.local.access` (plan, trial, per-feature access) and `storage.local.paywall` (the active wall); `PaywallOverlay`, `LockBadge`, `UsageMeter`, `TrialBanner`, `useFeature`, `usePlan` all read them. A wall carries its `origin` (tab, hub, engine): hub surfaces render every wall, a page renders only its own or the engine's, and none while a hub surface is open (`storage.local.hubOpen`, port-counted in `background/paywall.ts`). Closing the last hub surface dismisses the wall it showed (hub or engine origin, same cooldown as "Maybe later"); a page's wall stays with its tab. `WXT_PREMIUM=false` disables gating entirely (features run free, pricing UI hidden).
- A locked click always raises its wall (intent, never capped), and so does the use that spends an allowance or the last credits: that use runs and the wall follows it. Every wall can be closed ("Maybe later" or the X). Closing the prompt or the trial-ended wall starts the prompt cooldown; a locked feature's wall shows again on its next click. The prompt is the nudge. A no-card trial that ends raises the `trialEnded` wall once on its own; a card trial rides on every wall as `trialDays` until the server's `trialUsed`. Periods follow the user's local calendar (a daily limit resets at their midnight). Any paywall shown to a signed-out user chains to the sign-in wall first; sign-in never fires standalone. For a signed-in user `PaywallOverlay` renders every paywall as the plan picker itself (reason on top via `paywallCopy`, plans, checkout one click away); `<Paywall>` renders only the sign-in step.
- **Policy guard (enforced by `resolveConfig`)**: a config with no `"free"` or limited feature throws unless `paidOnly: true`, and then `site.config.ts` `store.paidDisclosure` carries the listing sentence (CWS "Accepting Payment": paid basic functionality must be stated in the description; login-wall rejections are reviewer reproducibility, Yellow Magnesium). A trial ends into the free plan; nothing user-created is locked. Say "N per day", never "unlimited" with a cap; never shrink a free allowance retroactively without grandfathering.
- Every access also flows to `POST /gate/events` → the server's usage record (see Security invariants), a record of feature use that survives a reinstall. Nothing in the kit reads it back: a server-side cap you add reads it there. What has stakes is enforced elsewhere on the server: a card trial once per account (`trialUsed`), credits by `/credits/consume` against the customer's balance. Local counters (free allowances, the no-card trial) only time the UX, and a reinstall restarts them.
<!-- module:billing:end -->

### Store policy
- Remote **code** is banned (CI audits the built output); remote **data** (broadcasts) is the sanctioned kill-switch mechanism. No obfuscation.

### Permissions
- Every permission belongs to a module: a new permission lands in the owning `module.json` (`permissions`/`hostPermissions`), with its rationale, in the same commit as the code: the CWS listing justifications read from the manifests.
- Prefer `activeTab` + programmatic injection for user-invoked features (zero install-time host warning). Never request `<all_urls>`, `webRequest`, `cookies`, `history`, or `management` "for later"; each is a review escalator; add them with the feature that needs them.
<!-- module:billing:start -->
- The on-page demo's `https://*/*` match (module `on-page`) is the kit's single biggest review-time item: a product with no on-page UI removes it (`--on-page no`), one with on-page UI narrows `matches` to its sites. Any content script with broad matches spreads `OWN_PAGES` (`utils/own-pages.ts`: Google's account chooser, the payment providers' checkout pages, the stack's hosted pages, the welcome page) into its `excludeMatches`, which keeps walls and cards off the pages the extension opens itself.
<!-- module:billing:end -->

### Security invariants
- Nothing purchasable or account-bound is decidable by the extension bundle. Sign-out calls `/auth/revoke`, which ends every session of the account (logout everywhere).
<!-- module:billing:start -->
- Authority map: entitlements are written ONLY by the billing webhook; trial eligibility = server `trialUsed` (a reinstall can't reset it); prices resolve by `lookup_key` server-side (client never sends a price id or amount); a webhook takes the plan and credits from what the seller's catalog or the backend wrote, never from a field a checkout page or link can fill in; usage arrives only through `/gate/events`.
<!-- module:backend-firebase:start -->
  - Firebase: entitlements = Firestore `customers/{uid}` (rules deny client writes), mirrored into custom claims; usage = `usage/{uid}`.
<!-- module:backend-firebase:end -->
<!-- module:backend-supabase:start -->
  - Supabase: entitlements = the `customers` table (row level security: a user reads only their own row, no client writes); usage = the `usage` table.
<!-- module:backend-supabase:end -->
<!-- module:billing:end -->
- Page-derived strings render as **text** (React escapes). If a feature must render page-derived HTML, sanitize with DOMPurify **bundled in the extension** (never from a CDN); that's the only sanctioned use.
- Never trust `sender` beyond Chrome's guarantees: check `sender.id === chrome.runtime.id` on any externally_connectable surface (none ship enabled by default).
- Supply chain: `pnpm-lock.yaml` is the only source of truth (CI installs `--frozen-lockfile`); dependency updates are reviewed commits, and nothing automerges into the runtime bundle; publish from CI with scoped store credentials, never from laptops (the Cyberhaven lesson: the store account, not the code, was the way in).
- pnpm reads its settings from `pnpm-workspace.yaml` only (`.npmrc` carries registry and auth). `minimumReleaseAge` refuses any version younger than three days: a dependency that needs a newer release waits for it; an exclusion (an exact `name@version` in `minimumReleaseAgeExclude`) is a human's call. `allowBuilds` lists every dependency with an install script, all `false` today, so a new one fails the install (`ERR_PNPM_IGNORED_BUILDS`) until it has an entry: `false` unless the toolchain breaks without it, `true` only with a comment saying why.

## Conventions

- TypeScript strict everywhere; `any` is a lint error. No innerHTML/outerHTML/insertAdjacentHTML/dangerouslySetInnerHTML; no eval/new Function.
- Formatting is Prettier's (the `prettier` key in the root `package.json`: 120 columns, trailing commas) over code, JSON, CSS and YAML; Markdown, MDX, Astro and HTML are written by hand (`.prettierignore`). Run `pnpm format` before committing; CI fails on `format:check`. Lint rules are shared from `tooling/config/eslint.config.js` (the root `eslint.config.js` serves the packages).
- Commit messages: `<area>: <what changed>` (the area is the app or package: `paywall:`, `extension:`, `backend:`), body explains why. Release notes group commits by that area.
- Material 3 (full language: https://extensionstart.com/docs/guides/theming/). Components color through the 18 roles, named as in shadcn/ui (`bg-background`, `text-foreground`, `text-muted-foreground`, `bg-muted`, `border-border`, `text-primary`, `bg-secondary`, `bg-brand`/`text-brand-foreground` for filled buttons, `text-destructive`, `bg-success`/`text-success-foreground`…; `X-foreground` is the text on `X`), which flip with the theme, so no `dark:` pairs. The brand roles (`primary`, `secondary`, `brand`) and both scales come from the palette; the rest are in `assets/tailwind.css`. `primary` is brand ink (text, icons, selection, focus); the brand at full strength fills only filled buttons, one filled action per view. The raw scales (`neutral`/`accent`/`success`/`warning`/`danger`) only for illustrations; stock palettes are disabled and lint-banned. Custom interactive elements use the `state-layer` and `focus-ring` (or `focus-ring-inset`) utilities, never hand-picked hover colors.
- Shape is the M3 scale: `rounded-sm` fields/snackbars, `rounded-lg` chips, `rounded-xl` cards, `rounded-3xl` dialogs, `rounded-full` buttons/pills/avatars. Type weights 400 or 500, never bold. Heights: buttons 32/40, list rows 56/72/88, text fields 56. Motion: 150–200ms, `ease-standard`. Both themes always (class strategy); contrast 4.5:1 for text and 3:1 for UI edges in each. The popup is 360px wide and a dialog fits under 600px tall.
- UI primitives from `@extensionstart/ui`, never hand-rolled buttons/badges; override via `className` (`cn()` merge). New Tailwind class sources outside the app need an `@source` line in `assets/tailwind.css`.
- Background messaging: the typed protocol in `apps/extension/utils/messaging.ts`, never raw `runtime.sendMessage`. Only backend calls and tokens must go through the background; extension pages call browser APIs such as `chrome.tabs` and `chrome.scripting` directly (reading the current tab: the add-feature recipe).
- Copy: product-wide words (names, links, emails, plan names) live in `site.config.ts`; a feature's own labels live in its component.
<!-- module:billing:start -->
- The paid plan's name is `pricing.paidPlanName` (handed to the paywall UI by `PaidPlanNameProvider`) and the picker's refund line is `pricing.guarantee`. Numbers in the extension's copy come from `paywall.config.ts` (the wall's `limit`, `per`, `trialDays`), never typed into a string. The website's copy (`apps/site/src/site.ts`, the Markdown help articles in `apps/site/src/content/help`) is static text that cannot read the config: when a number in `paywall.config.ts` changes, update the pages that state it in the same commit (`grep -rn` for the old number).
<!-- module:billing:end -->
- Tests assert the fact a message carries, never its sentence: a check on printed output, an error, or UI copy matches the command, URL, id, number, provider, or feature it names (or that it printed at all), so rewording copy never breaks a test. Exact matches are for contracts: generated file content, API bodies, commands users copy, policy words. The e2e specs find controls by role and name through constants: the shared ones (the demo's buttons, `dismissWall`, `modals()`) in `e2e/fixtures.ts`, the rest at the top of each spec; a new repeated locator gets one there (inside the module block that uses it, while the file still has markers). A wall is `modals(page)` (Modal's `aria-modal="true"`), never `getByRole("dialog")` alone: a snackbar is a non-modal dialog and would count as an open wall.
- Error tracking: none ships by default (bring your own). If adding Sentry, per-context `BrowserClient` only (global `Sentry.init` auto-instruments, a CWS rejection class) and never in content scripts.
- Env: anything `WXT_`-prefixed is **bundled and public** (the kit's one prefix); secrets live only in backend config. A configured clone commits `apps/extension/.env`: `release.yml` builds the store zips from it. Keep `.env.example` and module.json `env` lists in sync.
