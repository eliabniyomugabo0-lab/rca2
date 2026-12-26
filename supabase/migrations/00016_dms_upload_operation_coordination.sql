-- DMS upload coordination and signature-profile history.
-- Review-only in this task: do not apply until reviewed and tested in isolation.

create table public.dms_document_creation_operations (
  operation_id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  request_fingerprint text not null,
  document_id uuid not null references public.documents (id) on delete cascade,
  template_id uuid references public.document_templates (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.dms_upload_operations (
  operation_id uuid primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  operation_type text not null check (operation_type in (
    'document_version',
    'document_attachment',
    'document_template',
    'template_copy',
    'signature_profile',
    'signed_version'
  )),
  bucket_id text not null check (bucket_id in ('documents', 'signatures')),
  storage_path text not null,
  document_id uuid references public.documents (id) on delete set null,
  state text not null default 'uploading' check (state in (
    'uploading',
    'uploaded',
    'upload_failed',
    'registered',
    'deleting',
    'cleanup_failed',
    'deleted'
  )),
  metadata jsonb not null default '{}'::jsonb,
  upload_lease_until timestamptz not null default (now() + interval '15 minutes'),
  cleanup_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bucket_id, storage_path)
);

create index dms_upload_operations_owner_state
  on public.dms_upload_operations (owner_id, state, updated_at desc);

alter table public.dms_document_creation_operations enable row level security;
alter table public.dms_upload_operations enable row level security;

revoke all on public.dms_document_creation_operations from public, anon, authenticated;
revoke all on public.dms_upload_operations from public, anon, authenticated;
grant all on public.dms_document_creation_operations to service_role;
grant all on public.dms_upload_operations to service_role;

create or replace function public.create_dms_document_request(
  p_operation_id uuid,
  p_owner_id uuid,
  p_request_fingerprint text,
  p_template_id uuid default null,
  p_title text default null,
  p_category_id uuid default null,
  p_source text default null,
  p_department_id uuid default null,
  p_profile_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing public.dms_document_creation_operations%rowtype;
  v_document_id uuid;
  v_category_id uuid;
  v_department_id uuid;
  v_title text;
  v_template public.document_templates%rowtype;
begin
  if p_operation_id is null or p_owner_id is null or p_request_fingerprint !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid document creation operation.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text || ':' || p_operation_id::text, 0));

  select * into v_existing
    from public.dms_document_creation_operations
   where operation_id = p_operation_id
   for update;
  if found then
    if v_existing.owner_id <> p_owner_id
       or v_existing.request_fingerprint <> p_request_fingerprint then
      raise exception 'The document creation operation does not match the original request.';
    end if;
    return v_existing.document_id;
  end if;

  if p_template_id is not null then
    select * into v_template
      from public.document_templates
     where id = p_template_id and is_active;
    if not found then
      raise exception 'The document template is unavailable.';
    end if;
    v_category_id := v_template.category_id;
    v_department_id := v_template.department_id;
    v_title := coalesce(nullif(trim(p_title), ''), v_template.title_template, v_template.name);
  else
    if p_category_id is null or p_title is null or p_source not in ('internal', 'external') then
      raise exception 'Invalid document creation details.';
    end if;
    v_category_id := p_category_id;
    v_department_id := p_department_id;
    v_title := p_title;
  end if;

  insert into public.documents (
    title, category_id, source, department_id, profile_id, author_id
  ) values (
    v_title, v_category_id, coalesce(p_source, 'internal'), v_department_id,
    case when p_template_id is null then p_profile_id else null end, p_owner_id
  )
  returning id into v_document_id;

  insert into public.dms_document_creation_operations (
    operation_id, owner_id, request_fingerprint, document_id, template_id
  ) values (
    p_operation_id, p_owner_id, p_request_fingerprint, v_document_id, p_template_id
  );

  return v_document_id;
end;
$$;

