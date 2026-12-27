-- ============================================================================
-- 00023_rbac_staff_document_view_and_can_read_gate.sql
-- RBAC audit follow-up for the DMS features (create/preview/approve/sign):
--
-- 1. Grant documents.view to the staff role. packages/shared ROLE_PERMISSIONS
--    has always listed it, but the seeds (00002/00006) never granted it, so
--    staff-role users cannot open Documents or preview anything. View-only:
--    no create/approve/sign/configure rights are added.
--
-- 2. Gate can_read_document() behind module access. Previously the function
--    returned true for any authenticated user on non-confidential categories
--    (author/subject/ACL/assignee branches), without requiring
--    documents.view. The documents table policy adds that check, but the
--    versions/steps/approvals/attachments/storage policies rely on
--    can_read_document alone — so e.g. an external_user who somehow knew a
--    version UUID could mint a signed preview URL for a non-confidential
--    document. Now callers must hold documents.view (or the confidential
--    permission). All existing callers pass auth.uid(), and service-role
--    access bypasses RLS regardless, so legitimate flows are unchanged for
--    every role that already holds documents.view.
-- ============================================================================

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
  from public.roles r
  join public.permissions p on p.code = 'documents.view'
 where r.name = 'staff'
on conflict do nothing;

create or replace function public.can_read_document(p_document_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (
      coalesce(public.has_permission('documents.view'), false)
      or coalesce(public.has_permission('documents.confidential'), false)
    )
    and (
      coalesce(public.has_permission('documents.confidential'), false)
      or exists (
        select 1
          from public.documents d
          join public.document_categories c on c.id = d.category_id
          join public.profiles p on p.id = p_user_id
         where d.id = p_document_id
           and (
             d.author_id = p_user_id
             or d.profile_id = p_user_id
             or not c.is_confidential
             or public.authority_granted(d.category_id, 'confidential_read', p_user_id)
             or exists (
               select 1 from public.document_access_permissions a
                where a.document_id = d.id
                  and a.access in ('read', 'write')
                  and (
                    (a.grantee_kind = 'user' and a.grantee_ref = p_user_id::text)
                    or (a.grantee_kind = 'role' and a.grantee_ref = p.role)
                    or (a.grantee_kind = 'department' and a.grantee_ref = p.department_id::text)
                  )
             )
             or exists (
               select 1 from public.document_steps s
                where s.document_id = d.id
                  and s.status = 'pending'
                  and (
                    (s.assignee_kind = 'user' and s.assignee_ref = p_user_id::text)
                    or (s.assignee_kind = 'role' and s.assignee_ref = p.role)
                    or (s.assignee_kind = 'department' and (
                          s.assignee_ref = p.department_id::text
                          or exists (select 1 from public.departments hd
                                     where hd.id::text = s.assignee_ref and hd.head_id = p_user_id)
                        ))
                  )
             )
           )
      )
    );
$$;
