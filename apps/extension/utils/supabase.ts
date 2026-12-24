// module:backend-supabase
/**
 * The Supabase client, background only. Set WXT_SUPABASE_URL and
 * WXT_SUPABASE_ANON_KEY in apps/extension/.env; the anon key is public by
 * design, and row security is the authority. Until both are set, nothing
 * touches the network: the background checks `supabaseConfigured` first.
 *
 * The client options suit an MV3 service worker:
 * - Sessions persist in the extension origin's IndexedDB. A worker has no
 *   localStorage, and module globals die with it. Not chrome.storage.local
 *   either: content scripts can read that area, and a session holds a
 *   refresh token.
 * - autoRefreshToken is off: supabase-js refreshes on a setInterval, and a
 *   background timer dies with the worker. getSession() refreshes an
 *   expired session when it is read.
 * - PKCE: sign-in runs through chrome.identity.launchWebAuthFlow and
 *   exchanges the code with the verifier this storage kept.
 * - detectSessionInUrl is off: a worker has no page URL.
 * - Realtime's heartbeat runs every 40 seconds, past Chrome's 30-second idle
 *   limit. The default, 25, would keep the worker up and one of the project's
 *   Realtime connections taken for as long as the browser runs.
 */
import { createClient } from "@supabase/supabase-js";

const env = import.meta.env;
const url = env.WXT_SUPABASE_URL as string | undefined;
const anonKey = env.WXT_SUPABASE_ANON_KEY as string | undefined;

/**
 * False until both env values are set. The background skips everything that
 * would reach the network, and the UI shows the "Connect your Supabase
 * project" notice until this is true.
 */
export const supabaseConfigured = Boolean(url && anonKey);

/** supabase-js session storage in the extension origin's IndexedDB (one key-value store). */
export function indexedDbStorage(dbName = "extensionstart-auth") {
  const STORE = "kv";
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(`indexedDB.open(${dbName}) failed`));
    }));
  const run = async <T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>) => {
    const store = (await open()).transaction(STORE, mode).objectStore(STORE);
    return new Promise<T>((resolve, reject) => {
      const request = op(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  };
  return {
    async getItem(key: string): Promise<string | null> {
      const value: unknown = await run("readonly", (store) => store.get(key));
      return typeof value === "string" ? value : null;
    },
    async setItem(key: string, value: string): Promise<void> {
      await run("readwrite", (store) => store.put(value, key));
    },
    async removeItem(key: string): Promise<void> {
      await run("readwrite", (store) => store.delete(key));
    },
  };
}

// `||`, not `??`: the wizard writes the two keys empty until the Supabase step
// fills them, and createClient throws on an empty URL at import time.
export const supabase = createClient(url || "https://placeholder.supabase.co", anonKey || "placeholder-anon-key", {
  auth: {
    storage: indexedDbStorage(),
    persistSession: true,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    flowType: "pkce",
  },
  realtime: { heartbeatIntervalMs: 40_000 },
});
