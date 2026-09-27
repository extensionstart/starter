/**
 * A scoped, debounced MutationObserver for content scripts. A raw observer
 * on document.body with `subtree: true` fires constantly on busy pages; this
 * one stays cheap and leak-free:
 * - bursts collapse into one trailing callback (250ms by default);
 * - mutations inside `ignore` (your own hosts and injected nodes) are
 *   skipped, so your DOM writes never trigger you in a loop;
 * - it returns a disconnect function, and disconnects itself when the
 *   extension context goes away (an update or reload while the tab stays).
 */
import type { ContentScriptContext } from "#imports";

export interface ObserveDomOptions {
  /** @default document.body */
  root?: Node;
  /** Trailing debounce; 0 = every batch. @default 250 */
  debounceMs?: number;
  /** Also observe attribute changes. @default false */
  attributes?: boolean;
  /** Also observe text changes. @default false */
  characterData?: boolean;
  /** Elements whose inner mutations are ignored (your own UI/marks). */
  ignore?: () => Element[];
}

export function observeDom(
  ctx: ContentScriptContext,
  callback: (records: MutationRecord[]) => void,
  options: ObserveDomOptions = {},
): () => void {
  const debounceMs = options.debounceMs ?? 250;
  let pending: MutationRecord[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    const batch = pending;
    pending = [];
    if (batch.length > 0) callback(batch);
  };

  const observer = new MutationObserver((records) => {
    const ignored = options.ignore?.() ?? [];
    const relevant = records.filter(
      (record) => !ignored.some((el) => el === record.target || el.contains(record.target)),
    );
    if (relevant.length === 0) return;
    pending.push(...relevant);
    if (debounceMs === 0) {
      flush();
      return;
    }
    timer ??= setTimeout(flush, debounceMs);
  });

  observer.observe(options.root ?? document.body, {
    childList: true,
    subtree: true,
    attributes: options.attributes ?? false,
    characterData: options.characterData ?? false,
  });

  const disconnect = () => {
    observer.disconnect();
    if (timer !== null) clearTimeout(timer);
    pending = [];
  };
  ctx.onInvalidated(disconnect);
  return disconnect;
}