create or replace function public.get_dms_document_creation_operation(
  p_operation_id uuid,
  p_owner_id uuid
)
returns table (operation_id uuid, document_id uuid, template_id uuid, request_fingerprint text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select o.operation_id, o.document_id, o.template_id, o.request_fingerprint
    from public.dms_document_creation_operations o
   where o.operation_id = p_operation_id and o.owner_id = p_owner_id;
$$;

create or replace function public.reserve_dms_upload_operation(
  p_operation_id uuid,
  p_owner_id uuid,
  p_operation_type text,
  p_bucket_id text,
  p_storage_path text,
  p_document_id uuid default null,
  p_metadata jsonb default '{}'::jsonb
)
returns table (
  operation_id uuid,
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
  if p_operation_id is null or p_owner_id is null or p_storage_path is null
     or p_operation_type not in (
       'document_version', 'document_attachment', 'document_template',
       'template_copy', 'signature_profile', 'signed_version'
     )
     or p_bucket_id not in ('documents', 'signatures') then
    raise exception 'Invalid Storage operation.';
  end if;
  if (p_operation_type = 'signature_profile' and p_bucket_id <> 'signatures')
     or (p_operation_type <> 'signature_profile' and p_bucket_id <> 'documents') then
    raise exception 'The Storage bucket does not match the operation type.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_bucket_id || ':' || p_storage_path, 0));
  select * into v_operation
    from public.dms_upload_operations
   where operation_id = p_operation_id
   for update;

  if found then
    if v_operation.owner_id <> p_owner_id
       or v_operation.operation_type <> p_operation_type
       or v_operation.bucket_id <> p_bucket_id
       or v_operation.storage_path <> p_storage_path
       or v_operation.document_id is distinct from p_document_id
       or v_operation.metadata <> coalesce(p_metadata, '{}'::jsonb) then
      raise exception 'The Storage operation does not match the original request.';
    end if;
    if v_operation.state in ('deleted', 'upload_failed') then
      update public.dms_upload_operations
         set state = 'uploading',
             upload_lease_until = now() + interval '15 minutes',
             cleanup_error = null,
             updated_at = now()
       where dms_upload_operations.operation_id = p_operation_id
       returning * into v_operation;
      return query select v_operation.operation_id, v_operation.operation_type,
        v_operation.bucket_id, v_operation.storage_path, v_operation.document_id,
        v_operation.state, true;
      return;
    end if;
    if v_operation.state = 'uploading'
       and v_operation.upload_lease_until < now() then
      update public.dms_upload_operations
         set upload_lease_until = now() + interval '15 minutes', updated_at = now()
       where dms_upload_operations.operation_id = p_operation_id
       returning * into v_operation;
      return query select v_operation.operation_id, v_operation.operation_type,
        v_operation.bucket_id, v_operation.storage_path, v_operation.document_id,
        v_operation.state, true;
      return;
    end if;
    return query select v_operation.operation_id, v_operation.operation_type,
      v_operation.bucket_id, v_operation.storage_path, v_operation.document_id,
      v_operation.state, false;
    return;
  end if;

  if p_bucket_id = 'documents' and (
    exists (select 1 from public.document_versions where storage_path = p_storage_path)
    or exists (select 1 from public.document_attachments where storage_path = p_storage_path)
    or exists (select 1 from public.document_templates where storage_path = p_storage_path)
  ) then
    raise exception 'The Storage object is already registered.';
  elsif p_bucket_id = 'signatures'
    and exists (select 1 from public.staff_signature_profiles where signature_path = p_storage_path) then
    raise exception 'The signature object is already registered.';
  end if;

  insert into public.dms_upload_operations (
    operation_id, owner_id, operation_type, bucket_id, storage_path,
    document_id, metadata
  ) values (
    p_operation_id, p_owner_id, p_operation_type, p_bucket_id, p_storage_path,
    p_document_id, coalesce(p_metadata, '{}'::jsonb)
  )
  returning * into v_operation;

  return query select v_operation.operation_id, v_operation.operation_type,
    v_operation.bucket_id, v_operation.storage_path, v_operation.document_id,
    v_operation.state, true;
end;
$$;

create or replace function public.mark_dms_upload_operation(
  p_operation_id uuid,
  p_owner_id uuid,
  p_upload_succeeded boolean,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_state text;
begin
  select state into v_state
    from public.dms_upload_operations
   where operation_id = p_operation_id and owner_id = p_owner_id
   for update;
  if not found then
    raise exception 'The Storage operation was not found.';
  end if;
  if v_state in ('uploaded', 'registered') and p_upload_succeeded then
    return v_state;
  end if;
  if v_state <> 'uploading' then
    raise exception 'The Storage operation cannot be marked complete from state %.', v_state;
  end if;

  update public.dms_upload_operations
     set state = case when p_upload_succeeded then 'uploaded' else 'upload_failed' end,
         cleanup_error = case when p_upload_succeeded then null else left(p_error, 1000) end,
         updated_at = now()
   where operation_id = p_operation_id;
  return case when p_upload_succeeded then 'uploaded' else 'upload_failed' end;
end;
$$;

create or replace function public.claim_dms_upload_cleanup(
  p_operation_id uuid,
  p_owner_id uuid
)
returns table (status text, bucket_id text, storage_path text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_operation public.dms_upload_operations%rowtype;
  v_referenced boolean := false;
begin
  select * into v_operation
    from public.dms_upload_operations
   where operation_id = p_operation_id and owner_id = p_owner_id
   for update;
  if not found then
    raise exception 'The Storage operation was not found.';
  end if;

  if v_operation.state = 'registered' then
    return query select 'referenced', v_operation.bucket_id, v_operation.storage_path;
    return;
  end if;
  if v_operation.state = 'uploading' then
    return query select 'in_progress', v_operation.bucket_id, v_operation.storage_path;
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
     where operation_id = p_operation_id;
    return query select 'referenced', v_operation.bucket_id, v_operation.storage_path;
    return;
  end if;

  if v_operation.state not in ('uploaded', 'upload_failed', 'cleanup_failed', 'deleting', 'deleted') then
    raise exception 'The Storage operation cannot be cleaned from state %.', v_operation.state;
  end if;
  update public.dms_upload_operations
     set state = 'deleting', cleanup_error = null, updated_at = now()
   where operation_id = p_operation_id
   returning * into v_operation;
  return query select 'delete', v_operation.bucket_id, v_operation.storage_path;
end;
$$;

create or replace function public.finish_dms_upload_cleanup(
  p_operation_id uuid,
  p_owner_id uuid,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_state text;
begin
  select state into v_state
    from public.dms_upload_operations
   where operation_id = p_operation_id and owner_id = p_owner_id
   for update;
  if not found or v_state <> 'deleting' then
    raise exception 'The cleanup operation is not in a deletable state.';
  end if;

  update public.dms_upload_operations
     set state = case when p_error is null then 'deleted' else 'cleanup_failed' end,
         cleanup_error = left(p_error, 1000),
         updated_at = now()
   where operation_id = p_operation_id;
  return case when p_error is null then 'deleted' else 'cleanup_failed' end;
end;
$$;

create or replace function public.get_dms_upload_operation(
  p_operation_id uuid,
  p_owner_id uuid
)
returns table (
  operation_id uuid,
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
  select o.operation_id, o.operation_type, o.bucket_id, o.storage_path,
         o.document_id, o.state, o.metadata
    from public.dms_upload_operations o
   where o.operation_id = p_operation_id and o.owner_id = p_owner_id;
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
    v_bucket := 'signatures';
    v_path := new.signature_path;
    v_owner := new.profile_id;
  else
    v_bucket := 'documents';
    v_path := new.storage_path;
    if tg_table_name = 'document_templates' then
      v_owner := new.created_by;
    else
      v_owner := new.uploaded_by;
      v_document_id := new.document_id;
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
     or v_operation.document_id is distinct from v_document_id then
    raise exception 'The Storage operation does not match the registering record.';
  end if;
  if (tg_table_name = 'document_versions' and v_operation.operation_type not in ('document_version', 'template_copy', 'signed_version'))
     or (tg_table_name = 'document_attachments' and v_operation.operation_type <> 'document_attachment')
     or (tg_table_name = 'document_templates' and v_operation.operation_type <> 'document_template')
     or (tg_table_name = 'staff_signature_profiles' and v_operation.operation_type <> 'signature_profile') then
    raise exception 'The Storage operation type does not match the registering record.';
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

create trigger document_versions_guard_storage_registration
  before insert on public.document_versions
  for each row execute function public.guard_dms_storage_registration();

create trigger document_attachments_guard_storage_registration
  before insert on public.document_attachments
  for each row execute function public.guard_dms_storage_registration();

create trigger document_templates_guard_storage_registration
  before insert on public.document_templates
  for each row when (new.storage_path is not null)
  execute function public.guard_dms_storage_registration();

create trigger staff_signature_profiles_guard_storage_registration
  before insert on public.staff_signature_profiles
  for each row execute function public.guard_dms_storage_registration();

alter table public.staff_signature_profiles
  drop constraint if exists staff_signature_profiles_profile_id_key;

create unique index staff_signature_profiles_one_active_per_user
  on public.staff_signature_profiles (profile_id)
  where is_active;

create unique index staff_signature_profiles_one_pending_per_user
  on public.staff_signature_profiles (profile_id)
  where verification_status = 'pending';

create or replace function public.verify_signature_profile_version(
  p_profile_id uuid,
  p_status text,
  p_notes text,
  p_verifier_id uuid
)
returns table (id uuid, profile_id uuid)
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid;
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

  select s.profile_id into v_owner_id
    from public.staff_signature_profiles s
   where s.id = p_profile_id
   for update;
  if not found then
    raise exception 'The signature profile no longer exists.';
  end if;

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

revoke all on function public.create_dms_document_request(uuid, uuid, text, uuid, text, uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.get_dms_document_creation_operation(uuid, uuid) from public, anon, authenticated;
revoke all on function public.reserve_dms_upload_operation(uuid, uuid, text, text, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mark_dms_upload_operation(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.claim_dms_upload_cleanup(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_dms_upload_cleanup(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.get_dms_upload_operation(uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_dms_document_request(uuid, uuid, text, uuid, text, uuid, text, uuid, uuid) to service_role;
grant execute on function public.get_dms_document_creation_operation(uuid, uuid) to service_role;
grant execute on function public.reserve_dms_upload_operation(uuid, uuid, text, text, text, uuid, jsonb) to service_role;
grant execute on function public.mark_dms_upload_operation(uuid, uuid, boolean, text) to service_role;
grant execute on function public.claim_dms_upload_cleanup(uuid, uuid) to service_role;
grant execute on function public.finish_dms_upload_cleanup(uuid, uuid, text) to service_role;
grant execute on function public.get_dms_upload_operation(uuid, uuid) to service_role;

revoke all on function public.guard_dms_storage_registration() from public, anon, authenticated;
revoke all on function public.verify_signature_profile_version(uuid, text, text, uuid) from public, anon;
grant execute on function public.verify_signature_profile_version(uuid, text, text, uuid) to authenticated;
