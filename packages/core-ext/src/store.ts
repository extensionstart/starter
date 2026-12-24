/**
 * A read-write store backed by chrome.storage, usable in every context.
 * Storage is the source of truth; the in-memory copy is a cache that
 * rehydrates on start and follows other contexts' writes through
 * `storage.onChanged`.
 *
 *   const settings = defineStore({ key: "settings", area: "local", defaults: { theme: "auto" } });
 *   await settings.ready;
 *   settings.get().theme;
 *   await settings.set({ theme: "dark" });
 *
 * The onChanged listener is registered when you call defineStore, so call it
 * at the top level of the service worker.
 */
import { assertSyncRegistration } from "./registration";

export type StorageAreaName = "local" | "session" | "sync";

export interface StoreOptions<T extends object> {
  key: string;
  /** @default "local" */
  area?: StorageAreaName;
  defaults: T;
}

export interface Store<T extends object> {
  /** Resolves once the cache is hydrated from storage. Await it before get(). */
  readonly ready: Promise<void>;
  /** The current value. Throws if called before `ready` resolves. */
  get(): T;
  /** Shallow-merges a patch and persists it. Rejects when storage refuses the write (quota, for example). */
  set(patch: Partial<T>): Promise<void>;
  subscribe(listener: (value: T) => void): () => void;
}

export function defineStore<T extends object>(options: StoreOptions<T>): Store<T> {
  const { key, defaults } = options;
  const areaName = options.area ?? "local";
  const storageArea = chrome.storage[areaName];

  let cache: T = { ...defaults };
  let hydrated = false;
  /** Own writes under way: until they are stored, a change event is older than the cache. */
  let writing = 0;
  const listeners = new Set<(value: T) => void>();

  const notify = () => {
    for (const listener of listeners) listener(cache);
  };

  assertSyncRegistration(`store "${key}" (storage.onChanged)`);
  chrome.storage.onChanged.addListener((changes, changedArea) => {
    if (changedArea !== areaName) return;
    const change = changes[key];
    if (!change || writing > 0) return;
    cache = { ...defaults, ...(change.newValue as Partial<T> | undefined) };
    notify();
  });

  const ready = new Promise<void>((resolve, reject) => {
    storageArea.get(key, (result) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message ?? `storage.${areaName}.get failed`));
        return;
      }
      cache = { ...defaults, ...(result[key] as Partial<T> | undefined) };
      hydrated = true;
      resolve();
    });
  });

  const persist = (value: T) =>
    new Promise<void>((resolve, reject) => {
      storageArea.set({ [key]: value }, () => {
        const lastError = chrome.runtime.lastError;
        if (lastError) reject(new Error(lastError.message ?? `storage.${areaName}.set failed`));
        else resolve();
      });
    });

  return {
    ready,
    get() {
      if (!hydrated) {
        throw new Error(`[core-ext] store "${key}" read before hydration. Await store.ready first.`);
      }
      return cache;
    },
    async set(patch) {
      // No await once hydrated: a get() right after this call sees the patch.
      if (!hydrated) await ready;
      cache = { ...cache, ...patch };
      notify();
      writing++;
      await persist(cache).finally(() => writing--);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
