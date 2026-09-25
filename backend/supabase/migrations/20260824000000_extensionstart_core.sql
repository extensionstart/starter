-- ExtensionStart on Supabase: the schema, row security, and the RPCs.
--
-- Mirrors the Firestore layout and its rules contract 1:1:
--   customers/{uid}      → customers      (client: read own; writes server-only)
--   billing_events/{id}  → billing_events (server-only; webhook dedupe)
--   …/credit_ledger/{id} → credit_ledger  (server-only; consume idempotency)
--   usage/{uid}          → usage          (server-only; usage counters)
--   broadcasts/{id}      → broadcasts     (client: public read; writes server-only)
--
-- The entitlement doc stays one jsonb value (same shape as the Firestore
-- doc, hydrated over defaults by the reader), so the pure billing core in
-- functions/api/core is byte-identical across both backends. `rev` powers
-- the compare-and-swap in apply_webhook_event and apply_customer_txn: all
-- server writes go through them, so webhook credit grants can never race
-- /credits/consume.

create table public.customers (
  uid text primary key,
  doc jsonb not null,
  rev bigint not null default 1,
  updated_at timestamptz not null default now()
);

create table public.billing_events (
  event_id text primary key,
  processed_at timestamptz not null default now()
);

create table public.credit_ledger (
  uid text not null,
  id text not null,
  entry jsonb not null,
  created_at timestamptz not null default now(),
  primary key (uid, id)
);

create table public.usage (
  uid text primary key,
  counters jsonb not null default '{}'::jsonb,
  sessions bigint not null default 0,
  last_event_at bigint
);

create table public.broadcasts (
  id text primary key,
  message text not null,
  level text not null default 'info' check (level in ('info', 'warning', 'promo')),
  link text,
  active_from bigint,
  active_until bigint,
  min_version text,
  created_at timestamptz not null default now()
);

-- Row security: enabled everywhere; a table with no policy is invisible to
-- anon/authenticated (the service role bypasses RLS). This is the exact
-- Firestore rules contract: nothing purchasable is client-writable.
alter table public.customers enable row level security;
alter table public.billing_events enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.usage enable row level security;
alter table public.broadcasts enable row level security;

-- customers: a signed-in user reads their own entitlements (the extension's
-- storage mirror), never anyone else's, and never writes.
create policy "read own entitlements" on public.customers
  for select to authenticated
  using ((select auth.uid())::text = uid);

-- broadcasts: public announcements — readable signed-out too.
create policy "broadcasts are public" on public.broadcasts
  for select to anon, authenticated
  using (true);

