---
description: Pre-flight and publish a Chrome/Firefox/Edge release — checks, zips, disclosures, and the one-time store + CI setup
---

Prepare this extension for store submission. The release pipeline and the one-time
store setup are at the end of this file; the store-side walkthrough is
https://extensionstart.com/docs/publishing/first-submission/. Work through every step
and report a pass/fail checklist at the end.

1. **Green tree first.** From the repo root:
   `pnpm format && pnpm typecheck && pnpm lint && pnpm test` and `pnpm e2e`.
   Fix failures before packaging.
2. **Remote-code audit** (CWS bans remotely hosted code in MV3):
   `pnpm audit:remote-code` — scans the built output. Must pass clean. Remote *data*
   (broadcasts) is fine; remote *code* or obfuscation is not.
3. **Build the zips** (per browser, from the root):
   `pnpm zip` (Chrome) · `pnpm zip:firefox` · `pnpm zip:edge`.
   Output lands in `apps/extension/.output/`. Version comes from `wxt.config.ts`
   (`manifest.version`) — bump it; stores reject a re-used version. The zips never
   carry the manifest `key` (a new store item rejects it); unpacked builds keep it.
4. **Store assets:** `pnpm store-assets` regenerates promo/screenshot assets from
   `apps/extension/store-assets/` (see its README). Check screenshots show the CURRENT
   UI — stale screenshots are a review flag.
5. **Manifest sanity:** inspect the generated manifest in the zip. Every permission must
   have a shipped feature using it (justifications come from the `module.json` files —
   pruned modules must not leave permissions behind). Content-script `matches` as
   narrow as the product allows; the demo `https://*/*` match must be gone or justified.
6. **Privacy disclosures:** walk the questionnaire answers at
   https://extensionstart.com/docs/publishing/privacy-disclosures/ — they describe the
   UNMODIFIED kit (the account profile on your backend; with billing, the payment
   provider's customer record and the usage counters behind `POST /gate/events`). If
   the product added ANY collection (analytics, page content, new APIs), the answers
   change — underselling collection is a rejection/takedown class. Confirm privacy
   policy + terms pages in `apps/site` are deployed and linked, and that
   `apps/extension/site.config.ts` `urls.docs`, `urls.privacy`, and `supportEmail` are
   the product's own (no `extensionstart.com`: those are the kit's demo values; the
   sign-in form links `urls.privacy`).
