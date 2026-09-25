/**
 * ProtocolMap-typed message bus — a thin, in-house layer over
 * runtime messaging (vendored @webext-core pattern).
 *
 *   interface Protocol {
 *     signIn(data: void): SignInResult;
 *     getCount(data: { id: string }): number;
 *   }
 *   export const { sendMessage, onMessage } = defineMessaging<Protocol>();
 *
 * Handler errors reject the sender's promise with an Error carrying the
 * handler error's message and, when it has one, its string `code` (typed
 * errors like AuthError keep their code across the boundary).
 * Listeners must be registered at the top level of the service worker
 * (enforced with a dev warning — see registration.ts). Callback style on
 * the wire — it is the one API shape that behaves identically in Chrome
 * and Firefox.
 */
import { assertSyncRegistration } from "./registration";

/** Wire envelope; the marker keeps us from touching foreign messages. */
interface Envelope {
  __coreExt: true;
  type: string;
  data: unknown;
}

type Reply = { ok: true; res: unknown } | { ok: false; err: string; code?: string };

/** The string `code` of a thrown value, if it has one. */
function codeOf(err: unknown): string | undefined {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

function isEnvelope(message: unknown): message is Envelope {
  return typeof message === "object" && message !== null && (message as Record<string, unknown>).__coreExt === true;
}

type RawHandler = (data: unknown, sender: chrome.runtime.MessageSender) => unknown | Promise<unknown>;

const handlers = new Map<string, RawHandler>();
let rootListenerRegistered = false;

/** One root listener per context, registered synchronously on first use. */
function ensureRootListener(): void {
  if (rootListenerRegistered) return;
  rootListenerRegistered = true;
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isEnvelope(message)) return;
    const handler = handlers.get(message.type);
    // Not for this context — let the context that registered the type answer.
    if (!handler) return;
    Promise.resolve()
      .then(() => handler(message.data, sender))
      .then(
        (res) => sendResponse({ ok: true, res } satisfies Reply),
        (err: unknown) => {
          const code = codeOf(err);
          sendResponse({
            ok: false,
            err: err instanceof Error ? err.message : String(err),
            ...(code !== undefined ? { code } : {}),
          } satisfies Reply);
        },
      );
    return true; // async sendResponse
  });
}

function rawListen(type: string, handler: RawHandler): () => void {
  assertSyncRegistration(`message handler "${type}"`);
  if (handlers.has(type)) {
    throw new Error(`[core-ext] duplicate message handler for "${type}" in this context`);
  }
  handlers.set(type, handler);
  ensureRootListener();
  return () => {
    handlers.delete(type);
  };
}

function rawSend(type: string, data: unknown): Promise<unknown> {
  const envelope: Envelope = { __coreExt: true, type, data };
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(envelope, (reply: Reply | undefined) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message ?? "runtime.sendMessage failed"));
      } else if (reply == null) {
        reject(new Error(`[core-ext] no handler responded to "${type}"`));
      } else if (reply.ok) {
        resolve(reply.res);
      } else {
        reject(Object.assign(new Error(reply.err), reply.code !== undefined ? { code: reply.code } : {}));
      }
    });
  });
}

type DataOf<TFn> = TFn extends (data: infer D) => unknown ? D : never;
type ReturnOf<TFn> = TFn extends (data: never) => infer R ? Awaited<R> : never;

export interface Messaging<TProtocol> {
  sendMessage<K extends keyof TProtocol & string>(
    type: K,
    ...args: DataOf<TProtocol[K]> extends void ? [] : [data: DataOf<TProtocol[K]>]
  ): Promise<ReturnOf<TProtocol[K]>>;
  onMessage<K extends keyof TProtocol & string>(
    type: K,
    handler: (
      data: DataOf<TProtocol[K]>,
      sender: chrome.runtime.MessageSender,
    ) => ReturnOf<TProtocol[K]> | Promise<ReturnOf<TProtocol[K]>>,
  ): () => void;
}

export function defineMessaging<TProtocol>(): Messaging<TProtocol> {
  return {
    sendMessage(type, ...args) {
      return rawSend(type, args[0]) as Promise<ReturnOf<TProtocol[typeof type]>>;
    },
    onMessage(type, handler) {
      return rawListen(type, handler as RawHandler);
    },
  };
}
