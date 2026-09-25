# Store publishing

Engineering-side runbook for shipping to the Chrome Web Store, Firefox
Add-ons (AMO), and Microsoft Edge Add-ons. The pipeline:

```
git tag v1.0.1 && git push --tags
  → .github/workflows/release.yml
      checks   the full CI workflow (ci.yml), e2e included
      package  wxt zip (chrome/firefox/edge) · remote-code audit
               · GitHub Release with zips + release notes
      submit   ⏸ waits for approval on the `store-publish` environment
               → publish-browser-extension (all stores with creds set)
```

Everything below is one-time setup per store, then releases are: bump
`version` in `apps/extension/wxt.config.ts`, tag, push, approve.

## The pieces

| What | Where |
| --- | --- |
| Zip scripts | `pnpm --filter @extensionstart/extension zip` / `zip:firefox` / `zip:edge` |
| Zip filenames | `.output/extensionstartextension-<version>-{chrome,firefox,edge}.zip` + `-sources.zip` (firefox emits both; AMO requires sources) |
| Submit wrapper | `apps/extension/scripts/submit.mjs` — picks targets by which env vars are set, resolves zip paths, runs the `publish-browser-extension` devDependency |
| Dry run | `pnpm --filter @extensionstart/extension submit:dry` — validates credentials, uploads nothing |
| Release notes | `apps/extension/scripts/release-notes.mjs` — the commits since the previous tag, zero deps |
| Store assets | `apps/extension/store-assets/` — screenshot/tile/marquee PNG generator (its README) |

All credential names below are `publish-browser-extension`'s own env vars —
no mapping layer. Locally, export them (or use `pnpm --filter @extensionstart/extension exec publish-extension init`
to write a `.env`, which is gitignored); in CI they're GitHub secrets.

## Chrome Web Store

Prereqs: a [developer account]( https://chrome.google.com/webstore/devconsole)
($5 one-time), and the extension created once by hand (first upload can't be
done via API — upload any zip as a draft to get an item ID). Upload a `wxt zip`
output: unpacked builds carry a manifest `key` (from
`apps/extension/extension-public-key.txt`), which a new item rejects, and the
zip hook in `wxt.config.ts` removes it from the zipped manifest. The store item's ID differs
from the dev ID; see the docs' "Keep one extension ID" section.

Use **API v2** (service account). v1.1 (OAuth client + refresh token) is
deprecated and **stops working 2026-10-15**.

1. Chrome Web Store dev console → **Account** → note your **Publisher ID**.
2. Follow the [CWS API v2 setup](https://developer.chrome.com/docs/webstore/using-api)
   — create a Google Cloud project, enable the Chrome Web Store API, create
   a **service account**, download its JSON key, and grant the service
   account access in the dev console (Account → API access).
3. Secrets: `CHROME_EXTENSION_ID` (from the item URL),
   `CHROME_PUBLISHER_ID`, `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL` and
   `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` (both from the JSON key).

Legacy v1.1 (only if you must): `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`,
`CHROME_REFRESH_TOKEN`, and set the repo **variable**
`CHROME_API_VERSION=v1.1` (defaults to `v2` in release.yml).

### Staged rollout

`release.yml` submits with `CHROME_DEPLOY_PERCENTAGE` (repo variable,
default **10**): the new version goes to 10% of users, then you ramp with

```sh
pnpm --filter @extensionstart/extension exec publish-extension set-deploy-percentage --chrome-deploy-percentage 50
```

(same credentials in the env). **CWS only offers partial rollout to items
with >10,000 users** — below that, set the repo variable
`CHROME_DEPLOY_PERCENTAGE=100` or the publish call is rejected. To submit
without publishing at all (finish rollout by hand in the console), set the
`CHROME_PUBLISH_TYPE=STAGED_PUBLISH` env in the workflow.

## Firefox Add-ons (AMO)

Prereqs: an [AMO account](https://addons.mozilla.org), and the add-on
**signed once by hand** (first submission creates the listing; upload
`extensionstartextension-<v>-firefox.zip` + the `-sources.zip`).

1. Replace the placeholder gecko id in `wxt.config.ts`
   (`browser_specific_settings.gecko.id`) with your own before that first
   submission — it's the permanent identity of the add-on.
2. [AMO API credentials](https://addons.mozilla.org/developers/addon/api/key/)
   → **JWT issuer** + **JWT secret**.
3. Secrets: `FIREFOX_EXTENSION_ID` (the gecko id, e.g.
   `extension@extensionstart.com`), `FIREFOX_JWT_ISSUER`,
   `FIREFOX_JWT_SECRET`.

AMO reviews require **source code** because the zips are bundled —
`wxt zip -b firefox` emits `…-sources.zip` automatically and
`submit.mjs` attaches it (`--firefox-sources-zip`). CI also runs
`web-ext lint` against the firefox build on every commit.

## Edge Add-ons (Partner Center)

Prereqs: a [Partner Center account](https://partner.microsoft.com/dashboard/microsoftedge/)
(free), extension created once by hand (first upload is manual, like CWS).

1. Partner Center → **Account settings → Publish API** → enable and
   generate credentials: **Client ID** + **API key**.
2. Secrets: `EDGE_PRODUCT_ID` (from the product page URL), `EDGE_CLIENT_ID`,
   `EDGE_API_KEY`.

**The API key expires every 72 days.**
`.github/workflows/edge-key-reminder.yml` opens a reminder issue every
other month — rotate in Partner Center, update `EDGE_API_KEY`, close the
issue. Verify any rotation with `submit:dry`.

The Edge build is plain Chromium output (`wxt zip -b edge` →
`.output/edge-mv3/`); Edge supports `sidePanel`/`offscreen`, so the
manifest needs no Edge-specific tweaks.

## GitHub configuration checklist

**Secrets** (Settings → Secrets and variables → Actions → Secrets):

| Store | Required secrets |
| --- | --- |
| Chrome (API v2) | `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`, `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` |
| Chrome (legacy v1.1) | `CHROME_EXTENSION_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` |
| Firefox | `FIREFOX_EXTENSION_ID`, `FIREFOX_JWT_ISSUER`, `FIREFOX_JWT_SECRET` |
| Edge | `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY` |

A store with none of its secrets set is simply skipped by `submit.mjs` —
you can go Chrome-only on day one and add AMO/Edge later without touching
the workflow.

**Variables** (optional): `CHROME_DEPLOY_PERCENTAGE` (default 10 — set 100
for <10k-user items), `CHROME_API_VERSION` (default v2).

**Environment**: create `store-publish` (Settings → Environments) and add
**Required reviewers**. The `submit` job references it, so every release
pauses after the GitHub Release is created and waits for a human to click
*Approve* before anything is uploaded to a store. Scope the store secrets
to this environment if you want them unreadable from other workflows.

## Dry run

Locally, with creds exported (or in a `.env` consumed by your shell):

```sh
pnpm --filter @extensionstart/extension zip          # + zip:firefox, zip:edge
pnpm --filter @extensionstart/extension submit:dry
```

Checks authentication against every store whose credentials are present
and reports what *would* be uploaded — nothing is submitted. Run it after
any credential rotation.

## Store listing assets

Screenshots (1280×800 ×5), the CWS small promo tile (440×280) and marquee
(1400×560) are generated from HTML templates with the kit's design tokens:
`pnpm --filter @extensionstart/extension store-assets` — see
`apps/extension/store-assets/README.md` for dropping in real UI captures.
