---
description: Switch the paywall recipe (freemium / free-trial / daily-limit / credits / paid-only / manual) or mix sections safely
argument-hint: recipe name, e.g. "free-trial", or a change like "add a daily limit of 5 summaries"
---

Change the paywall to: **$ARGUMENTS**

The single place the paywall is configured is `apps/extension/paywall.config.ts`:
three sections, `features` / `trial` / `prompt`. Full guide:
https://extensionstart.com/docs/guides/paywall/.

1. Edit the sections (source of truth: `PaywallConfig` in `packages/paywall/src/config.ts`):
   - `features`: every id passed to `sendMessage("access", …)` with its value:
     `"free"` (core, counts toward the prompt) · `"pro"` (locked on the free plan) ·
     `{ free: N, per: "day" | "week" | "month" | "ever" }` (free allowance, unlimited on Pro) ·
     `{ credits: N }` (server-metered). Option on the object forms: `signin: true`
     (needs an account). Every wall can be closed; there is no blocking option.
   - `trial`: `{ days: 14 }` (full Pro from install, no card) · `{ days: 7, card: true }`
     (starts at checkout; must match the server's `BILLING_TRIAL_DAYS`) · `false`.
   - `prompt`: `{ after: { actions, days }, cooldown: "1d" }` · `"first-run"` · `false`.
   The named recipes are combinations, and only paid-only sets a prompt:
   freemium = core action `{ free: 10, per: "ever" }` + Pro extras; free-trial = freemium +
   a no-card `{ days: 14 }` trial; daily-limit = core action `{ free: 5, per: "day" }` + Pro
   extras; credits = core `"free"` + extras at `{ credits: 1 }`; paid-only = every feature
   `"pro"` + `paidOnly: true` + a `{ days: 7, card: true }` trial + `"first-run"`;
   manual = core `"free"` + Pro extras, so walls come only from a locked click.
   Apply a recipe's values to the product's own feature ids: the wizard's `--recipe` rewrites
   only `trial`, `prompt`, `paidOnly`, the two demo features and `store.paidDisclosure`, so
   it cannot switch renamed features.
   Keep `trial:` and `prompt:` on one line each (the wizard swaps whole lines).
2. Keep callsites as they are: `access` is the one message; the wall, badge, meter and
   trial banner read the published snapshot. Don't change the identity logic in
   `background/paywall.ts` or the usage mirror (`usage-events.ts`).
3. If the product has no free feature, set `paidOnly: true` and write the listing sentence
   into `site.config.ts` (`store.paidDisclosure`); /prep-store-submission prints it for the
   listing, which must carry it.

**Policy guard (restate it before every change; it is not negotiable):**
- Core listed functionality works pre-wall: at least one `"free"` or limited feature,
  or `paidOnly` with the disclosure. Review accounts are fresh installs.
- Every wall can be closed, and closing it starts the prompt cooldown.
- A trial ends into the free plan; nothing user-created is locked.
- Sign-in never fires standalone (chained in front of a paywall, or `signin: true` on the
  feature that needs an account).
- Client counters (free allowances, a no-card trial) only time the UX, and a reinstall
  restarts them. What has stakes is server-side: a card trial once per account
  (`trialUsed`), credits via `/credits/consume`. The server's usage record
  (`POST /gate/events`) is for analytics or a cap you add; nothing in the kit reads it.
- Say "N per day", never "unlimited" with a cap; never shrink a free allowance
  retroactively without grandfathering.

Verify behavior manually if you can: the popup's Home tab (your feature, or the kit's demo
card) and the Settings tab's **Reset paywall state** (dev build) make it quick to replay wall
timing.

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
