/**
 * The window.postMessage bridge to a MAIN-world script. Any script on the
 * page can read and send these messages, so every listener runs the full
 * checklist for you: same window, same origin, namespace marker, and your
 * schema check.
 *
 *   // isolated world
 *   const stop = listenToPage(ctx, "pageState", isPageState, (data) => { … });
 *   // MAIN world (injected via injectScript)
 *   postToPage("pageState", { url: location.href });
 *
 * A payload from the page is untrusted even after validation: treat it as
 * data and render it as text, never HTML (see the security invariants in
 * AGENTS.md).
 */
import type { ContentScriptContext } from "#imports";

const MARKER = "__extensionstart";

interface BridgeEnvelope {
  [MARKER]: true;
  type: string;
  data: unknown;
}

function isEnvelope(value: unknown): value is BridgeEnvelope {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>)[MARKER] === true &&
    typeof (value as Record<string, unknown>)["type"] === "string"
  );
}

/** Sends to the other world, in this window and origin only. */
export function postToPage(type: string, data: unknown): void {
  window.postMessage({ [MARKER]: true, type, data } satisfies BridgeEnvelope, location.origin);
}

/**
 * Listens for bridge messages of one type. A message reaches the handler only
 * when its payload passes `validate`. The listener is removed when the
 * extension context goes away; the returned function removes it sooner.
 */
export function listenToPage<T>(
  ctx: ContentScriptContext,
  type: string,
  validate: (data: unknown) => data is T,
  handler: (data: T) => void,
): () => void {
  const listener = (event: MessageEvent) => {
    if (event.source !== window) return; // another frame or window
    if (event.origin !== location.origin) return;
    if (!isEnvelope(event.data) || event.data.type !== type) return;
    if (!validate(event.data.data)) return;
    handler(event.data.data);
  };
  window.addEventListener("message", listener);
  const stop = () => window.removeEventListener("message", listener);
  ctx.onInvalidated(stop);
  return stop;
}
