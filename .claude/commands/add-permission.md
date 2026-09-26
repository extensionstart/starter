---
description: Add a chrome.* permission the safe way — manifest + module.json rationale + e2e guard
argument-hint: permission + why, e.g. "contextMenus for the right-click action"
---

Add a new extension permission: **$ARGUMENTS**

Hard rule: **the permission lands BEFORE the code that uses the API.** A missing
permission makes the `chrome.*` API `undefined`; a module-scope throw then kills the
ENTIRE background graph and every message hangs forever (this happened with `alarms` —
the e2e suite exists to catch it).

1. **Manifest** — `apps/extension/wxt.config.ts`, the `permissions` array inside
   `manifest: ({ browser }) => ...`. Note it is per-browser: Firefox rejects unknown
   permissions at AMO lint, so Chromium-only permissions (`offscreen`, `sidePanel`, …)
   go only in the non-Firefox branch. Never hand-edit a generated `manifest.json`.
2. **Owning module** — every permission belongs to a module. Add it to that module's
   `module.json` (`permissions` / `hostPermissions`) with the rationale in the
   `description`, in the same PR as the code. The pruner and the CWS listing
   justifications read from these manifests. Shape: `tooling/config/module.schema.json`
   (example: `apps/extension/modules/broadcasts/module.json`). If the feature is core (not
   prunable), the permission still needs its rationale as a comment next to the
   `wxt.config.ts` entry.
3. **Scope check** — before adding, confirm there is no narrower path:
   - Prefer `activeTab` + programmatic injection for user-invoked features (zero
     install-time host warning).
   - Never request `<all_urls>`, `webRequest`, `cookies`, `history`, or `management`
     "for later" — each is a review escalator; add them only WITH the feature that
     needs them.
   - Host permissions: narrowest match pattern that works.
4. **Firefox guard** — if the API doesn't exist on Firefox, guard call sites
   (`browser.<api>?.…`) and keep the permission out of the Firefox manifest branch.
5. **E2e guard** — extend `apps/extension/e2e/extension.spec.ts`: after install, the
   background must still answer a message (proves the module graph evaluated), and if
   practical assert the new API object is defined in the worker. Then run the suite —
   it builds the real extension, so a manifest/permission mismatch fails here.
6. **Disclosures** — if the permission changes what data the extension can touch,
   update the privacy answers before the next store submission:
   https://extensionstart.com/docs/publishing/privacy-disclosures/.

Definition of done — all must pass from the repo root:
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
