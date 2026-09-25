/**
 * In-memory, callback-style `chrome` mock for unit tests —
 * covers the API subset the kit's primitives use: runtime messaging,
 * storage areas + onChanged, alarms.
 *
 *   import { installChromeMock } from "@extensionstart/core-ext/testing";
 *   const mock = installChromeMock();   // assigns globalThis.chrome
 *   mock.reset();                        // clears data, keeps listeners
 *   mock.fireAlarm("name");              // triggers onAlarm
 */

type Listener = (...args: never[]) => unknown;

class MockEvent<T extends Listener> {
  readonly listeners = new Set<T>();
  addListener = (listener: T) => {
    this.listeners.add(listener);
  };
  removeListener = (listener: T) => {
    this.listeners.delete(listener);
  };
  hasListener = (listener: T) => this.listeners.has(listener);
  emit(...args: Parameters<T>): unknown[] {
    return [...this.listeners].map((l) => (l as unknown as (...a: unknown[]) => unknown)(...args));
  }
}

type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

interface RuntimeMessageListener {
  (message: unknown, sender: unknown, sendResponse: (response?: unknown) => void): unknown;
}

class MockStorageArea {
  data: Record<string, unknown> = {};
  private failNext: string | null = null;

  constructor(
    private readonly areaName: string,
    private readonly mock: ChromeMock,
  ) {}

  /** Make the next set() fail with the given lastError message. */
  failNextWith(message: string): void {
    this.failNext = message;
  }

  get = (key: string | string[] | null, callback: (items: Record<string, unknown>) => void) => {
    const keys = key === null ? Object.keys(this.data) : Array.isArray(key) ? key : [key];
    const result: Record<string, unknown> = {};
    for (const k of keys) if (k in this.data) result[k] = this.data[k];
    queueMicrotask(() => callback(result));
  };

  set = (items: Record<string, unknown>, callback?: () => void) => {
    if (this.failNext) {
      const message = this.failNext;
      this.failNext = null;
      this.mock.withLastError({ message }, () => callback?.());
      return;
    }
    const changes: StorageChanges = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: this.data[k], newValue: v };
      this.data[k] = v;
    }
    queueMicrotask(() => {
      callback?.();
      this.mock.storageChanged.emit(changes as never, this.areaName as never);
    });
  };

  remove = (key: string | string[], callback?: () => void) => {
    const keys = Array.isArray(key) ? key : [key];
    const changes: StorageChanges = {};
    for (const k of keys) {
      if (k in this.data) {
        changes[k] = { oldValue: this.data[k] };
        delete this.data[k];
      }
    }
    queueMicrotask(() => {
      callback?.();
      if (Object.keys(changes).length) {
        this.mock.storageChanged.emit(changes as never, this.areaName as never);
      }
    });
  };
}

interface MockAlarm {
  name: string;
  scheduledTime: number;
  periodInMinutes?: number;
}

export class ChromeMock {
  lastError: { message: string } | undefined = undefined;

  readonly onMessage = new MockEvent<RuntimeMessageListener>();
  readonly storageChanged = new MockEvent<(changes: StorageChanges, areaName: string) => void>();
  readonly onAlarm = new MockEvent<(alarm: MockAlarm) => void>();

  readonly local = new MockStorageArea("local", this);
  readonly session = new MockStorageArea("session", this);
  readonly sync = new MockStorageArea("sync", this);

  readonly alarms = new Map<string, MockAlarm>();

  /** Run a callback with lastError set (mirrors Chrome's callback contract). */
  withLastError(error: { message: string }, callback: () => void): void {
    queueMicrotask(() => {
      this.lastError = error;
      try {
        callback();
      } finally {
        this.lastError = undefined;
      }
    });
  }

  sendMessage = (message: unknown, callback?: (response?: unknown) => void) => {
    queueMicrotask(() => {
      let responded = false;
      const respond = (response?: unknown) => {
        if (responded) return;
        responded = true;
        this.lastError = undefined;
        callback?.(response);
      };
      let willRespondAsync = false;
      for (const listener of this.onMessage.listeners) {
        const result = listener(message, { id: "mock-extension" }, respond);
        if (result === true) willRespondAsync = true;
      }
      if (!willRespondAsync && !responded) {
        this.withLastError({ message: "The message port closed before a response was received." }, () => {
          responded = true;
          callback?.(undefined);
        });
      }
    });
  };

  fireAlarm(name: string): void {
    const alarm = this.alarms.get(name);
    if (!alarm) throw new Error(`no alarm named "${name}"`);
    this.onAlarm.emit(alarm as never);
  }

  /** Clear all data (storage, alarms, lastError) but keep registered listeners. */
  reset(): void {
    this.local.data = {};
    this.session.data = {};
    this.sync.data = {};
    this.alarms.clear();
    this.lastError = undefined;
  }

  /** The `chrome`-shaped surface to assign to globalThis. */
  asChrome(): typeof chrome {
    const runtime = {
      sendMessage: this.sendMessage,
      onMessage: this.onMessage,
    };
    // Live view of lastError without aliasing `this`.
    Object.defineProperty(runtime, "lastError", { get: () => this.lastError });

    return {
      runtime,
      storage: {
        local: this.local,
        session: this.session,
        sync: this.sync,
        onChanged: this.storageChanged,
      },
      alarms: {
        create: (name: string, info: { periodInMinutes?: number; delayInMinutes?: number; when?: number }) => {
          this.alarms.set(name, {
            name,
            scheduledTime: info.when ?? Date.now() + (info.delayInMinutes ?? 0) * 60_000,
            ...(info.periodInMinutes !== undefined ? { periodInMinutes: info.periodInMinutes } : {}),
          });
        },
        get: (name: string, callback: (alarm?: MockAlarm) => void) => {
          queueMicrotask(() => callback(this.alarms.get(name)));
        },
        clear: (name: string, callback?: (cleared: boolean) => void) => {
          const existed = this.alarms.delete(name);
          queueMicrotask(() => callback?.(existed));
        },
        onAlarm: this.onAlarm,
      },
    } as unknown as typeof chrome;
  }
}

/** Create a ChromeMock and assign it to `globalThis.chrome`. */
export function installChromeMock(): ChromeMock {
  const mock = new ChromeMock();
  (globalThis as Record<string, unknown>).chrome = mock.asChrome();
  return mock;
}
