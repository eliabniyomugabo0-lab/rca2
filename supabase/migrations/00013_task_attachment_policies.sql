-- ===========================================================================
-- 00013_task_attachment_policies.sql
-- Fix the task-attachments storage write policy from 00003: it required
-- BOTH can_edit_task(folder[1]) AND owner_id = folder[1], i.e. the first
-- path segment had to be simultaneously the task id and the uploader id —
-- impossible for client uploads (the app's task detail page never got a
-- working upload path). Object paths are `<task_id>/<uuid>-<filename>`;
-- writes now require task edit rights (can_edit_task) only, matching the
-- read policy. The application registers each uploaded object through a
-- server action that re-checks assignee/creator/manager rights.
-- Apply after 00012 (migrations are forward-only, in filename order).
-- ===========================================================================

drop policy if exists task_attachments_write on storage.objects;
create policy task_attachments_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'task-attachments'
    and public.can_edit_task(((storage.foldername(name))[1])::uuid)
  );
