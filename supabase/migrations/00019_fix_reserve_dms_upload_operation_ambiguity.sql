-- ============================================================================
-- 00019_fix_reserve_dms_upload_operation_ambiguity.sql
-- Fix "column reference \"operation_id\" is ambiguous" raised by
-- reserve_dms_upload_operation (introduced in 00017, same pattern in 00016):
-- the function declares RETURNS TABLE(operation_id, attempt_id, ...), so its
-- OUT parameters share names with dms_upload_operations columns. Unqualified
-- column references in the body (WHERE operation_id = ..., storage_path = ...)
-- are ambiguous between the OUT variable and the column and fail at runtime.
-- This migration recreates the function byte-identical except that every such
-- column reference is table-qualified. No behaviour change beyond the fix.
-- ============================================================================

drop function public.reserve_dms_upload_operation(uuid, uuid, uuid, text, text, text, uuid, jsonb);
create function public.reserve_dms_upload_operation(
  p_operation_id uuid,
  p_owner_id uuid,
  p_attempt_id uuid,
  p_operation_type text,
  p_bucket_id text,
  p_storage_path text,
  p_document_id uuid default null,
  p_metadata jsonb default '{}'::jsonb
)
returns table (
  operation_id uuid,
  attempt_id uuid,
  operation_type text,
  bucket_id text,
  storage_path text,
  document_id uuid,
  state text,
  can_upload boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.dms_upload_operations%rowtype;
begin
  if p_operation_id is null or p_owner_id is null or p_attempt_id is null
     or p_storage_path is null
     or p_operation_type not in (
       'document_version', 'document_attachment', 'document_template',
       'template_copy', 'signature_profile', 'signed_version'
     )
     or p_bucket_id not in ('documents', 'signatures')
     or not public.dms_upload_path_is_valid(
       p_owner_id, p_operation_id, p_attempt_id, p_operation_type,
       p_bucket_id, p_document_id, p_storage_path
     ) then
    raise exception 'Invalid Storage upload attempt.';
  end if;
  if (p_operation_type = 'signature_profile' and p_bucket_id <> 'signatures')
     or (p_operation_type <> 'signature_profile' and p_bucket_id <> 'documents') then
    raise exception 'The Storage bucket does not match the operation type.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text || ':' || p_operation_id::text, 0));
  select * into v_operation
    from public.dms_upload_operations
   where dms_upload_operations.operation_id = p_operation_id
   for update;

  if found then
    if v_operation.owner_id <> p_owner_id
       or v_operation.operation_type <> p_operation_type
       or v_operation.bucket_id <> p_bucket_id
       or v_operation.document_id is distinct from p_document_id
       or v_operation.metadata <> coalesce(p_metadata, '{}'::jsonb) then
      raise exception 'The Storage operation does not match the original request.';
    end if;
    if v_operation.state = 'uploading'
       and v_operation.upload_lease_until <= now() then
      update public.dms_upload_operations
         set state = 'upload_uncertain', updated_at = now()
       where dms_upload_operations.operation_id = p_operation_id
       returning * into v_operation;
    end if;
    return query select v_operation.operation_id, v_operation.attempt_id,
      v_operation.operation_type, v_operation.bucket_id, v_operation.storage_path,
      v_operation.document_id, v_operation.state,
      v_operation.state = 'uploading' and v_operation.upload_lease_until > now();
    return;
  end if;

  if exists (
    select 1 from storage.objects s
     where s.bucket_id = p_bucket_id and s.name = p_storage_path
  ) then
    raise exception 'The generated Storage path already exists; start a new upload attempt.';
  end if;

  insert into public.dms_upload_operations (
    operation_id, owner_id, attempt_id, operation_type, bucket_id, storage_path,
    document_id, state, metadata, upload_lease_until, path_version
  ) values (
    p_operation_id, p_owner_id, p_attempt_id, p_operation_type, p_bucket_id,
    p_storage_path, p_document_id, 'uploading', coalesce(p_metadata, '{}'::jsonb),
    now() + interval '15 minutes', 2
  )
  returning * into v_operation;

  return query select v_operation.operation_id, v_operation.attempt_id,
    v_operation.operation_type, v_operation.bucket_id, v_operation.storage_path,
    v_operation.document_id, v_operation.state, true;
end;
$$;

revoke all on function public.reserve_dms_upload_operation(uuid, uuid, uuid, text, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reserve_dms_upload_operation(uuid, uuid, uuid, text, text, text, uuid, jsonb) to service_role;
