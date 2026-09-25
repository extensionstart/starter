/**
 * Storage schema migrations. They run on every worker start (one cheap read
 * when up to date), alongside the other background modules. Only the keys a
 * migration changes are written, so the others are never rolled back.
 *
 * To change a stored shape: bump `version`, add a numbered migration that
 * transforms the previous snapshot, and never delete old entries. Users
 * update from arbitrarily old versions and replay the whole chain. A
 * migration copies the snapshot, changes the copy, and returns it:
 *
 *   version: 2,
 *   migrations: {
 *     1: (data) => data,
 *     // v2: settings.theme is now settings.appearance.
 *     2: (data) => {
 *       const settings = data["settings"];
 *       if (typeof settings !== "object" || settings === null) return data;
 *       const { theme, ...rest } = settings as Record<string, unknown>;
 *       return { ...data, settings: { ...rest, appearance: theme } };
 *     },
 *   },
 */
import { defineMigrations } from "@extensionstart/core-ext";

export const migrations = defineMigrations({
  version: 1,
  migrations: {
    // v1 is the baseline schema: nothing to transform, the install is stamped.
    1: (data) => data,
  },
});
