---
description: Pre-flight and publish a Chrome/Firefox/Edge release (checks, zips, disclosures, and the one-time store + CI setup)
---

Prepare this extension for store submission. The release pipeline and the one-time
store setup are at the end of this file; the store-side walkthrough is
https://extensionstart.com/docs/publishing/first-submission/. Work through every step
and report a pass/fail checklist at the end.

1. **Green tree first.** From the repo root:
   `pnpm format && pnpm typecheck && pnpm lint && pnpm test` and `pnpm e2e`.
   Fix failures before packaging.
2. **Build the zips** (per browser, from the root):
   `pnpm zip` (Chrome) · `pnpm zip:firefox` · `pnpm zip:edge`.
   Output lands in `apps/extension/.output/`, named after the extension
   (`<name>-<version>-chrome.zip`). The version comes from `wxt.config.ts`
   (`manifest.version`): a first submission ships it as it is; every later upload needs a
   higher version than the store has (stores reject a reused one), so bump it then. The
   zips never carry the manifest `key` (a new store item rejects it); unpacked builds keep
   it.
3. **Remote-code audit** (the Chrome Web Store bans remotely hosted code in MV3):
   `pnpm audit:remote-code` scans every store build in `.output/`. It must pass clean. Remote
   *data* (broadcasts) is fine; remote *code* or obfuscation is not.
4. **Store assets:** from the root,
   `pnpm build && pnpm store-assets:capture && pnpm store-assets` (`pnpm build` also builds
   the website the capture shows). The capture opens the built extension over your
   website and saves the popup's screens
   to `apps/extension/store-assets/shots/`; `store-assets` frames them into the listing's
   screenshots and promo tiles in `apps/extension/store-assets/out/` (see
   `store-assets/README.md`). Open every image: it shows the current UI at its real size,
   and the frame's address is your site's (`url` in `apps/site/src/site.ts`). A slot that
   still shows its file name, or an outdated screen, is a review flag. Add captures of
   your feature at work (`store-assets/README.md`, "Your own screens").
5. **Manifest sanity:** inspect the generated manifest in the zip. Every permission must
   have a shipped feature using it (justifications come from the `module.json` files, and
   pruned modules must not leave permissions behind). Content-script `matches`, if any, as
   narrow as the product allows; a `https://*/*` match must be gone or justified. The
   kit's on-page demo (`apps/extension/entrypoints/content/`) is that match: without
   on-page UI, commit and run `pnpm create extstart --on-page no --yes`.
   <!-- module:backend-firebase:start -->
   `offscreen` is the Google sign-in fallback, and the build requests it only while
   `WXT_GOOGLE_OAUTH_CLIENT_ID` is unset: set the client ID in `apps/extension/.env` (the
   Firebase step does when Google sign-in is on) and rebuild, and it is gone.
   <!-- module:backend-firebase:end -->
6. **Privacy disclosures:** walk the questionnaire answers at
   https://extensionstart.com/docs/publishing/privacy-disclosures/. They describe the
   kit as it ships: the account profile on your backend.
   <!-- module:billing:start -->
   With billing, also the payment provider's customer record and the usage counters
   behind `POST /gate/events`.
   <!-- module:billing:end -->
   If the product added any collection (analytics, page content, new APIs), the answers
   change: underselling collection gets extensions rejected or taken down. Data a feature
   keeps only on the device (`chrome.storage`, never sent anywhere) is not collected in the
   store's sense: those categories stay "No", and the privacy policy says what stays on
   the device (its section "Data that stays on your device"). Then check:
   - The dashboard has a privacy policy URL. In early 2027 Google requires one for every
     new item and every update, also when the extension collects nothing
     (https://developer.chrome.com/blog/cws-updates-dec-2026).
   - The privacy policy and terms in `apps/site` are deployed, linked, and have no
     `[FILL IN` left (`grep -rn "FILL IN" apps/site/src`).
   - In `apps/extension/site.config.ts`, `urls.docs`, `urls.privacy`, `urls.welcome` and
     `supportEmail` are the product's own or empty (empty hides the link). Flag any
     `extensionstart.com` value: those are the kit's demo values, and the sign-in form
     links `urls.privacy`.
   - The website (`apps/site/src/site.ts`) describes this product, section by section:
     it ships with copy for a sample product (an AI side-panel assistant), and the wizard
     writes only `name`, `tagline` and `description`. Read every field: `hero`, `stage`
     (image, alt, the fake address bar and tabs), `steps` (`installWarning` is the line
     Chrome's install prompt really shows for this manifest, "" when it asks for no
     access to websites), `features` (each image and claim), `pricing` (the amounts the
     payment provider charges, or `plans: []` to hide the section), `faq`, `cta`, and
     `reviews` (real ones only). `grep -n "example" apps/site/src/site.ts` prints nothing
     (`url`, `supportEmail`, the stage address). The pictures in
     `apps/site/public/screenshots/` are this product's (the store screenshots from step 4
     fit), and so is the favicon, `apps/site/public/favicon.svg`.
   - The icon is the product's own, in all five sizes in `apps/extension/public/icon/`
     (16, 32, 48, 96, 128 px): `shasum -a 256 apps/extension/public/icon/128.png` must not
     print `ce3103f76d745ab18f641a2347243be56d01ac585b94c2b5354516ec225f6c51`, the
     kit's placeholder mug. The store listing, the toolbar and the hosted pages show it.
