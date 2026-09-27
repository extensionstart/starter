/**
 * A read-only view of one storage key the background writes (`user`,
 * `broadcasts`, and so on). Every surface (extension pages, content-script
 * shadow roots) reads those keys through a view: one initial read, one
 * `storage.onChanged` subscription, and a normalize step. A change event that
 * lands before the initial read resolves wins over it.
 *
 * The shape plugs straight into React:
 *
 *   const view = defineStorageView("user", normalizeUser);
 *   useSyncExternalStore(view.subscribe, view.getSnapshot);
 *
 * Nothing touches chrome.storage until the first `subscribe`, so defining a
 * view at module scope costs nothing.
 */

import type { StorageAreaName } from "./store";

export interface StorageView<V> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): V;
}

export interface StorageViewOptions<V> {
  /** Storage area holding the key (default "local"). */
  area?: StorageAreaName;
  /**
   * The value served until the first read resolves, so a view can tell
   * "still loading" from "nothing stored". Defaults to `normalize(undefined)`.
   */
  initial?: V;
}

/**
 * A read-only view of one background-written storage key. `normalize` gets
 * the raw stored value (`undefined` when the key is absent or removed) and
 * returns the view value. It must not throw on junk input.
 */
export function defineStorageView<V>(
  key: string,
  normalize: (raw: unknown) => V,
  options: StorageViewOptions<V> = {},
): StorageView<V> {
  const area = options.area ?? "local";
  let view: V = options.initial !== undefined ? options.initial : normalize(undefined);
  let settled = false;
  let started = false;
  const listeners = new Set<() => void>();

  const update = (raw: unknown) => {
    settled = true;
    view = normalize(raw);
    for (const listener of listeners) listener();
  };

  const start = () => {
    if (started) return;
    started = true;
    chrome.storage.onChanged.addListener((changes, changedArea) => {
      if (changedArea !== area) return;
      const change = changes[key];
      if (!change) return;
      update(change.newValue);
    });
    chrome.storage[area].get(key, (items) => {
      // An onChanged event that arrived first is newer than this read.
      if (settled) return;
      update(items[key]);
    });
  };

  return {
    subscribe(listener) {
      start();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => view,
  };
}
