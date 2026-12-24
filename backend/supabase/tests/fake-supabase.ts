/**
 * The service-role client the function gets, on a real Postgres that runs in
 * memory (PGlite). The kit's migrations are applied as on a Supabase
 * project, and every read and RPC runs under the role Supabase gives that
 * key, so these tests cover the SQL, its row security and its grants.
 * Supabase Auth is the stand-in: a map of tokens to users. `beforeRpc` lets
 * a test land a concurrent write between the function's read and its write.
 */
import { PGlite } from "npm:@electric-sql/pglite@0.6.3";
import { hydrateDoc, type EntitlementDoc } from "../functions/api/core/types.ts";
import type { SupabaseClient } from "../functions/api/store.ts";

/**
 * What a new Supabase project has before the first migration: the API's
 * roles, with no access to the tables a migration adds, auth.uid(), and the
 * Realtime publication.
 */
const PLATFORM = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create publication supabase_realtime;
`;

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** One database for the whole run: starting one takes a second. */
const postgres = await PGlite.create();
await postgres.exec(PLATFORM);
for (const file of Array.from(Deno.readDirSync(MIGRATIONS), (entry) => entry.name).sort()) {
  await postgres.exec(await Deno.readTextFile(new URL(file, MIGRATIONS)));
}

type Role = "anon" | "authenticated" | "service_role";
type Row = Record<string, unknown>;

interface User {
  id: string;
  email: string;
  app_metadata: Record<string, unknown>;
}

export class FakeSupabase {
  signOuts: Array<[string, string]> = [];
  /** token → user */
  users = new Map<string, User>();
  beforeRpc: ((name: string) => Promise<void>) | null = null;

  /** A project with no customers yet. */
  static async start(): Promise<FakeSupabase> {
    await postgres.exec("truncate customers, billing_events, credit_ledger, usage");
    return new FakeSupabase();
  }

  /** One statement as an API role; `uid` is the signed-in user of a client's request. */
  as(role: Role, sql: string, params: unknown[] = [], uid = ""): Promise<Row[]> {
    return postgres.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
      await tx.exec(`set local role ${role}`);
      return (await tx.query<Row>(sql, params)).rows;
    });
  }

  /** A signed-in user; returns the bearer header value. */
  signIn(user: Partial<User> & { id: string }): string {
    const token = `token-${user.id}`;
    this.users.set(token, { email: "", app_metadata: {}, ...user });
    return `Bearer ${token}`;
  }

  /** A customers row, as a webhook would have written it. */
  async seed(uid: string, doc: Partial<EntitlementDoc>): Promise<void> {
    await postgres.query("insert into customers (uid, doc) values ($1, $2)", [uid, hydrateDoc(doc)]);
  }

  /** Change a row outside the function (a concurrent webhook), moving its rev. */
  async landConcurrentWrite(uid: string, change: Partial<EntitlementDoc>): Promise<void> {
    await postgres.query("update customers set doc = doc || $2::jsonb, rev = rev + 1 where uid = $1", [uid, change]);
  }

  async customer(uid: string): Promise<EntitlementDoc | undefined> {
    const { rows } = await postgres.query<{ doc: EntitlementDoc }>("select doc from customers where uid = $1", [uid]);
    return rows[0]?.doc;
  }

  async count(table: string): Promise<number> {
    const { rows } = await postgres.query<{ n: number }>(`select count(*)::int as n from ${table}`);
    return rows[0]?.n ?? 0;
  }

  /** The parts of supabase-js the function calls. */
  asClient(): SupabaseClient {
    const run = async (sql: string, params: unknown[]): Promise<{ data: Row | null; error: Error | null }> => {
      try {
        return { data: (await this.as("service_role", sql, params))[0] ?? null, error: null };
      } catch (error) {
        return { data: null, error: error as Error };
      }
    };
    const client = {
      from(table: string) {
        const filters: Array<[string, unknown]> = [];
        let columns = "*";
        const query = {
          select(list: string) {
            columns = list;
            return query;
          },
          eq(column: string, value: unknown) {
            filters.push([column, value]);
            return query;
          },
          maybeSingle: () =>
            run(
              `select ${columns} from ${table} where ${filters.map(([c], i) => `${c} = $${i + 1}`).join(" and ")}`,
              filters.map(([, value]) => value),
            ),
        };
        return query;
      },
      rpc: async (name: string, args: Row) => {
        await this.beforeRpc?.(name);
        const named = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);
        const { data, error } = await run(`select ${name}(${named.join(", ")}) as result`, Object.values(args));
        return { data: data?.result ?? null, error };
      },
      auth: {
        getUser: (token: string) => {
          const user = this.users.get(token) ?? null;
          return Promise.resolve({ data: { user }, error: user === null ? { message: "invalid JWT" } : null });
        },
        admin: {
          signOut: (token: string, scope: string) => {
            this.signOuts.push([token, scope]);
            return Promise.resolve({ error: null });
          },
          getUserById: (uid: string) => {
            const user = this.users.get(`token-${uid}`) ?? null;
            const error = user === null ? { message: "User not found", status: 404 } : null;
            return Promise.resolve({ data: { user }, error });
          },
          updateUserById: (uid: string, { app_metadata }: Pick<User, "app_metadata">) => {
            const user = this.users.get(`token-${uid}`);
            if (user !== undefined) user.app_metadata = app_metadata;
            return Promise.resolve({ error: null });
          },
        },
      },
    };
    return client as unknown as SupabaseClient;
  }
}
