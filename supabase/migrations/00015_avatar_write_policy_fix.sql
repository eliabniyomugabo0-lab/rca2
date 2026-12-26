-- ============================================================================
-- 00015_avatar_write_policy_fix.sql
-- Fix the avatars storage write policies from 00003: they required the first
-- path segment to equal the uploader's uid, so an administrator (or HR staff
-- with staff.update) editing ANOTHER member's profile could never upload that
-- member's photo — every such upload failed with "new row violates
-- row-level security policy". The edit form now falls back to the uploader's
-- own folder, but the correct fix is policy-level: holders of staff.update
-- may write any member's avatar folder; everyone else stays owner-only.
-- Public readability (avatars_public_read) is unchanged.
-- ============================================================================

drop policy if exists avatars_owner_write on storage.objects;
create policy avatars_owner_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or coalesce(public.has_permission('staff.update'), false)
    )
  );

drop policy if exists avatars_owner_update on storage.objects;
create policy avatars_owner_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'avatars'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or coalesce(public.has_permission('staff.update'), false)
    )
  )
  with check (
    bucket_id = 'avatars'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or coalesce(public.has_permission('staff.update'), false)
    )
  );

drop policy if exists avatars_owner_delete on storage.objects;
create policy avatars_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or coalesce(public.has_permission('staff.update'), false)
    )
  );
