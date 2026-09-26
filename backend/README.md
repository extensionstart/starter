# backend/ (Firebase stack)

<!-- module:backend-supabase:start -->
The Supabase stack is in `supabase/` (its own README). `payments/` holds the
provider seeds both stacks run.

<!-- module:backend-supabase:end -->
## functions/: the API

A Cloud Functions v2 Hono app behind a single `api` onRequest function.
`src/routes.ts` holds the routes every stack serves and `src/index.ts`
wires them to Firestore and Firebase Auth. Routes: `/health`,
`/auth/revoke`.
<!-- module:billing:start -->
Billing adds `/billing/checkout|portal|prices|webhook`,
`/credits/consume|balance` and `/gate/events` (the paywall usage mirror).
<!-- module:billing:end -->
<!-- module:uninstall-feedback:start -->
`/uninstall` receives the uninstall survey.
<!-- module:uninstall-feedback:end -->

Setup and deploy: `firebase use <your-project-id>`, `cp .env.example .env`
(`.env` is gitignored and per-project), then `pnpm firebase:deploy`.
<!-- module:billing:start -->
Fill in the `BILLING_*` values first and follow the billing guide
(https://extensionstart.com/docs/guides/billing/, single-deploy order);
`pnpm run doctor` verifies the chain.
<!-- module:billing:end -->

`firebase:deploy` runs the functions deploy with `--force`: Cloud
Functions v2 builds a container image per deploy into Artifact Registry,
and without a cleanup policy the Firebase CLI stops the first deploy of a
project to ask how many days to keep them. `--force` applies the CLI's
default (images older than one day are deleted) without asking; it also
removes functions that are gone from the source without a confirmation,
which is what a deploy of this single `api` codebase should do. Change the
policy any time: `firebase functions:artifacts:setpolicy --days N`.

Cloud Build installs the function with `npm ci` from
`functions/package-lock.json`, npm's lockfile beside the workspace's pnpm
one: after changing a dependency in `functions/package.json`, refresh it
with `npm install --package-lock-only --ignore-scripts` in `functions/`
(CI's install-parity step fails while it is stale).

## firebase-hosting/: the Hosting site

Your project's Firebase Hosting (`https://<project-id>.web.app`, the same
site as `https://<project-id>.firebaseapp.com`). Every Firebase clone
deploys it, because the extension and the API send people here:

- `/`: your website, the site template (`apps/site`): landing, `/help/`,
  `/privacy/`, `/terms/`, `/welcome/`. The predeploy (`stage.mjs`) builds
  it and stages it with the pages below.
- `/success`, `/cancel`, `/portal`: where checkout and the customer portal
  return (the API's fallback when no `BILLING_*_URL` is set in
  `functions/.env`); the extension closes the tab on arrival.
<!-- module:uninstall-feedback:start -->
- `/uninstall`: the uninstall survey the extension opens when it is
  removed (`WXT_FIREBASE_HOSTING_URL`); it posts to the API's `/uninstall`.
<!-- module:uninstall-feedback:end -->
- `page.css`: the look of these pages.
- `/auth` with `signInWithPopup.js`: the page the offscreen sign-in fallback
  frames (Chromium, when `WXT_GOOGLE_OAUTH_CLIENT_ID` is unset; see
  https://extensionstart.com/docs/guides/auth/). Only an extension may
  frame it (a `frame-ancestors chrome-extension:` header in
  `firebase.json`), and it answers only a `chrome-extension://` parent.

The wizard's Firebase step deploys it (Hosting needs no Blaze plan), pastes
your Firebase web-app config into `public/signInWithPopup.js` (the TODO
marker), and points the extension's Help & support and privacy link at the
website. `pnpm firebase:deploy` in `functions/` deploys it again after the
API. On its own, from `firebase-hosting/`:

```sh
firebase use <your-project-id>
firebase deploy --only hosting
```

In `apps/extension/.env`, `WXT_FIREBASE_HOSTING_URL` is this origin
(`https://<project-id>.firebaseapp.com`).

## Project guard

Every script that touches a Firebase project (`firebase:deploy`, the
`seed:*` scripts, `stripe:webhook`, `stripe:listen`, `doctor`, and the
Hosting predeploy) refuses to run when no project is selected or it is the
checked-in placeholder `your-firebase-project-id`: run
`firebase use <your-project-id>` in the relevant directory first (the
choice persists in a gitignored/local `.firebaserc`). One guard,
`functions/scripts/check-project.mjs`, serves them all: as the predeploy
hook of both deploys it checks the project the deploy targets
(`--project` included), and the scripts check the one `.firebaserc`
selects. A seed that finds its key in the environment (the Supabase
stack's way) asks no project at all.

## Firebase config in CI builds

The extension's checked-in Firebase config is placeholders (paste your own
into `apps/extension/utils/firebase.ts`, the one obvious way). A CI or e2e
build can inject it through the environment instead: set these in
`apps/extension/.env` (gitignored) and never commit real values anywhere
in the repo:

```sh
WXT_FIREBASE_API_KEY=…
WXT_FIREBASE_AUTH_DOMAIN=…
WXT_FIREBASE_PROJECT_ID=…
WXT_FIREBASE_STORAGE_BUCKET=…
WXT_FIREBASE_MESSAGING_SENDER_ID=…
WXT_FIREBASE_APP_ID=…
```