-- Atomic compare-and-swap applier for the customers doc, optionally with a
-- credit-ledger entry in the same transaction. All entitlement computation
-- happens in TypeScript (core/entitlements.ts, core/credits.ts); this
-- function is a dumb conditional writer on purpose — one idiom, no SQL twin
-- of the billing logic.
--   p_expected_rev = 0 → insert-if-absent
--   returns true when the write applied; false = rev conflict (caller retries)
create or replace function public.apply_customer_txn(
  p_uid text,
  p_expected_rev bigint,
  p_doc jsonb,
  p_ledger_id text default null,
  p_ledger jsonb default null
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  applied boolean := false;
begin
  if p_expected_rev = 0 then
    insert into customers (uid, doc)
    values (p_uid, p_doc)
    on conflict (uid) do nothing;
    applied := found;
  else
    update customers
    set doc = p_doc, rev = rev + 1, updated_at = now()
    where uid = p_uid and rev = p_expected_rev;
    applied := found;
  end if;

  if applied and p_ledger_id is not null then
    insert into credit_ledger (uid, id, entry)
    values (p_uid, p_ledger_id, p_ledger);
  end if;

  return applied;
end;
$$;

-- A webhook event commits with its dedupe marker: the marker and every
-- customers row of one event in one transaction, or nothing. A crash
-- between separate writes would leave the event applied but unmarked, and
-- the provider's retry would apply it again: harmless for a status patch,
-- a second grant for a credit pack. An event with no writes is recorded
-- too, so its redelivery is a duplicate.
--
--   p_writes: [{ "uid": text, "expected_rev": bigint, "doc": jsonb }, …]
--             expected_rev 0 inserts a row that must not exist yet, like
--             apply_customer_txn.
--   returns   'applied'   the marker and every write committed
--             'duplicate' the event was already recorded; nothing written
--             'conflict'  a row's rev moved since the caller read it;
--                         nothing written, read again and retry
create or replace function public.apply_webhook_event(
  p_event_id text,
  p_writes jsonb
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  w jsonb;
begin
  -- The block is a savepoint: a conflict undoes the marker and every write
  -- made before it.
  begin
    insert into billing_events (event_id)
    values (p_event_id)
    on conflict (event_id) do nothing;
    if not found then
      return 'duplicate';
    end if;

    for w in select value from jsonb_array_elements(p_writes) loop
      if (w ->> 'expected_rev')::bigint = 0 then
        insert into customers (uid, doc)
        values (w ->> 'uid', w -> 'doc')
        on conflict (uid) do nothing;
      else
        update customers
        set doc = w -> 'doc', rev = rev + 1, updated_at = now()
        where uid = w ->> 'uid' and rev = (w ->> 'expected_rev')::bigint;
      end if;
      if not found then
        raise exception 'apply_webhook_event: rev conflict for %', w ->> 'uid';
      end if;
    end loop;
    return 'applied';
  exception
    when raise_exception then
      return 'conflict';
  end;
end;
$$;

-- Atomic usage increments for /gate/events. Each key in p_counts is a
-- group and an event name ("actions.export", "features.export.pdf"),
-- split at the FIRST dot only, the way the Firebase backend nests the same
-- key (usage-merge.ts): counters.features["export.pdf"].
create or replace function public.increment_usage(
  p_uid text,
  p_counts jsonb,
  p_sessions bigint,
  p_last_event_at bigint
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  k text;
  delta bigint;
  path text[];
  current jsonb;
begin
  insert into usage (uid) values (p_uid) on conflict (uid) do nothing;

  select counters into current from usage where uid = p_uid for update;

  for k, delta in select key, value::bigint from jsonb_each_text(p_counts) loop
    path := array[split_part(k, '.', 1), substr(k, length(split_part(k, '.', 1)) + 2)];
    if current -> path[1] is null then
      current := jsonb_set(current, path[1:1], '{}'::jsonb);
    end if;
    current := jsonb_set(
      current,
      path,
      to_jsonb(coalesce((current #>> path)::bigint, 0) + delta)
    );
  end loop;

  update usage
  set counters = current,
      sessions = sessions + p_sessions,
      last_event_at = greatest(coalesce(last_event_at, 0), p_last_event_at)
  where uid = p_uid;
end;
$$;

-- The RPCs are server-only: the Edge Function calls them with the service
-- role; clients get nothing.
revoke execute on function public.apply_customer_txn from public, anon, authenticated;
revoke execute on function public.apply_webhook_event from public, anon, authenticated;
revoke execute on function public.increment_usage from public, anon, authenticated;

-- Realtime: the extension's background watchers subscribe to these two
-- tables (postgres_changes honors the RLS policies above — a user only ever
-- streams their own customers row; broadcasts are public).
alter publication supabase_realtime add table public.customers, public.broadcasts;

-- The example broadcast, the same one the wizard writes to Firestore: the
-- popup shows it as a banner, so the pipeline is visibly working. Edit or
-- delete the row when you have seen it.
insert into public.broadcasts (id, message, level, link)
values (
  'welcome',
  'This banner is a broadcast from your Supabase table. Edit or delete it in the dashboard.',
  'info',
  'https://extensionstart.com/docs/guides/broadcasts/'
)
on conflict (id) do nothing;
