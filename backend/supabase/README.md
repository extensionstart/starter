# Supabase backend

The kit's Hono API as a Supabase Edge Function: Postgres for storage, auth
`app_metadata` for claims. The extension talks to it through the same
routes on every stack; entitlements stay server-written only (the webhook
path), and row security keeps every purchasable field out of client reach.

## Layout

- `functions/api/`: the Edge Function. `app.ts` wires the routes to
  Supabase and adds the return pages (a factory: `index.ts`, which
  starts the function, passes it the client and the secrets); `store.ts`
  implements the EntitlementStore and ClaimsWriter ports on Postgres and
  auth admin, and pins the one npm package the function names by hand
  (supabase-js).
- `functions/api/core/`: the routes both backends serve (`routes.ts`, a
  Hono app over small ports: token check, entitlement store, credit spend,
  usage, sign-out), and the billing and gate modules with the payment
  providers.
- `tests/`: the routes on this stack's wiring, the store and the
  migrations, on a Postgres that runs in memory (PGlite), and the gateway's
  signature check. Run `DENO_NO_PACKAGE_JSON=1 deno test --allow-read
  backend/supabase/tests` from the repo root (CI runs it). They sit outside
  `functions/api/`, so a deploy never uploads them.
- `templates/`: the password reset email, with the code the extension's
  form takes. The wizard puts it on your project, and `config.toml` on the
  Supabase that `supabase start` runs on your computer
  ([how](https://extensionstart.com/docs/guides/supabase/#run-it-on-your-computer)).
- `migrations/`: the schema, who may read what (grants and row security),
  and the RPCs
  (`apply_webhook_event` commits a webhook event's writes with its dedupe
  marker, `apply_customer_txn` is the compare-and-swap writer, and
  `increment_usage` adds to the usage counters).
<!-- module:backend-firebase:start -->

While the Firebase backend ships too, `functions/api/core/` is GENERATED:
`scripts/sync-core.mjs` copies it from `backend/functions/src` (`--check`
runs in CI), pinning `hono` and `stripe` to the versions in
`backend/functions/package-lock.json`. Edit the originals, then run
`node scripts/sync-core.mjs` here; the routes are tested there once,
against fake ports (`backend/functions/test/routes.test.ts`). A clone the
setup wizard pruned to Supabase keeps them as plain source.
<!-- module:backend-firebase:end -->

## Setup

`pnpm create extstart --supabase` does this from the repo root (the
project, its keys into apps/extension/.env, the migrations, the function
deploy, the auth settings) and `pnpm create extstart --payments-setup`
stores the payment secrets, seeds the catalog, and registers the webhook.
By hand:

```sh
cd backend
supabase login
supabase link --project-ref <your-project-ref>
supabase db push
supabase functions deploy api

supabase secrets set STRIPE_SECRET_KEY=sk_test_…
supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_…   # after creating the webhook
supabase secrets set BILLING_TRIAL_DAYS=0            # the days of a card trial in paywall.config.ts, else 0
```

Updating to a newer kit: apply its migrations before deploying its
function (`supabase db push`, then `supabase functions deploy api`), since
the function calls the RPCs they add.

Secrets apply to the next request; no redeploy. Checkout returns to pages
the function serves itself (`…/functions/v1/api/return/success`,
`/return/cancel`, `/return/portal`), a line of plain text each: on its own
domain Supabase shows a function's HTML as source. Set BILLING_SUCCESS_URL,
BILLING_CANCEL_URL, or BILLING_PORTAL_RETURN_URL to send users to pages on
your own site instead. The API base URL is
`https://<project-ref>.supabase.co/functions/v1/api`: set it as
`WXT_API_URL` in the extension env. Point the Stripe webhook at
`…/functions/v1/api/billing/webhook` with the events in
`backend/payments/stripe/webhook.mjs`; the provider seed scripts live in
`backend/payments` for both stacks (`STRIPE_SECRET_KEY=… node
backend/payments/stripe/seed-products.mjs` from the repo root).

A free extension (no billing module): `supabase secrets set
BILLING_DISABLED=true`, and no provider secrets are needed.

## Extension-side auth

The extension's Supabase client lives in `apps/extension/utils/supabase.ts`
(IndexedDB sessions, PKCE, no timers in the service worker), and
`@extensionstart/core-auth/supabase` ships the matching AuthStrategy,
`createSupabaseAuthStrategy` (Google sign-in through
`chrome.identity.launchWebAuthFlow` against this project's authorize
endpoint, anonymous-first linking with uid preserved, the kit's typed
errors). Dashboard prerequisites: enable the Google provider, enable
anonymous sign-ins and manual linking, leave "Confirm email" on, add the
extension's `chrome.identity.getRedirectURL()` to the redirect allowlist,
set the Site URL to `…/functions/v1/api/return/confirmed` (where a
confirmation link ends), and connect your own email service: the built-in
one writes only to members of your Supabase team.

## Extension build

`WXT_BACKEND=supabase pnpm build` in apps/extension produces the Supabase
build: the `#backend` alias (wxt.config.ts) picks the background wiring at
build time, so no other stack's SDK enters this bundle. The Supabase
modules speak the same message protocol and storage keys as every stack's,
so no surface can tell the stacks apart. Entitlements and
broadcasts stream over Realtime (the migration adds both tables to the
`supabase_realtime` publication), with a catch-up fetch on every
resubscribe so state written while the service worker slept lands on wake.
