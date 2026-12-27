-- ============================================================================
-- 00022_widen_dms_mime_type_checks.sql
-- Companion to 00021 (bucket) and the app-side dmsMimeEnum widening: the
-- inline CHECK constraints from 00006 still restrict mime_type to
-- PDF/JPG/PNG, so registering a Word/Excel/PowerPoint version or attachment
-- fails with: new row for relation "document_attachments" violates check
-- constraint "document_attachments_mime_type_check".
-- Drops and recreates the three DMS mime CHECKs with the widened list.
-- Existing rows are unaffected (the new lists are strict supersets).
-- staff_documents (00004) is deliberately left unchanged.
-- ============================================================================

alter table public.document_versions
  drop constraint if exists document_versions_mime_type_check;
alter table public.document_versions
  add constraint document_versions_mime_type_check
  check (mime_type in (
    'application/pdf',
    'image/jpeg',
    'image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ));

alter table public.document_templates
  drop constraint if exists document_templates_mime_type_check;
alter table public.document_templates
  add constraint document_templates_mime_type_check
  check (mime_type is null or mime_type in (
    'application/pdf',
    'image/jpeg',
    'image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ));

alter table public.document_attachments
  drop constraint if exists document_attachments_mime_type_check;
alter table public.document_attachments
  add constraint document_attachments_mime_type_check
  check (mime_type in (
    'application/pdf',
    'image/jpeg',
    'image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ));
