# firebase-hosting — the Firebase stack's Hosting

Your project's Firebase Hosting (`https://<project-id>.web.app`, the same
site as `https://<project-id>.firebaseapp.com`). Every Firebase clone
deploys it, because the extension and the API send people here:

- `/`: your website, the site template (`apps/site`) when the clone keeps
  it: landing, `/help/`, `/privacy/`, `/terms/`, `/welcome/`. The
  predeploy (`stage.mjs`) builds it and stages it with the pages below.
- `/success`, `/cancel`, `/portal`: where checkout and the customer portal
  return (the API's fallback when no `BILLING_*_URL` is set in
  `backend/functions/.env`); the extension closes the tab on arrival.
- `/uninstall`: the uninstall survey the extension opens when it is
  removed (`WXT_FIREBASE_HOSTING_URL`); it posts to the API's `/uninstall`.
- `page.css`: the look of the return pages and the survey. The Supabase
  function serves the return pages with it inlined.
- `/auth` with `signInWithPopup.js`: the page the offscreen sign-in fallback
  frames (Chromium, when `WXT_GOOGLE_OAUTH_CLIENT_ID` is unset; see
  https://extensionstart.com/docs/guides/auth/). Only an extension may
  frame it (a `frame-ancestors chrome-extension:` header in
  `firebase.json`), and it answers only a `chrome-extension://` parent.

## Deploy

The wizard's Firebase step deploys it (Hosting needs no Blaze plan) and
points the extension's Help & support and privacy link at the website.
`pnpm firebase:deploy` in `backend/functions` deploys it again after the
API. On its own, from this directory:

```sh
firebase use <your-project-id>
firebase deploy --only hosting
```

The predeploy hook refuses the checked-in placeholder project
(`../functions/scripts/check-project.mjs`).

Before the first deploy, paste your Firebase web-app config (Firebase
console → Project settings) into `public/signInWithPopup.js`, where the
TODO marker sits; the wizard's `--firebase` step does it for you. In
`apps/extension/.env`, `WXT_FIREBASE_HOSTING_URL` is this origin
(`https://<project-id>.firebaseapp.com`).
