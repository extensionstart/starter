/**
 * Storage schema versioning. chrome.storage.local keeps its data across
 * extension updates, so an existing user never gets a fresh start: every
 * change to a stored shape needs a migration.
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
 * It runs on every worker start (one cheap read when up to date). Pending
 * migrations run in order over a snapshot of the whole area; then only the
 * keys they changed are written, with the version stamp, and the keys they
 * dropped are removed. Other modules start at the same time, so a key no
 * migration touched is never written back from the old snapshot. Await
 * `.ready` before reading a key a migration reshapes. A downgrade (stored
 * version above the target) is left alone.
 */

type Snapshot = Record<string, unknown>;

export interface MigrationsOptions {
  /** The current schema version. Bump it together with a new migrations entry. */
  version: number;
  /** Migration N turns a version N-1 snapshot into version N. */
  migrations: Record<number, (data: Snapshot) => Snapshot>;
}

export interface MigrationsHandle {
  /** Resolves with the versions applied (empty when storage was up to date). */
  readonly ready: Promise<number[]>;
  /** The schema version this chain stamps. */
  readonly version: number;
}

const VERSION_KEY = "schemaVersion";

/** Runs a callback-style storage call as a promise that rejects on runtime.lastError. */
function storageCall<T>(what: string, call: (done: (result: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    call((result) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) reject(new Error(lastError.message ?? `storage.local.${what} failed`));
      else resolve(result);
    });
  });
}

function runMigrations(stored: number, options: MigrationsOptions, snapshot: Snapshot) {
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

export function defineMigrations(options: MigrationsOptions): MigrationsHandle {
  const area = chrome.storage.local;

  const ready = (async (): Promise<number[]> => {
    const all = await storageCall<Snapshot>("get", (done) => area.get(null, done));
    const stored = typeof all[VERSION_KEY] === "number" ? (all[VERSION_KEY] as number) : 0;
    if (stored >= options.version) return [];

    const data = { ...all };
    delete data[VERSION_KEY];
    const { snapshot, applied } = runMigrations(stored, options, data);

    // Migrations copy shallowly, so an untouched key keeps its value's identity.
    const changed = Object.fromEntries(Object.entries(snapshot).filter(([key, value]) => data[key] !== value));
    const removed = Object.keys(data).filter((key) => !(key in snapshot));
    await storageCall<void>("set", (done) => area.set({ ...changed, [VERSION_KEY]: options.version }, () => done()));
    if (removed.length > 0) {
      await storageCall<void>("remove", (done) => area.remove(removed, () => done()));
    }
    return applied;
  })();

  return { ready, version: options.version };
}
