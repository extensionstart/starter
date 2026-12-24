-- Who may use what, written out. A Supabase project created since May 2026
-- gives its API roles no access to a new table, and an older one gave them
-- all of it. After this file every project is the same: the server works on
-- every table, a client only reads, and row security decides which rows.

revoke all
  on public.customers, public.billing_events, public.credit_ledger, public.usage, public.broadcasts
  from anon, authenticated;

grant select on public.customers to authenticated;
grant select on public.broadcasts to anon, authenticated;

grant select, insert, update, delete
  on public.customers, public.billing_events, public.credit_ledger, public.usage, public.broadcasts
  to service_role;

grant execute
  on function public.apply_customer_txn, public.apply_webhook_event, public.increment_usage
  to service_role;
