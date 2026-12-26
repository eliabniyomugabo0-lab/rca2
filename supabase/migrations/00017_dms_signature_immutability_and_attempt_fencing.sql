-- DMS signature immutability and upload-attempt fencing.
-- Review-only until applied to an isolated PostgreSQL/Supabase environment.

alter table public.dms_upload_operations
  add column attempt_id uuid not null default gen_random_uuid(),
  add column path_version integer not null default 1,
  add column cleanup_generation bigint not null default 0,
  add column cleanup_claim_token uuid,
  add column cleanup_lease_until timestamptz;

create unique index dms_upload_operations_attempt_unique
  on public.dms_upload_operations (attempt_id);

alter table public.dms_upload_operations
  drop constraint if exists dms_upload_operations_state_check;

alter table public.dms_upload_operations
  add constraint dms_upload_operations_state_check
  check (state in (
    'uploading',
    'upload_uncertain',
    'uploaded',
    'upload_failed',
    'registered',
    'deleting',
    'cleanup_failed',
    'deleted'
  ));

alter table public.dms_upload_operations
  alter column path_version set default 2;

create or replace function public.dms_upload_path_is_valid(
  p_owner_id uuid,
  p_operation_id uuid,
  p_attempt_id uuid,
  p_operation_type text,
  p_bucket_id text,
  p_document_id uuid,
  p_storage_path text
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_bucket_id = 'signatures' and p_operation_type = 'signature_profile' then
      p_storage_path = p_owner_id::text || '/' || p_operation_id::text || '/' || p_attempt_id::text || '.png'
    when p_bucket_id = 'documents' and p_operation_type = 'document_template' then
      split_part(p_storage_path, '/', 1) = 'templates'
      and split_part(p_storage_path, '/', 2) = p_owner_id::text
      and split_part(p_storage_path, '/', 3) = p_operation_id::text
      and split_part(p_storage_path, '/', 4) ~ ('^' || p_attempt_id::text || '-[A-Za-z0-9._-]{1,180}$')
      and array_length(string_to_array(p_storage_path, '/'), 1) = 4
    when p_bucket_id = 'documents'
      and p_operation_type in ('document_version', 'document_attachment', 'template_copy', 'signed_version')
      and p_document_id is not null then
      split_part(p_storage_path, '/', 1) = p_document_id::text
      and split_part(p_storage_path, '/', 2) = p_owner_id::text
      and split_part(p_storage_path, '/', 3) = p_operation_id::text
      and split_part(p_storage_path, '/', 4) ~ ('^' || p_attempt_id::text || '-[A-Za-z0-9._-]{1,180}$')
      and array_length(string_to_array(p_storage_path, '/'), 1) = 4
    else false
  end;
$$;

create or replace function public.can_upload_dms_object(
  p_bucket_id text,
  p_storage_path text
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.dms_upload_operations o
     where o.bucket_id = p_bucket_id
       and o.storage_path = p_storage_path
       and o.owner_id = auth.uid()
       and o.state = 'uploading'
       and o.upload_lease_until > now()
       and o.path_version = 2
       and public.dms_upload_path_is_valid(
         o.owner_id, o.operation_id, o.attempt_id, o.operation_type,
         o.bucket_id, o.document_id, o.storage_path
       )
       and not exists (
         select 1 from storage.objects s
          where s.bucket_id = p_bucket_id and s.name = p_storage_path
       )
  );
$$;

drop function public.get_dms_upload_operation(uuid, uuid);
create function public.get_dms_upload_operation(
  p_operation_id uuid,
  p_owner_id uuid
)
returns table (
  operation_id uuid,
  attempt_id uuid,
  operation_type text,
  bucket_id text,
  storage_path text,
  document_id uuid,
  state text,
  metadata jsonb
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select o.operation_id, o.attempt_id, o.operation_type, o.bucket_id,
         o.storage_path, o.document_id, o.state, o.metadata
    from public.dms_upload_operations o
   where o.operation_id = p_operation_id and o.owner_id = p_owner_id;
$$;

revoke all on function public.get_dms_upload_operation(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_dms_upload_operation(uuid, uuid) to service_role;

create or replace function public.dms_object_is_unregistered(
  p_bucket_id text,
  p_storage_path text
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select not exists (
    select 1
      from public.dms_upload_operations o
     where o.bucket_id = p_bucket_id and o.storage_path = p_storage_path
  )
  and case when p_bucket_id = 'documents' then
    not exists (select 1 from public.document_versions v where v.storage_path = p_storage_path)
    and not exists (select 1 from public.document_attachments a where a.storage_path = p_storage_path)
    and not exists (select 1 from public.document_templates t where t.storage_path = p_storage_path)
  when p_bucket_id = 'signatures' then
    not exists (select 1 from public.staff_signature_profiles s where s.signature_path = p_storage_path)
  else false end;
$$;

revoke all on function public.dms_upload_path_is_valid(uuid, uuid, uuid, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.can_upload_dms_object(text, text) from public, anon;
revoke all on function public.dms_object_is_unregistered(text, text) from public, anon;
grant execute on function public.can_upload_dms_object(text, text) to authenticated;
grant execute on function public.dms_object_is_unregistered(text, text) to authenticated;

drop function public.reserve_dms_upload_operation(uuid, uuid, text, text, text, uuid, jsonb);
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
   where operation_id = p_operation_id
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

drop function public.mark_dms_upload_operation(uuid, uuid, boolean, text);
create function public.mark_dms_upload_operation(
  p_operation_id uuid,
  p_owner_id uuid,
  p_outcome text,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.dms_upload_operations%rowtype;
  v_next_state text;
begin
  if p_outcome not in ('uploaded', 'uncertain') then
    raise exception 'Invalid upload outcome.';
  end if;

  select * into v_operation
    from public.dms_upload_operations
   where operation_id = p_operation_id and owner_id = p_owner_id
   for update;
  if not found then
    raise exception 'The Storage operation was not found.';
  end if;
  if p_outcome = 'uploaded' and v_operation.state in ('uploaded', 'registered') then
    return v_operation.state;
  end if;
  if p_outcome = 'uploaded' and v_operation.state = 'upload_uncertain' then
    v_next_state := 'uploaded';
  elsif v_operation.state = 'uploading' then
    v_next_state := case p_outcome
      when 'uploaded' then 'uploaded'
      else 'upload_uncertain'
    end;
  else
    raise exception 'The Storage operation cannot be updated from state %.', v_operation.state;
  end if;

  update public.dms_upload_operations
     set state = v_next_state,
         cleanup_error = case when p_error is null then null else left(p_error, 1000) end,
         updated_at = now()
   where operation_id = p_operation_id;
  return v_next_state;
end;
$$;

drop function public.claim_dms_upload_cleanup(uuid, uuid);
create function public.claim_dms_upload_cleanup(
  p_operation_id uuid,
  p_owner_id uuid
)
returns table (
  status text,
  bucket_id text,
  storage_path text,
  attempt_id uuid,
  claim_token uuid,
  claim_generation bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.dms_upload_operations%rowtype;
  v_referenced boolean := false;
  v_claim_token uuid;
  v_generation bigint;
begin
  select * into v_operation
    from public.dms_upload_operations
   where operation_id = p_operation_id and owner_id = p_owner_id
   for update;
  if not found then
    raise exception 'The Storage operation was not found.';
  end if;

  if v_operation.state = 'registered' then
    return query select 'referenced', v_operation.bucket_id, v_operation.storage_path,
      v_operation.attempt_id, null::uuid, v_operation.cleanup_generation;
    return;
  end if;
  if v_operation.state = 'deleted' then
    return query select 'removed', v_operation.bucket_id, v_operation.storage_path,
      v_operation.attempt_id, null::uuid, v_operation.cleanup_generation;
    return;
  end if;
  if v_operation.state = 'uploading' then
    if v_operation.upload_lease_until <= now() then
      update public.dms_upload_operations
         set state = 'upload_uncertain', updated_at = now()
       where operation_id = p_operation_id
       returning * into v_operation;
    end if;
    return query select 'in_progress', v_operation.bucket_id, v_operation.storage_path,
      v_operation.attempt_id, null::uuid, v_operation.cleanup_generation;
    return;
  end if;
  if v_operation.state = 'upload_uncertain' then
    return query select 'uncertain', v_operation.bucket_id, v_operation.storage_path,
      v_operation.attempt_id, null::uuid, v_operation.cleanup_generation;
    return;
  end if;

  if v_operation.bucket_id = 'documents' then
    v_referenced :=
      exists (select 1 from public.document_versions where storage_path = v_operation.storage_path)
      or exists (select 1 from public.document_attachments where storage_path = v_operation.storage_path)
      or exists (select 1 from public.document_templates where storage_path = v_operation.storage_path);
  else
    v_referenced :=
      exists (select 1 from public.staff_signature_profiles where signature_path = v_operation.storage_path);
  end if;
  if v_referenced then
    update public.dms_upload_operations
       set state = 'registered', updated_at = now()
     where operation_id = p_operation_id
     returning * into v_operation;
    return query select 'referenced', v_operation.bucket_id, v_operation.storage_path,
      v_operation.attempt_id, null::uuid, v_operation.cleanup_generation;
    return;
  end if;

  if v_operation.state = 'deleting'
     and v_operation.cleanup_lease_until > now() then
    return query select 'in_progress', v_operation.bucket_id, v_operation.storage_path,
      v_operation.attempt_id, null::uuid, v_operation.cleanup_generation;
    return;
  end if;
  if v_operation.state not in ('uploaded', 'upload_failed', 'cleanup_failed', 'deleting') then
    raise exception 'The Storage operation cannot be cleaned from state %.', v_operation.state;
  end if;

  v_claim_token := gen_random_uuid();
  v_generation := v_operation.cleanup_generation + 1;
  update public.dms_upload_operations
     set state = 'deleting',
         cleanup_generation = v_generation,
         cleanup_claim_token = v_claim_token,
         cleanup_lease_until = now() + interval '5 minutes',
         cleanup_error = null,
         updated_at = now()
   where operation_id = p_operation_id
   returning * into v_operation;
  return query select 'delete', v_operation.bucket_id, v_operation.storage_path,
    v_operation.attempt_id, v_claim_token, v_generation;
end;
$$;

drop function public.finish_dms_upload_cleanup(uuid, uuid, text);
create function public.finish_dms_upload_cleanup(
  p_operation_id uuid,
  p_owner_id uuid,
  p_claim_token uuid,
  p_claim_generation bigint,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.dms_upload_operations%rowtype;
  v_next_state text;
begin
  select * into v_operation
    from public.dms_upload_operations
   where operation_id = p_operation_id and owner_id = p_owner_id
   for update;
  if not found
     or v_operation.state <> 'deleting'
     or v_operation.cleanup_claim_token is distinct from p_claim_token
     or v_operation.cleanup_generation <> p_claim_generation
     or v_operation.cleanup_lease_until <= now() then
    raise exception 'The cleanup claim is expired or superseded.';
  end if;

  v_next_state := case when p_error is null then 'deleted' else 'cleanup_failed' end;
  update public.dms_upload_operations
     set state = v_next_state,
         cleanup_error = left(p_error, 1000),
         cleanup_claim_token = null,
         cleanup_lease_until = null,
         updated_at = now()
   where operation_id = p_operation_id;
  return v_next_state;
end;
$$;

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
  if tg_table_name = 'staff_signature_profiles'
     and not (v_operation.metadata @> jsonb_build_object(
       'displayName', new.display_name,
       'officialPosition', new.official_position,
       'departmentId', new.department_id,
       'mimeType', new.mime_type,
       'fileSizeBytes', new.file_size_bytes
     )) then
    raise exception 'The signature profile does not match its upload operation.';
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

drop trigger if exists document_versions_guard_storage_update on public.document_versions;
create trigger document_versions_guard_storage_update
  before update on public.document_versions
  for each row execute function public.guard_dms_storage_registration();

drop trigger if exists document_attachments_guard_storage_update on public.document_attachments;
create trigger document_attachments_guard_storage_update
  before update on public.document_attachments
  for each row execute function public.guard_dms_storage_registration();

drop trigger if exists document_templates_guard_storage_update on public.document_templates;
create trigger document_templates_guard_storage_update
  before update on public.document_templates
  for each row when (new.storage_path is distinct from old.storage_path)
  execute function public.guard_dms_storage_registration();

drop trigger if exists staff_signature_profiles_guard_storage_update on public.staff_signature_profiles;
create trigger staff_signature_profiles_guard_storage_update
  before update on public.staff_signature_profiles
  for each row execute function public.guard_dms_storage_registration();

create or replace function public.prevent_signature_profile_evidence_deletion()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.verification_status = 'verified'
     or exists (
       select 1
         from public.document_signatures s
        where s.signature_profile_id = old.id
     ) then
    raise exception 'Verified or historically used signature profiles cannot be deleted.';
  end if;
  return old;
end;
$$;

drop trigger if exists staff_signature_profiles_prevent_evidence_delete
  on public.staff_signature_profiles;
create trigger staff_signature_profiles_prevent_evidence_delete
  before delete on public.staff_signature_profiles
  for each row execute function public.prevent_signature_profile_evidence_deletion();

drop policy if exists signature_profiles_update on public.staff_signature_profiles;
create or replace function public.protect_signature_verification()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.verification_status is distinct from old.verification_status
     or new.verified_by is distinct from old.verified_by
     or new.verified_at is distinct from old.verified_at
     or new.is_active is distinct from old.is_active
     or new.revoked_at is distinct from old.revoked_at
     or new.revoked_by is distinct from old.revoked_by
     or new.revocation_reason is distinct from old.revocation_reason then
    if auth.role() <> 'service_role'
       and coalesce(public.has_permission('documents.verify'), false) = false
       and coalesce(public.has_permission('documents.configure'), false) = false then
      raise exception 'Only authorised verifiers may change signature verification state';
    end if;
  end if;
  return new;
end;
$$;

drop policy if exists signatures_update on storage.objects;
drop policy if exists signatures_delete on storage.objects;

drop policy if exists signatures_write on storage.objects;
create policy signatures_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'signatures'
    and (storage.foldername(name))[1] = auth.uid()::text
    and public.can_upload_dms_object('signatures', name)
  );

drop policy if exists documents_bucket_write on storage.objects;
create policy documents_bucket_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documents'
    and public.can_upload_dms_object('documents', name)
    and (
      (
        (storage.foldername(name))[1] = 'templates'
        and coalesce(public.has_permission('documents.configure'), false)
      )
      or exists (
        select 1 from public.documents d
         where d.id::text = (storage.foldername(name))[1]
           and (
             d.author_id = auth.uid()
             or coalesce(public.has_permission('documents.configure'), false)
           )
      )
    )
  );

drop policy if exists documents_bucket_update on storage.objects;
create policy documents_bucket_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'documents'
    and coalesce(public.has_permission('documents.configure'), false)
    and public.dms_object_is_unregistered('documents', name)
  )
  with check (
    bucket_id = 'documents'
    and coalesce(public.has_permission('documents.configure'), false)
    and public.dms_object_is_unregistered('documents', name)
  );

drop policy if exists documents_bucket_delete on storage.objects;
create policy documents_bucket_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'documents'
    and coalesce(public.has_permission('documents.configure'), false)
    and public.dms_object_is_unregistered('documents', name)
  );

create or replace function public.verify_signature_profile_version(
  p_profile_id uuid,
  p_status text,
  p_notes text,
  p_verifier_id uuid
)
returns table (id uuid, profile_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid;
  v_status text;
begin
  if auth.uid() is distinct from p_verifier_id
     or not (
       coalesce(public.has_permission('documents.verify'), false)
       or coalesce(public.has_permission('documents.configure'), false)
     ) then
    raise exception 'Signature verification permission is required.';
  end if;
  if p_status not in ('verified', 'rejected') then
    raise exception 'Invalid signature verification status.';
  end if;

  select s.profile_id, s.verification_status
    into v_owner_id, v_status
    from public.staff_signature_profiles s
   where s.id = p_profile_id
   for update;
  if not found then
    raise exception 'The signature profile no longer exists.';
  end if;
  if v_status <> 'pending' then
    raise exception 'Only a pending signature profile can be verified or rejected.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_owner_id::text, 0));

  if p_status = 'verified' then
    update public.staff_signature_profiles
       set is_active = false
     where staff_signature_profiles.profile_id = v_owner_id
       and staff_signature_profiles.is_active
       and staff_signature_profiles.id <> p_profile_id;
  end if;

  return query
  update public.staff_signature_profiles s
     set verification_status = p_status,
         verification_notes = nullif(p_notes, ''),
         verified_by = p_verifier_id,
         verified_at = now(),
         is_active = (p_status = 'verified'),
         revoked_at = null,
         revoked_by = null,
         revocation_reason = null
   where s.id = p_profile_id
  returning s.id, s.profile_id;
end;
$$;

revoke all on function public.reserve_dms_upload_operation(uuid, uuid, uuid, text, text, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mark_dms_upload_operation(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.claim_dms_upload_cleanup(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_dms_upload_cleanup(uuid, uuid, uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.guard_dms_storage_registration() from public, anon, authenticated;
revoke all on function public.prevent_signature_profile_evidence_deletion() from public, anon, authenticated;
revoke all on function public.protect_signature_verification() from public, anon, authenticated;
revoke update on public.staff_signature_profiles from public, anon, authenticated;
grant execute on function public.reserve_dms_upload_operation(uuid, uuid, uuid, text, text, text, uuid, jsonb) to service_role;
grant execute on function public.mark_dms_upload_operation(uuid, uuid, text, text) to service_role;
grant execute on function public.claim_dms_upload_cleanup(uuid, uuid) to service_role;
grant execute on function public.finish_dms_upload_cleanup(uuid, uuid, uuid, bigint, text) to service_role;
