---
description: Add a chrome.* permission the safe way (manifest + module.json rationale + e2e guard)
argument-hint: permission + why, e.g. "contextMenus for the right-click action"
---

Add a new extension permission: **$ARGUMENTS**

Hard rule: **the permission lands before the code that uses the API.** A missing
permission makes the `chrome.*` API `undefined`; a module-scope throw then kills the
entire background graph and every message hangs forever (this happened with `alarms`,
and the e2e suite exists to catch it).

1. **Manifest:** the `permissions` array in `apps/extension/wxt.config.ts`, inside
   `manifest: ({ browser }) => ...`. It is per-browser: Firefox rejects unknown
   permissions at AMO lint, so Chromium-only permissions (`offscreen`, `sidePanel`, …)
   go only in the non-Firefox branch. Never hand-edit a generated `manifest.json`.
2. **Owning module:** every permission belongs to a module. Add it to that module's
   `module.json` (`permissions` / `hostPermissions`) with the rationale in its
   `description`, in the same commit as the code. The pruner and the store listing's
   justifications read these manifests. For your own feature, give it a module under
   `apps/extension/modules/<id>/` (shape: `tooling/config/module.schema.json`; example:
   `apps/extension/modules/broadcasts/module.json`; guide:
   https://extensionstart.com/docs/guides/modules/). `tooling/create/guards/manifests.test.js`
   (part of `pnpm test`) fails when `wxt.config.ts` and the manifests disagree.
3. **Scope check:** before adding, confirm there is no narrower path:
   - Prefer `activeTab` + programmatic injection for user-invoked features (zero
     install-time host warning).
   - Never request `<all_urls>`, `webRequest`, `cookies`, `history`, or `management`
     "for later": each is a review escalator; add them only with the feature that
     needs them.
   - Host permissions: the narrowest match pattern that works.
4. **Firefox guard:** if the API doesn't exist on Firefox, guard call sites
   (`browser.<api>?.…`) and keep the permission out of the Firefox manifest branch.
5. **E2e guard:** extend `apps/extension/e2e/extension.spec.ts`: after install, the
   background must still answer a message (proves the module graph evaluated), and if
   practical assert the new API object is defined in the worker. Then run the suite:
   it builds the real extension, so a manifest/permission mismatch fails here.
6. **Disclosures:** if the permission changes what data the extension can touch,
   update the privacy answers before the next store submission
   (https://extensionstart.com/docs/publishing/privacy-disclosures/) and
   `apps/site/src/pages/privacy.astro`.

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
