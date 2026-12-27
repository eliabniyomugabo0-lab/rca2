-- ============================================================================
-- 00024_realtime_audit_and_deliveries.sql
-- Publish audit_logs and notification_deliveries on supabase_realtime so the
-- Audit Log and Delivery Monitor pages refresh live via postgres_changes
-- (RLS still applies to subscribers: audit.view / monitor / own-row policies).
-- notifications/tasks/announcements were published in 00001. Idempotent:
-- each table is added in its own DO block so a duplicate on one cannot skip
-- the other.
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.audit_logs;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notification_deliveries;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;
