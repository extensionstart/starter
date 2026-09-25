/**
 * An in-memory stand-in for the service-role client: the tables and RPCs
 * the function uses, with the migrations' semantics (a customers write is a
 * compare-and-swap on `rev`, and 0 inserts a row that must not exist yet;
 * apply_webhook_event commits its writes and its event marker together or
 * not at all). `beforeRpc` lets a test land a concurrent write between the
 * function's read and its write.
 */
import { hydrateDoc, type EntitlementDoc } from "../functions/api/core/types.ts";
import type { SupabaseClient } from "../functions/api/store.ts";

interface User {
  id: string;
  email: string;
  app_metadata: Record<string, unknown>;
}

type Args = Record<string, unknown>;

export class FakeSupabase {
  customers = new Map<string, { doc: EntitlementDoc; rev: number }>();
  ledger = new Map<string, Record<string, unknown>>();
  billingEvents = new Set<string>();
  usage: Args[] = [];
  signOuts: Array<[string, string]> = [];
  /** token → user */
  users = new Map<string, User>();
  beforeRpc: ((name: string) => void) | null = null;

  /** A signed-in user; returns the bearer header value. */
  signIn(user: Partial<User> & { id: string }): string {
    const token = `token-${user.id}`;
    this.users.set(token, { email: "", app_metadata: {}, ...user });
    return `Bearer ${token}`;
  }

  /** A customers row, as a webhook would have written it. */
  seed(uid: string, doc: Partial<EntitlementDoc>): void {
    this.customers.set(uid, { doc: hydrateDoc(doc), rev: 1 });
  }

  /** Overwrite a row outside the function (a concurrent webhook), moving its rev. */
  landConcurrentWrite(uid: string, change: (doc: EntitlementDoc) => EntitlementDoc): void {
    const row = this.customers.get(uid);
    if (row === undefined) throw new Error(`no row for ${uid}`);
    this.customers.set(uid, { doc: change(row.doc), rev: row.rev + 1 });
  }

  asClient(): SupabaseClient {
    return this as unknown as SupabaseClient;
  }

  from(table: string) {
    const filters: Record<string, unknown> = {};
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters[column] = value;
        return builder;
      },
      maybeSingle: () => Promise.resolve({ data: this.find(table, filters), error: null }),
    };
    return builder;
  }

  rpc(name: string, args: Args) {
    this.beforeRpc?.(name);
    switch (name) {
      case "apply_customer_txn": {
        const applied = this.write(args.p_uid as string, args.p_expected_rev as number, args.p_doc as EntitlementDoc);
        if (applied && args.p_ledger_id !== null) {
          this.ledger.set(`${args.p_uid}/${args.p_ledger_id}`, args.p_ledger as Record<string, unknown>);
        }
        return Promise.resolve({ data: applied, error: null });
      }
      case "apply_webhook_event": {
        const eventId = args.p_event_id as string;
        const writes = args.p_writes as Array<{ uid: string; expected_rev: number; doc: EntitlementDoc }>;
        if (this.billingEvents.has(eventId)) return Promise.resolve({ data: "duplicate", error: null });
        if (!writes.every((w) => this.revMatches(w.uid, w.expected_rev))) {
          return Promise.resolve({ data: "conflict", error: null });
        }
        this.billingEvents.add(eventId);
        for (const w of writes) this.write(w.uid, w.expected_rev, w.doc);
        return Promise.resolve({ data: "applied", error: null });
      }
      case "increment_usage":
        this.usage.push(args);
        return Promise.resolve({ data: null, error: null });
      default:
        return Promise.resolve({ data: null, error: { message: `unknown rpc ${name}` } });
    }
  }

  auth = {
    getUser: (token: string) => {
      const user = this.users.get(token);
      return Promise.resolve(
        user === undefined
          ? { data: { user: null }, error: { message: "invalid JWT" } }
          : { data: { user }, error: null },
      );
    },
    admin: {
      signOut: (token: string, scope: string) => {
        this.signOuts.push([token, scope]);
        return Promise.resolve({ error: null });
      },
      getUserById: (uid: string) => {
        const user = [...this.users.values()].find((u) => u.id === uid);
        return Promise.resolve({ data: { user }, error: user === undefined ? { message: "not found" } : null });
      },
      updateUserById: (uid: string, attributes: { app_metadata: Record<string, unknown> }) => {
        const user = [...this.users.values()].find((u) => u.id === uid);
        if (user !== undefined) user.app_metadata = attributes.app_metadata;
        return Promise.resolve({ error: null });
      },
    },
  };

  private find(table: string, filters: Record<string, unknown>) {
    if (table === "customers") {
      const row = this.customers.get(filters.uid as string);
      return row === undefined ? null : { doc: structuredClone(row.doc), rev: row.rev };
    }
    if (table === "credit_ledger") {
      const entry = this.ledger.get(`${filters.uid}/${filters.id}`);
      return entry === undefined ? null : { entry };
    }
    throw new Error(`unknown table ${table}`);
  }

  private revMatches(uid: string, expectedRev: number): boolean {
    const row = this.customers.get(uid);
    return expectedRev === 0 ? row === undefined : row?.rev === expectedRev;
  }

  private write(uid: string, expectedRev: number, doc: EntitlementDoc): boolean {
    if (!this.revMatches(uid, expectedRev)) return false;
    const rev = expectedRev === 0 ? 1 : expectedRev + 1;
    this.customers.set(uid, { doc: structuredClone(doc), rev });
    return true;
  }
}
