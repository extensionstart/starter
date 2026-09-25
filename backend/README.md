# backend/

- `firebase-hosting/` — Firebase Hosting site: the checkout success, cancel
  and portal return pages, the uninstall survey, and the hosted
  `signInWithPopup` page used by the offscreen auth fallback (reserved
  `/__/auth/*` handlers); see its README. Before deploying, paste YOUR Firebase web
  config into `public/signInWithPopup.js` (TODO marker; the wizard's
  `--firebase` step does it). `pnpm firebase:deploy` in `functions/` deploys
  this site too; standalone, from this directory:
  `firebase use <your-project-id> && firebase deploy --only hosting`.
- `functions/` — Cloud Functions v2 Hono app behind a single `api` onRequest
  function. Routes: `/health`, `/billing/checkout|portal|prices|webhook`,
  `/credits/consume|balance`, `/gate/events` (paywall usage mirror),
  `/auth/revoke`, `/uninstall`. `src/routes.ts` holds the routes both
  backends serve and `src/index.ts` wires them to Firestore and Firebase
  Auth. Setup + deploy:
  `firebase use <your-project-id>`, `cp .env.example .env` (fill in the
  `BILLING_*` values — `.env` is gitignored and per-project), then follow
  the billing guide (https://extensionstart.com/docs/guides/billing/ —
  single-deploy order); `pnpm run doctor` verifies the chain.
  `firebase:deploy` runs the functions deploy with `--force`: Cloud
  Functions v2 builds a container image per deploy into Artifact Registry,
  and without a cleanup policy the Firebase CLI stops the first deploy of
  a project to ask how many days to keep them. `--force` applies the CLI's
  default (images older than one day are deleted) without asking; it also
  removes functions that are gone from the source without a confirmation,
  which is what a deploy of this single `api` codebase should do. Change
  the policy any time: `firebase functions:artifacts:setpolicy --days N`.
  Cloud Build installs the function with `npm ci` from
  `functions/package-lock.json`, npm's lockfile beside the workspace's pnpm
  one: after changing a dependency in `functions/package.json`, refresh it
  with `npm install --package-lock-only --ignore-scripts` in `functions/`
  (CI's install-parity step fails while it is stale).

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
