/**
 * Storage schema versioning. chrome.storage carries data across
 * extension updates, so shape changes need explicit migrations — there is no
 * "fresh install" reset for existing users.
 *
 *   defineMigrations({
 *     version: 2,
 *     migrations: {
 *       // brings a v1 snapshot to v2
 *       2: (data) => {
 *         const { legacySettings, ...rest } = data;
 *         const mode = (legacySettings as { mode?: string } | undefined)?.mode;
 *         return { ...rest, settings: { theme: mode ?? "auto" } };
 *       },
 *     },
 *   });
 *
 * Runs at every worker start (one cheap read when up to date); pending
 * migrations apply sequentially over the full area snapshot, then only the
 * keys they changed are written (with the version stamp) and the keys they
 * dropped are removed. Other modules start at the same time, so a key no
 * migration touches is never written back from the old snapshot. Await
 * `.ready` before reading a key a migration reshapes. A downgrade
 * (stored > target) is left untouched.
 */

type Snapshot = Record<string, unknown>;

export interface MigrationsOptions {
  /** Current schema version; bump together with a new migrations entry. */
  version: number;
  /** Migration N transforms a version-(N-1) snapshot into version N. */
  migrations: Record<number, (data: Snapshot) => Snapshot>;
}

/** Pure core: apply every pending migration in order. Exported for tests. */
export function runMigrations(
  stored: number,
  options: MigrationsOptions,
  snapshot: Snapshot,
): { snapshot: Snapshot; applied: number[] } {
  const applied: number[] = [];
  let current = snapshot;
  for (let v = stored + 1; v <= options.version; v++) {
    const migrate = options.migrations[v];
    if (!migrate) {
      throw new Error(`[core-ext] missing migration ${v} (stored schema ${stored}, target ${options.version})`);
    }
    current = migrate(current);
    applied.push(v);
  }
  return { snapshot: current, applied };
}

export interface MigrationsHandle {
  /** Resolves once storage is at the target version (list of versions applied). */
  readonly ready: Promise<number[]>;
}

export function defineMigrations(options: MigrationsOptions): MigrationsHandle {
  const versionKey = "schemaVersion";
  const area = chrome.storage.local;

  const readAll = () =>
    new Promise<Snapshot>((resolve, reject) => {
      area.get(null, (items) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) reject(new Error(lastError.message ?? "storage.get failed"));
        else resolve(items);
      });
    });

  const ready = (async (): Promise<number[]> => {
    const all = await readAll();
    const stored = typeof all[versionKey] === "number" ? (all[versionKey] as number) : 0;
    if (stored >= options.version) return []; // up to date (or downgrade: hands off)

    const data = { ...all };
    delete data[versionKey];
    const { snapshot, applied } = runMigrations(stored, options, data);

    // Migrations copy shallowly, so an untouched key keeps its value's identity.
    const changed = Object.fromEntries(Object.entries(snapshot).filter(([key, value]) => data[key] !== value));
    const removed = Object.keys(data).filter((key) => !(key in snapshot));
    await new Promise<void>((resolve, reject) => {
      area.set({ ...changed, [versionKey]: options.version }, () => {
        const lastError = chrome.runtime.lastError;
        if (lastError) reject(new Error(lastError.message ?? "storage.set failed"));
        else resolve();
      });
    });
    if (removed.length > 0) {
      await new Promise<void>((resolve) => area.remove(removed, () => resolve()));
    }
    return applied;
  })();

  return { ready };
}