7. **Listing copy:** single-purpose description matching what the extension does. Core
   listed functionality works for a fresh, signed-out review account.
   <!-- module:billing:start -->
   If `apps/extension/paywall.config.ts` sets `paidOnly: true`, the listing MUST carry
   the sentence in `site.config.ts` `store.paidDisclosure` (print it; CWS "Accepting
   Payment" policy) and the reviewer notes must include a test account plus how to
   reach the paid features (login-wall rejections are Yellow Magnesium: reviewer could
   not reproduce). Otherwise the config guarantees a free path and the prompt is
   dismissible. For Edge, add the price range and trial terms to the listing.
   <!-- module:billing:end -->
8. **Dry-run the upload:** `pnpm submit:dry` (wraps `apps/extension/scripts/submit.mjs`).
   Real publishing runs from CI with scoped store credentials — never from a laptop.
9. **Extension ID for Google sign-in:** the store item has its own ID. Remind the user to
   either add `https://<store-id>.chromiumapp.org/` to the OAuth client, or paste the
   store's public key (dashboard → Package → View public key) into
   `apps/extension/extension-public-key.txt` and commit it, so development and the store
   share one ID. Edge Add-ons assigns yet another ID. Guide:
   https://extensionstart.com/docs/publishing/first-submission/#keep-one-extension-id

Definition of done: steps 1–2 green, three zips build, `pnpm submit:dry` succeeds, and
the checklist from steps 5–7 has no open items.

## Release pipeline

```
git tag v1.0.1 && git push --tags
  → .github/workflows/release.yml
      checks   the full CI workflow (ci.yml), e2e included
      package  wxt zip (chrome/firefox/edge) · remote-code audit
               · GitHub Release with zips + release notes
      submit   waits for approval on the `store-publish` environment
               → publish-browser-extension (every store with credentials set)
```

After the one-time setup below, a release is: bump `version` in
`apps/extension/wxt.config.ts`, tag, push, approve.

| What | Where |
| --- | --- |
| Zips | `pnpm zip` / `zip:firefox` / `zip:edge` → `apps/extension/.output/<name>-<version>-{chrome,firefox,edge}.zip`; Firefox also emits `-sources.zip` (AMO requires it) |
| Submit wrapper | `apps/extension/scripts/submit.mjs`: picks the stores whose credentials are set, resolves the zips, runs the `publish-browser-extension` devDependency |
| Dry run | `pnpm submit:dry`: checks credentials against every configured store, uploads nothing; run it after any credential rotation |
| Release notes | `apps/extension/scripts/release-notes.mjs`: the commits since the previous tag |

Credential names are `publish-browser-extension`'s own env vars. Locally, export them
(or `pnpm --filter @extensionstart/extension exec publish-extension init` writes a
gitignored `.env`); in CI they are GitHub secrets. A store with none of its secrets set
is skipped, so Chrome-only on day one is fine.

### Chrome Web Store (one-time)

- A developer account ($5), and the item created once by hand: the first upload cannot
  go through the API (upload any `pnpm zip` output as a draft to get an item ID).
- Use **API v2** (service account); v1.1 stops working 2026-10-15. Dev console →
  Account → note the **Publisher ID**; follow https://developer.chrome.com/docs/webstore/using-api
  (Cloud project, enable the Chrome Web Store API, service account + JSON key, grant it
  access under Account → API access).
- Secrets: `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`,
  `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`, `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY`. Legacy
  v1.1 only: `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` and the
  repo variable `CHROME_API_VERSION=v1.1`.
- Staged rollout: `release.yml` submits with the repo variable
  `CHROME_DEPLOY_PERCENTAGE` (default 10), then ramp with
  `pnpm --filter @extensionstart/extension exec publish-extension set-deploy-percentage --chrome-deploy-percentage 50`.
  CWS offers partial rollout only to items with more than 10,000 users: below that, set
  the variable to `100` or the publish is rejected. To upload without publishing, set
  `CHROME_PUBLISH_TYPE=STAGED_PUBLISH` in the workflow.

### Firefox Add-ons (one-time)

- An AMO account, and the add-on signed once by hand (upload the firefox zip and its
  `-sources.zip`). Before that first submission, replace the placeholder gecko id in
  `wxt.config.ts` (`browser_specific_settings.gecko.id`): it is the add-on's permanent
  identity.
- API credentials at https://addons.mozilla.org/developers/addon/api/key/. Secrets:
  `FIREFOX_EXTENSION_ID` (the gecko id), `FIREFOX_JWT_ISSUER`, `FIREFOX_JWT_SECRET`.
  `submit.mjs` attaches the sources zip; CI runs `web-ext lint` on every commit.

### Edge Add-ons (one-time)

- A Partner Center account (free), and the product created once by hand. Partner
  Center → Account settings → Publish API → Client ID + API key. Secrets:
  `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY`.
- **The API key expires every 72 days.** Put a reminder in the calendar: rotate it in
  Partner Center, update the `EDGE_API_KEY` secret, verify with `pnpm submit:dry`.
- The Edge build is plain Chromium output (`.output/edge-mv3/`); no Edge-specific
  manifest changes.

### GitHub settings (one-time)

- **Secrets** (Settings → Secrets and variables → Actions): the store secrets above.
- **Variables** (optional): `CHROME_DEPLOY_PERCENTAGE`, `CHROME_API_VERSION`.
- **Environment** `store-publish` (Settings → Environments) with **Required
  reviewers**: every release pauses after the GitHub Release is created until a human
  approves the upload. Scope the store secrets to this environment to keep them
  unreadable from other workflows.
