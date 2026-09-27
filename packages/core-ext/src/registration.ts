/**
 * Chrome wakes a sleeping MV3 service worker only for events whose listeners
 * were registered synchronously during the script's first run. A listener
 * added later (after an await, in a .then or a setTimeout) misses the event
 * that woke the worker. Every helper in this package calls
 * `assertSyncRegistration`, so a late registration logs a warning.
 */

let registrationWindowClosed = false;

// The top-level window ends one macrotask after the module runs.
setTimeout(() => {
  registrationWindowClosed = true;
}, 0);

// No `window` means a service worker, the only context where this matters.
const isWorkerContext = typeof window === "undefined";

export function assertSyncRegistration(what: string): void {
  if (registrationWindowClosed && isWorkerContext) {
    console.warn(
      `[core-ext] ${what} was registered asynchronously. In an MV3 service worker, ` +
        `register listeners at the top level of the script, or events fired while the ` +
        `worker was asleep are missed. Await hydration inside the handler instead ` +
        `(for example, a store's \`ready\`).`,
    );
  }
}
