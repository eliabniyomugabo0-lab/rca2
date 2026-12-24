-- ============================================================================
-- Tier 1 preflight / verification queries (READ-ONLY)
-- Run in the SQL Editor or psql against STAGING first. Every statement below
-- is a SELECT — safe to run anywhere, including production, to establish
-- ground truth. Do not add writes to this file.
-- ============================================================================

-- A. Authoritative migration history (resolves the 00009 question):
select version, name
from supabase_migrations.schema_migrations
order by version;

-- B. Tier 1 object state (after 00014 these must show the hardened forms):
select policyname, cmd, qual
from pg_policies
where schemaname = 'storage' and tablename = 'objects'
  and policyname = 'documents_bucket_read';
-- Expect: qual contains can_read_document.

select policyname, cmd
from pg_policies
where schemaname = 'public' and tablename = 'document_signatures';
-- Expect after 00014: NO insert policy (select + revoke/update only).

select indexname, indexdef
from pg_indexes
where tablename = 'document_signatures'
  and indexname = 'document_signatures_step_unique';
-- Expect after 00014: one UNIQUE partial index on (step_id).

select tgname, tgenabled
from pg_trigger
where tgrelid = 'public.documents'::regclass
  and tgname = 'documents_guard_transition';
-- Expect after 00014: one row, tgenabled = 'O' (origin/enabled).

-- C. Duplicate-step preflight (must return 0 rows before 00014's index builds):
select step_id, count(*) as rows_per_step
from public.document_signatures
where step_id is not null
group by step_id
having count(*) > 1;

-- D. Pending-migration object presence (run before applying the stack):
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'stock_requests', 'stock_request_items', 'inventory_suppliers',
    'notification_preferences', 'notification_templates',
    'notification_deliveries', 'inventory_item_variants',
    'inventory_assets', 'inventory_purchase_requests',
    'inventory_stock_audits'
  )
order by table_name;
-- Expect before 00008/00010: only pre-existing tables listed; after: all.

select column_name
from information_schema.columns
where table_schema = 'public' and table_name = 'inventory_items'
  and column_name in ('image_path', 'item_type', 'supplier_id');
-- Expect after 00010+00012: item_type, supplier_id, image_path.

select code from public.permissions where module = 'notifications' order by code;
-- Expect after 00008: notifications.configure, notifications.monitor.

select id, name, public
from storage.buckets
where id in ('documents', 'signatures', 'inventory-images');
-- Expect: documents + signatures always; inventory-images after 00012.
