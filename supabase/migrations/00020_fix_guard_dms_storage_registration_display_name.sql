-- ============================================================================
-- 00020_fix_guard_dms_storage_registration_display_name.sql
-- Fix 'record "new" has no field "display_name"' raised when registering
-- document attachments/versions/templates (00017 guard_dms_storage_registration).
-- Cause: the signature-profile metadata check was a single expression
--   tg_table_name = 'staff_signature_profiles'
--   AND NOT (v_operation.metadata @> jsonb_build_object('displayName', new.display_name, ...))
-- PostgreSQL does not guarantee short-circuit evaluation of AND, so
-- new.display_name is evaluated even for rows of tables that have no
-- display_name column. Fix: nest the check inside a proper IF block that
-- only executes for staff_signature_profiles. Function is otherwise
-- byte-identical to the 00017 version.
-- ============================================================================

create or replace function public.guard_dms_storage_registration()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_bucket text;
  v_path text;
  v_owner uuid;
  v_document_id uuid;
  v_operation public.dms_upload_operations%rowtype;
begin
  if tg_table_name = 'staff_signature_profiles' then
    if tg_op = 'UPDATE' then
      if row(new.profile_id, new.display_name, new.official_position, new.department_id,
             new.signature_path, new.mime_type, new.file_size_bytes, new.registered_at,
             new.created_at, new.id)
         is distinct from
         row(old.profile_id, old.display_name, old.official_position, old.department_id,
             old.signature_path, old.mime_type, old.file_size_bytes, old.registered_at,
             old.created_at, old.id) then
        raise exception 'Signature profile evidence is immutable; enroll a new profile version.';
      end if;
      return new;
    end if;
    v_bucket := 'signatures';
    v_path := new.signature_path;
    v_owner := new.profile_id;
  else
    v_bucket := 'documents';
    v_path := new.storage_path;
    if tg_table_name = 'document_templates' then
      v_owner := new.created_by;
      if tg_op = 'UPDATE' then
        if new.created_by is distinct from old.created_by then
          raise exception 'A template upload owner is immutable.';
        end if;
        if old.storage_path is not null and new.storage_path is distinct from old.storage_path then
          raise exception 'A registered template path is immutable.';
        end if;
        if new.storage_path is null or old.storage_path is not null then
          return new;
        end if;
      end if;
    else
      v_owner := new.uploaded_by;
      v_document_id := new.document_id;
      if tg_op = 'UPDATE' then
        if new.storage_path is distinct from old.storage_path
           or new.document_id is distinct from old.document_id
           or new.uploaded_by is distinct from old.uploaded_by then
          raise exception 'A registered document object reference is immutable.';
        end if;
        return new;
      end if;
    end if;
  end if;

  select * into v_operation
    from public.dms_upload_operations
   where bucket_id = v_bucket and storage_path = v_path
   for update;
  if not found or v_operation.state <> 'uploaded' then
    raise exception 'The Storage object does not have a completed upload claim.';
  end if;
  if v_operation.owner_id <> v_owner
     or v_operation.document_id is distinct from v_document_id
     or (v_operation.path_version = 2 and not public.dms_upload_path_is_valid(
       v_operation.owner_id, v_operation.operation_id, v_operation.attempt_id,
       v_operation.operation_type, v_operation.bucket_id, v_operation.document_id,
       v_operation.storage_path
     )) then
    raise exception 'The Storage operation does not match the registering record.';
  end if;
  if (tg_table_name = 'document_versions' and v_operation.operation_type not in ('document_version', 'template_copy', 'signed_version'))
     or (tg_table_name = 'document_attachments' and v_operation.operation_type <> 'document_attachment')
     or (tg_table_name = 'document_templates' and v_operation.operation_type <> 'document_template')
     or (tg_table_name = 'staff_signature_profiles' and v_operation.operation_type <> 'signature_profile') then
    raise exception 'The Storage operation type does not match the registering record.';
  end if;
  -- Signature-profile metadata check: kept in its own IF block so that
  -- new.display_name is never evaluated for document tables (see header).
  if tg_table_name = 'staff_signature_profiles' then
    if not (v_operation.metadata @> jsonb_build_object(
      'displayName', new.display_name,
      'officialPosition', new.official_position,
      'departmentId', new.department_id,
      'mimeType', new.mime_type,
      'fileSizeBytes', new.file_size_bytes
    )) then
      raise exception 'The signature profile does not match its upload operation.';
    end if;
  end if;

  if v_bucket = 'documents' and (
    exists (select 1 from public.document_versions where storage_path = v_path)
    or exists (select 1 from public.document_attachments where storage_path = v_path)
    or exists (select 1 from public.document_templates where storage_path = v_path)
  ) then
    raise exception 'The Storage object is already referenced by another DMS record.';
  elsif v_bucket = 'signatures'
    and exists (select 1 from public.staff_signature_profiles where signature_path = v_path) then
    raise exception 'The signature object is already registered.';
  end if;

  update public.dms_upload_operations
     set state = 'registered', updated_at = now()
   where operation_id = v_operation.operation_id;
  return new;
end;
$$;
