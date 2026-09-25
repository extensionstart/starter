/**
 * The one idiom for reading background-single-writer state.
 *
 * The background is the only writer of keys like `user`, `entitlements`,
 * `access`, `broadcasts`; every surface (popup, side panel, content-script
 * shadow roots) reads them through a storage view:
 * one initial read + one `storage.onChanged` subscription + a normalize
 * step, with a guard so a change event that lands before the initial read
 * resolves is never clobbered by it.
 *
 * The returned shape is `useSyncExternalStore`-compatible, so React layers
 * stay thin:
 *
 *   const view = defineStorageView("user", normalizeUser);
 *   useSyncExternalStore(view.subscribe, view.getSnapshot);
 *
 * Nothing touches chrome.storage until the first `subscribe`, so defining a
 * view at module scope is free.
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
   * Value served before the first read resolves — lets a view distinguish
   * "still loading" from "nothing stored". Defaults to `normalize(undefined)`.
   */
  initial?: V;
}

/**
 * A read-only view over one background-written storage key. `normalize`
 * receives the raw stored value (`undefined` when the key is absent or
 * removed) and must return the view value — never throw on junk input.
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
      // An onChanged event may have arrived first — don't clobber it.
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
