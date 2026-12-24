-- ============================================================================
-- RCA Management System — Tier 1 security hardening (Documents & Signatures)
-- Migration: 00014_tier1_security_hardening.sql
--
-- From the DMS security audit. Three fixes, forward-only, additive guardrails
-- (no tables/columns dropped, no data rewritten):
--
--  1. documents_bucket_read: the document_versions branch never called
--     can_read_document(), so any authenticated user who knew a version's
--     storage path could read confidential-category files through the
--     Storage API despite table RLS. Every branch now requires
--     can_read_document(document_id, auth.uid()); non-confidential access
--     for authorised viewers is unchanged (can_read_document already
--     returns true for non-confidential categories).
--
--  2. document_signatures: drop the authenticated INSERT policy. Signature
--     evidence may only be created by the trusted server-side signing
--     operation (service-role server action, which re-validates caller,
--     step assignment, category authority, verified active profile and the
--     exact version hash). A partial unique index on step_id additionally
--     prevents duplicate/concurrent signature events for the same step;
--     the loser fails on the constraint instead of double-signing.
--     Preflight before applying: the hosted project currently has zero
--     document_signatures rows, but if duplicates ever existed this index
--     creation would fail — check first:
--       select step_id, count(*) from public.document_signatures
--        where step_id is not null group by 1 having count(*) > 1;
--
--  3. Document lifecycle guard trigger: documents.status may only move
--     along the allowed transition graph (mirrors DOCUMENT_TRANSITIONS in
--     @rca/shared, plus the submit shortcut draft/changes_requested/
--     rejected -> under_review used by submitDocumentAction), and only
--     when workflow prerequisites hold (no pending required steps for
--     fully_signed/issued; non-sign required steps complete for
--     awaiting_signature; at least one signed step for partially_signed;
--     snapshotted steps exist when entering under_review from a
--     pre-submission state). Authorship and category changes are
--     restricted to documents.configure holders. Metadata edits that do
--     not change status/author/category are unaffected, and all existing
--     application actions remain compatible (they only perform legal
--     transitions; service-role writes are also trigger-checked).
--
-- Depends on 00006 (can_read_document, documents_bucket_read) and 00007
-- (document_signatures_insert). Apply in filename order after 00013.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Fix 1: confidential document storage reads
-- ---------------------------------------------------------------------------

drop policy if exists documents_bucket_read on storage.objects;
create policy documents_bucket_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and (
      exists (
        select 1 from public.document_versions v
          join public.documents d on d.id = v.document_id
         where v.storage_path = storage.objects.name
           and public.can_read_document(v.document_id, auth.uid())
      )
      or exists (
        select 1 from public.document_attachments a
         where a.storage_path = storage.objects.name
           and public.can_read_document(a.document_id, auth.uid())
      )
      or (
        (storage.foldername(name))[1] = 'templates'
        and coalesce(public.has_permission('documents.view'), false)
      )
    )
  );

-- ---------------------------------------------------------------------------
-- Fix 2: signature evidence only via the trusted signing operation
-- ---------------------------------------------------------------------------

drop policy if exists document_signatures_insert on public.document_signatures;
-- Deliberately no replacement policy: INSERTs now succeed only for the
-- service-role server action (which re-validates caller/step/authority/
-- verified profile/version/hash). SELECT and revoke policies from 00007
-- remain unchanged.

create unique index if not exists document_signatures_step_unique
  on public.document_signatures (step_id)
  where step_id is not null;

-- ---------------------------------------------------------------------------
-- Fix 3: document lifecycle transition guard
-- ---------------------------------------------------------------------------

create or replace function public.guard_document_transition()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pending_required integer;
  v_pending_non_sign integer;
  v_signed_steps integer;
  v_total_steps integer;
begin
  -- Authorship/category are protected fields: only configurators may move a
  -- document to a different author or category (which could also change its
  -- confidentiality class). Applies to every writer, service role included.
  if new.author_id is distinct from old.author_id
     and not coalesce(public.has_permission('documents.configure'), false) then
    raise exception 'Only administrators may reassign document authorship';
  end if;
  if new.category_id is distinct from old.category_id
     and not coalesce(public.has_permission('documents.configure'), false) then
    raise exception 'Only administrators may change a document category';
  end if;

  if new.status is not distinct from old.status then
    return new;
  end if;

  -- Transition graph (mirrors DOCUMENT_TRANSITIONS in @rca/shared, plus the
  -- submit shortcut into under_review used by submitDocumentAction).
  if not (
    (old.status = 'draft'            and new.status in ('submitted', 'under_review', 'cancelled'))
    or (old.status = 'submitted'     and new.status in ('under_review', 'changes_requested', 'rejected', 'cancelled'))
    or (old.status = 'under_review'  and new.status in ('changes_requested', 'rejected', 'awaiting_signature', 'partially_signed', 'fully_signed', 'cancelled'))
    or (old.status = 'changes_requested' and new.status in ('submitted', 'under_review', 'cancelled'))
    or (old.status = 'rejected'      and new.status in ('submitted', 'under_review', 'cancelled'))
    or (old.status = 'awaiting_signature' and new.status in ('partially_signed', 'fully_signed', 'cancelled'))
    or (old.status = 'partially_signed'   and new.status in ('partially_signed', 'fully_signed', 'cancelled'))
    or (old.status = 'fully_signed'  and new.status in ('issued', 'cancelled'))
    or (old.status = 'issued'        and new.status in ('revoked', 'superseded'))
    or (old.status = 'revoked'       and new.status in ('superseded'))
  ) then
    raise exception 'Illegal document status transition: % -> %', old.status, new.status;
  end if;

  select
    count(*) filter (where s.required and s.status = 'pending'),
    count(*) filter (where s.required and s.kind <> 'sign' and s.status = 'pending'),
    count(*) filter (where s.kind = 'sign' and s.status = 'signed'),
    count(*)
    into v_pending_required, v_pending_non_sign, v_signed_steps, v_total_steps
  from public.document_steps s
  where s.document_id = old.id;

  -- Prerequisites: the status must reflect the workflow snapshot, not just
  -- the caller's word.
  if new.status in ('fully_signed', 'issued') and v_pending_required > 0 then
    raise exception 'Document cannot reach % while % required step(s) are still pending',
      new.status, v_pending_required;
  end if;
  if new.status = 'awaiting_signature' and v_pending_non_sign > 0 then
    raise exception 'Document cannot await signature while % required non-signing step(s) are pending',
      v_pending_non_sign;
  end if;
  if new.status = 'partially_signed' and v_signed_steps = 0 then
    raise exception 'Document cannot be partially signed before any signing step completes';
  end if;
  if new.status = 'under_review' and old.status in ('draft', 'changes_requested', 'rejected') and v_total_steps = 0 then
    raise exception 'Document steps must be snapshotted (submit the document) before review';
  end if;

  return new;
end;
$$;

drop trigger if exists documents_guard_transition on public.documents;
create trigger documents_guard_transition
  before update on public.documents
  for each row execute function public.guard_document_transition();
