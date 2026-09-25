/**
 * Scoped, debounced MutationObserver helper. Raw observers on
 * `document.body` with `subtree: true` fire constantly on busy pages —
 * every helper here exists to keep that cheap and leak-free:
 *
 * - debounce: bursts collapse into one trailing callback (default 250ms);
 * - self-mutation guard: pass your shadow hosts / injected nodes via
 *   `ignore` so your own DOM writes don't re-trigger you (infinite loops);
 * - disconnect discipline: returns a disconnect fn AND auto-disconnects on
 *   context invalidation (extension update/reload while the tab lives on).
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
