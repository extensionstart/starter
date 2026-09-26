---
description: Change a chrome.storage shape safely with a numbered defineMigrations bump
argument-hint: what changes, e.g. "rename settings.theme to settings.appearance"
---

Make this storage-shape change, with a migration: **$ARGUMENTS**

Storage shapes are versioned. Users update from arbitrarily old versions and replay the
whole migration chain, so ANY change to a stored shape (new key with a non-trivial
default, rename, restructure, deletion) ships with a numbered migration in the same PR.

1. Open `apps/extension/entrypoints/background/migrations.ts` — the kit's
   `defineMigrations({ version, migrations })` from `@extensionstart/core-ext`.
2. Bump `version` by exactly 1 and add a migration under that number that transforms the
   PREVIOUS snapshot into the new shape. Rules:
   - Never delete or renumber existing migrations — the chain replays from the user's
     stored version.
   - Migrations are pure `(data) => data` transforms over the storage snapshot; return
     a new object (the file's header shows one: copy, change the copy, return it).
   - Handle missing/partial data: a user may have never written the key you're migrating.
   - Migrations run before anything reads storage on every worker start, so keep them
     cheap and idempotent-safe.
3. Update the code that reads/writes the shape (stores in `apps/extension/utils/`,
   background modules). Remember the single-writer pattern — don't add competing
   writers: `storage.local.user` is written only by the background auth watcher.
   <!-- module:billing:start -->
   `storage.local.entitlements` only by the billing watcher, and `storage.local.access`
   and `storage.local.paywall` only by `background/paywall.ts`.
   <!-- module:billing:end -->
4. Pick the right storage area for any NEW data: `storage.session` for ephemeral/token
   data; `storage.sync` only within its quotas (100KB total / 8KB per item / 512 items /
   120 writes-min); otherwise `storage.local`.
5. **Tests:** add/extend a unit test covering the new migration (old snapshot in → new
   shape out, including the missing-data case). The e2e suite already asserts the schema
   version is stamped on install (`apps/extension/e2e/extension.spec.ts`) —
   update the expected version there if it is pinned.

Definition of done — all must pass from the repo root:
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
