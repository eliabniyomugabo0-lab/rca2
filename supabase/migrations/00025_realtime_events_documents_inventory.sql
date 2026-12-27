-- ============================================================================
-- 00025_realtime_events_documents_inventory.sql
-- Publish the remaining live-feature tables on supabase_realtime so the app
-- shell's global listener can refresh Events & Calendar, Documents,
-- Approvals, and Inventory pages in real time (RLS still applies to
-- subscribers). Already published in earlier migrations: notifications,
-- tasks, announcements (00001); audit_logs, notification_deliveries (00024).
-- Idempotent: each table added in its own DO block.
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.events;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.documents;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.document_steps;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.inventory_transactions;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.inventory_items;
  end if;
exception
  when duplicate_object then null;
  when undefined_object then null;
end;
$$;
