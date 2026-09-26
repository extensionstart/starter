// module:backend-supabase
/**
 * The Supabase client for the WXT_BACKEND=supabase build, the counterpart
 * of utils/firebase.ts. Config comes from env (the anon key is public by
 * design, like a Firebase web config): set WXT_SUPABASE_URL and
 * WXT_SUPABASE_ANON_KEY in apps/extension/.env.
 *
 * Boots safely on placeholders: nothing touches the network until an auth
 * or data operation runs, and the background modules guard those on
 * `supabaseConfigured`.
 *
 * The client options are the MV3-correct ones:
 * - Sessions persist in the extension origin's IndexedDB (a service worker
 *   has no localStorage, and module globals die with the worker). Not
 *   chrome.storage.local: content scripts can read that area, and a session
 *   holds a refresh token. Firebase's web-extension persistence keeps its
 *   session the same way.
 * - autoRefreshToken is off: supabase-js refreshes on a setInterval, which
 *   breaks the no-timers-in-the-background rule and stops when the worker
 *   sleeps. getSession() refreshes an expired session when it is read.
 * - PKCE: sign-in runs through chrome.identity.launchWebAuthFlow and
 *   exchanges the code with the verifier this storage persisted.
 * - detectSessionInUrl is off: a worker has no page URL.
 */
import { createClient } from "@supabase/supabase-js";

const env = import.meta.env;
const url = env.WXT_SUPABASE_URL as string | undefined;
const anonKey = env.WXT_SUPABASE_ANON_KEY as string | undefined;

/**
 * False until both env values are set. Background modules skip network
 * work (anonymous sign-in, watchers, token ops) and the UI shows the
 * "connect your backend" state until this flips true.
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
});
