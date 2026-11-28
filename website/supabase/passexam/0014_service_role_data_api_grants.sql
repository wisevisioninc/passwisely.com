-- Apply only to the independent PassExam project after the common migrations.
-- New Supabase projects require explicit table grants for the Data API.
begin;

grant select on public.profiles, public.credit_transactions, public.admin_settings to service_role;
grant select, insert on public.desktop_sessions, public.purchases to service_role;

grant insert on public.usage_events to service_role;
-- The usage recorder deduplicates with ON CONFLICT (reference) DO NOTHING.
grant select (reference) on public.usage_events to service_role;

commit;
