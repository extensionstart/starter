---
description: Change a chrome.storage shape safely with a numbered defineMigrations bump
argument-hint: what changes, e.g. "rename settings.theme to settings.appearance"
---

Make this storage-shape change, with a migration: **$ARGUMENTS**

Storage shapes are versioned. Users update from arbitrarily old versions and replay the
whole migration chain, so any change to a stored shape (a new key with a non-trivial
default, a rename, a restructure, a deletion) ships with a numbered migration in the same
commit.

1. Open `apps/extension/entrypoints/background/migrations.ts`: the kit's
   `defineMigrations({ version, migrations })` from `@extensionstart/core-ext`. It migrates
   `storage.local` only; a `storage.sync` or `storage.session` shape change needs its own
   handling.
2. Bump `version` by exactly 1 and add a migration under that number that transforms the
   previous snapshot into the new shape. Rules:
   - Never delete or renumber existing migrations: the chain replays from the user's
     stored version.
   - A migration is a pure `(data) => data` transform over the `storage.local` snapshot
     that returns a new object (the file's header shows one: copy, change the copy,
     return it). Only the keys it changes are written back.
   - Handle missing or partial data: a user may never have written the key you migrate.
   - Migrations run on every worker start alongside the other background modules, not
     before them: code that reads a key the migration reshapes awaits `migrations.ready`
     (exported from `migrations.ts`) first.
3. Update the code that reads and writes the shape (stores in `apps/extension/utils/`,
   background modules). Keep the single-writer pattern and don't add competing writers:
   `storage.local.user` is written only by `background/auth.ts`.
   <!-- module:billing:start -->
   `storage.local.entitlements` only by `background/entitlements.ts` (plus the fresh credit
   balance a consume returns, in `background/billing.ts`), and `storage.local.access` and
   `storage.local.paywall` only by `background/paywall.ts`.
   <!-- module:billing:end -->
4. Pick the right storage area for any new data: `storage.session` for ephemeral or token
   data; `storage.sync` only within its quotas (100KB total / 8KB per item / 512 items /
   120 writes a minute); otherwise `storage.local`.
5. **Tests:** add or extend a unit test covering the new migration (old snapshot in, new
   shape out, including the missing-data case). The e2e suite pins the stamped schema
   version (`schemaVersion` in `apps/extension/e2e/extension.spec.ts`): update it to the
   new `version`.

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