7. **Listing copy:** a single-purpose description matching what the extension does. Core
   listed functionality works for a fresh, signed-out review account.
   <!-- module:billing:start -->
   If `apps/extension/paywall.config.ts` sets `paidOnly: true`, the listing must carry
   the sentence in `site.config.ts` `store.paidDisclosure` (print it; CWS "Accepting
   Payment" policy) and the reviewer notes must include a test account plus how to
   reach the paid features (login-wall rejections are Yellow Magnesium: the reviewer could
   not reproduce). Otherwise the config guarantees a free path and the prompt is
   dismissible. For Edge, add the price range and trial terms to the listing.
   <!-- module:billing:end -->
8. **Firefox, if you list there:** `browser_specific_settings.gecko` in `wxt.config.ts`
   carries the add-on's permanent id (the wizard writes a unique one; never ship
   `extension@extensionstart.com`) and `data_collection_permissions`, which must match the
   privacy answers from step 6
   (https://extensionstart.com/docs/publishing/firefox-amo/#data-collection).
9. **Dry-run the upload**, but only once the one-time store setup below is done: a first
   submission is uploaded by hand, and before the store items and their secrets exist
   there is nothing to dry-run, so skip this step and say so in the checklist. Then:
   `pnpm submit:dry` (wraps `apps/extension/scripts/submit.mjs`). Real publishing runs
   from CI with scoped store credentials, never from a laptop.
10. **Extension ID for Google sign-in:** the store item has its own ID. Remind the user to
   either add `https://<store-id>.chromiumapp.org/` to the OAuth client, or paste the
   store's public key (dashboard → Package → View public key) into
   `apps/extension/extension-public-key.txt` and commit it, so development and the store
   share one ID. Edge Add-ons assigns yet another ID. Guide:
   https://extensionstart.com/docs/publishing/first-submission/#keep-one-extension-id

Definition of done: step 1 green, three zips build, the audit passes, the checklist from
steps 4 to 8 has no open items, and, once the one-time store setup exists, `pnpm submit:dry`
succeeds (a first submission skips it).

## Release pipeline

```
1. git tag v1.0.1 && git push origin v1.0.1
     → .github/workflows/release.yml
         checks   the full CI workflow (ci.yml), e2e included
         package  wxt zip (chrome/firefox/edge) · remote-code audit
                  · GitHub Release with zips + release notes
2. Actions → "Publish to stores" → Run workflow, tag v1.0.1
     → .github/workflows/publish-to-stores.yml
         submit   the release's zips → publish-browser-extension
                  (every store with credentials set)
```

Step 2 is the approval: nothing reaches a store until you start it, on every GitHub
plan. (GitHub offers required reviewers on environments only for public repositories
below Enterprise, so the kit does not rely on them.)

After the one-time setup below, a release is: bump `version` in
`apps/extension/wxt.config.ts`, tag, push that one tag (`--tags` also sends the starter's,
and GitHub starts no run for more than three at once), then run "Publish to stores" with
the tag. The zips are built from the committed `apps/extension/.env`: it holds only public
settings, and the run stops when it is not in the repository.

| What | Where |
| --- | --- |
| Zips | `pnpm zip` / `zip:firefox` / `zip:edge` → `apps/extension/.output/<name>-<version>-{chrome,firefox,edge}.zip`, `<name>` from `site.config.ts`; Firefox also emits `-sources.zip` (AMO requires it) |
| Submit wrapper | `apps/extension/scripts/submit.mjs`: picks the stores whose credentials are set, resolves the zips, runs the `publish-browser-extension` devDependency |
| Dry run | `pnpm submit:dry`: checks credentials against every configured store, uploads nothing; run it after any credential rotation |
| Release notes | `apps/extension/scripts/release-notes.mjs`: the commits since the previous tag |

Credential names are `publish-browser-extension`'s own env vars. Locally, export them
(or `pnpm --filter @extensionstart/extension exec publish-extension init` writes them to
the gitignored `.env.submit`, which `pnpm submit` reads); in CI they are GitHub secrets. A store with none of its secrets set
is skipped, so Chrome-only on day one is fine.

### Chrome Web Store (one-time)

- A developer account ($5), and the item created once by hand: the first upload cannot
  go through the API (upload any `pnpm zip` output as a draft to get an item ID).
- The upload uses the store's API v2 with a service account. Dev console →
  Account → note the **Publisher ID**; follow https://developer.chrome.com/docs/webstore/using-api
  (Cloud project, enable the Chrome Web Store API, service account + JSON key, grant it
  access under Account → API access).
- Secrets: `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`,
  `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`, `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY`.
- An update goes to every user. Above 10,000 users the store also allows a staged
  rollout: set the repo variable `CHROME_DEPLOY_PERCENTAGE` to `10`, then ramp with
  `pnpm --filter @extensionstart/extension exec publish-extension set-deploy-percentage --chrome-deploy-percentage 50`.
  Below 10,000 users the store rejects a publish that sets it. To upload without publishing, set
  `CHROME_PUBLISH_TYPE=STAGED_PUBLISH` in the workflow.

### Firefox Add-ons (one-time)

- An AMO account, and the add-on signed once by hand (upload the firefox zip and its
  `-sources.zip`). The gecko id in `wxt.config.ts` (`browser_specific_settings.gecko.id`)
  is the add-on's permanent identity: the wizard writes a unique one, which you can
  change to `name@your-domain` before that first upload, never after.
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
- **Variables** (optional): `CHROME_DEPLOY_PERCENTAGE`.
- Nothing else: the store upload runs only when someone with write access to the repo
  starts "Publish to stores".
