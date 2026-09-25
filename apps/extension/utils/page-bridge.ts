/**
 * The sanctioned window.postMessage bridge for MAIN-world scripts.
 * postMessage is world-readable AND world-writable — every listener here
 * enforces the full checklist so features can't get it subtly wrong:
 * same-window source, same-origin, namespace marker, schema validation.
 *
 *   // isolated world
 *   const stop = listenToPage(ctx, "pageState", isPageState, (data) => { … });
 *   // MAIN world (injected via injectScript)
 *   postToPage("pageState", { url: location.href });
 *
 * Payloads from the page are UNTRUSTED even after validation — treat them
 * as data (render as text, never HTML; see the security invariants in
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

/** Send to the other world in THIS window/origin only. */
export function postToPage(type: string, data: unknown): void {
  window.postMessage({ [MARKER]: true, type, data } satisfies BridgeEnvelope, location.origin);
}

/**
 * Listen for bridge messages of one type. `validate` is required — a message
 * only reaches the handler when the payload passes it. Auto-removed on
 * context invalidation; also returns a manual stop.
 */
export function listenToPage<T>(
  ctx: ContentScriptContext,
  type: string,
  validate: (data: unknown) => data is T,
  handler: (data: T) => void,
): () => void {
  const listener = (event: MessageEvent) => {
    if (event.source !== window) return; // other frames/windows: out
    if (event.origin !== location.origin) return; // cross-origin: out
    if (!isEnvelope(event.data) || event.data.type !== type) return;
    if (!validate(event.data.data)) return; // schema mismatch: out
    handler(event.data.data);
  };
  window.addEventListener("message", listener);
  const stop = () => window.removeEventListener("message", listener);
  ctx.onInvalidated(stop);
  return stop;
}
