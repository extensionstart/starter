/**
 * MV3 service workers are killed and revived constantly; an event can
 * only revive the worker if its listener was registered *synchronously* during
 * the first evaluation of the script. Anything registered after the first task
 * (inside an awaited init, a .then, a setTimeout) silently misses the very
 * events that woke the worker.
 *
 * Every registration helper in this package calls `assertSyncRegistration` so
 * late registration is loudly flagged in service-worker contexts.
 */

let registrationWindowClosed = false;

// One macrotask after module evaluation the top-level window is over.
setTimeout(() => {
  registrationWindowClosed = true;
}, 0);

/** True in a worker-like context (service worker / no `window`). */
const isWorkerContext = typeof window === "undefined";

export function assertSyncRegistration(what: string): void {
  if (registrationWindowClosed && isWorkerContext) {
    console.warn(
      `[core-ext] ${what} was registered asynchronously. In an MV3 service worker, ` +
        `listeners must be registered at the top level of the script — events fired ` +
        `while the worker was asleep will otherwise be missed. Register at top level ` +
        `and await hydration *inside* the handler (e.g. a store's \`ready\`).`,
    );
  }
}
