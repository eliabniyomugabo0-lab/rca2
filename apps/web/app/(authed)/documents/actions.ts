'use server';

/**
 * Document management actions: create/register/submit documents, act on
 * workflow steps (review/approve), sign with a verified personal signature
 * profile, issue/revoke, administrator configuration (categories,
 * workflows, authority grants, ACLs) and signature-profile enrolment.
 *
 * Contract (mirrors staff/actions.ts): authenticate → coarse permission
 * (`requirePermission`) → fine-grained category authority resolution →
 * Zod validation → writes (RLS user client for ordinary records; the
 * service-role admin client only where RLS deliberately denies direct
 * writes to everyone, e.g. step transitions and signature evidence) →
 * revalidate. Authority is resolved against `signing_authority_grants`
 * data — never hardcoded roles or names.
 */

import { createHash, randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { z } from 'zod';
import {
  canTransitionDocument,
  deriveDocumentStatus,
  isStepUnlocked,
} from '@rca/shared';
import {
  zodErrorDetails,
} from '@rca/validation';
import {
  authorityGrantSchema,
  documentAclSchema,
  documentAttachmentSchema,
  documentCategorySchema,
  documentCreateSchema,
  documentReviewSchema,
  documentTemplateSchema,
  documentVersionSchema,
  revokeSchema,
  signatureProfileSchema,
  verifyDocumentSchema,
  verifySignatureProfileSchema,
  workflowSchema,
} from '@rca/validation';
import { createAdminClient, hasServiceRoleKey } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { hasPermission, requirePermission, requireUser } from '@/lib/auth';
import {
  claimAndRunDmsStorageCleanup,
  confirmDmsStorageUpload,
  fingerprintRequest,
  getDmsStorageOperation,
  markDmsStorageOperation,
  reserveDmsStorageOperation,
} from '@/lib/dms-upload-operations';
import type { ActionResult } from '../staff/actions';
import type { SigningAction } from '@rca/types';

const fail = (message: string, details?: Record<string, string[]>): ActionResult => ({
  ok: false,
  error: { message, ...(details ? { details } : {}) },
});

const succeed = (id?: string): ActionResult => ({ ok: true, data: id ? { id } : {} });
const succeedWithWarning = (id: string, warning?: string): ActionResult => ({
  ok: true,
  data: { id, ...(warning ? { warning } : {}) },
});

function validate<T>(schema: z.ZodType<T>, input: unknown) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      result: fail('Please correct the highlighted fields.', zodErrorDetails(parsed.error)),
    };
  }
  return { ok: true as const, value: parsed.data };
}

function toFailure(error: unknown, fallback: string): ActionResult {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return fail(message);
  }
  return fail(fallback);
}

type Admin = ReturnType<typeof createAdminClient>;
type Caller = Awaited<ReturnType<typeof requireUser>>;

function isDocumentUploadPath(
  documentId: string,
  ownerId: string,
  operationId: string,
  attemptId: string,
  storagePath: string,
): boolean {
  const parts = storagePath.split('/');
  const fileName = parts[3];
  return (
    parts.length === 4 &&
    parts[0] === documentId &&
    parts[1] === ownerId &&
    parts[2] === operationId &&
    fileName !== undefined &&
    fileName.startsWith(`${attemptId}-`) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[A-Za-z0-9._-]{1,180}$/i.test(
      fileName,
    )
  );
}

function isSignatureUploadPath(
  userId: string,
  operationId: string,
  attemptId: string,
  storagePath: string,
): boolean {
  return storagePath === `${userId}/${operationId}/${attemptId}.png`;
}

function matchesOperationMetadata(
  metadata: Record<string, unknown> | undefined,
  expected: Record<string, unknown>,
): boolean {
  return Boolean(
    metadata &&
      Object.entries(expected).every(([key, value]) => metadata[key] === value),
  );
}

const storageOperationInputSchema = z.object({
  operationId: z.string().uuid(),
  operationType: z.enum([
    'document_version',
    'document_attachment',
    'document_template',
    'template_copy',
    'signature_profile',
    'signed_version',
  ]),
  bucket: z.enum(['documents', 'signatures']),
  documentId: z.string().uuid().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export async function beginDmsStorageUploadAction(input: unknown): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const parsed = storageOperationInputSchema.safeParse(input);
    if (!parsed.success) return fail('The upload operation details are invalid.');
    const v = parsed.data;

    if (v.operationType === 'signature_profile') {
      if (v.bucket !== 'signatures') {
        return fail('The signature image bucket is invalid.');
      }
      if (v.documentId) return fail('A signature operation cannot reference a document.');
    } else if (v.operationType === 'document_template') {
      await requirePermission('documents.configure');
      if (v.bucket !== 'documents' || v.documentId) {
        return fail('The template upload details are invalid.');
      }
    } else {
      if (v.bucket !== 'documents' || !v.documentId) {
        return fail('The uploaded file does not belong to this document.');
      }
      const supabase = await createClient();
      const { data: doc, error } = await supabase
        .from('documents')
        .select('author_id')
        .eq('id', v.documentId)
        .single();
      if (error || !doc) return fail('That document no longer exists or is not accessible.');
      if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
        return fail('Only the document author or an administrator can upload to this document.');
      }
    }

    const operation = await reserveDmsStorageOperation(createAdminClient(), {
      operationId: v.operationId,
      ownerId: caller.id,
      operationType: v.operationType,
      bucket: v.bucket,
      fileName: v.metadata.fileName,
      documentId: v.documentId ?? null,
      metadata: v.metadata,
    });
    return {
      ok: true,
      data: {
        operationId: operation.operation_id,
        attemptId: operation.attempt_id,
        storagePath: operation.storage_path,
        documentId: operation.document_id ?? undefined,
        state: operation.state,
        canUpload: operation.can_upload,
      },
    };
  } catch (error) {
    return toFailure(error, 'Could not reserve the upload operation.');
  }
}

export async function markDmsStorageUploadAction(
  operationId: string,
  outcome: 'uploaded' | 'uncertain',
  message?: string,
): Promise<ActionResult> {
  try {
    if (outcome !== 'uploaded' && outcome !== 'uncertain') {
      return fail('The Storage upload outcome is invalid.');
    }
    const caller = await requireUser();
    const state = await markDmsStorageOperation(
      createAdminClient(),
      operationId,
      caller.id,
      outcome,
      message,
    );
    return { ok: true, data: { operationId, state } };
  } catch (error) {
    return toFailure(error, 'Could not update the upload operation state.');
  }
}

export async function getDmsStorageUploadOperationAction(
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const operation = await getDmsStorageOperation(createAdminClient(), operationId, caller.id);
    if (!operation) return fail('The upload operation was not found.');
    return {
      ok: true,
      data: {
        operationId: operation.operation_id,
        storagePath: operation.storage_path,
        documentId: operation.document_id ?? undefined,
        state: operation.state,
      },
    };
  } catch (error) {
    return toFailure(error, 'Could not retrieve the upload operation.');
  }
}

/* ------------------------------------------------------------------ */
/* Authority resolution (category-scoped grants)                       */
/* ------------------------------------------------------------------ */

interface GrantRow {
  grantee_kind: string;
  grantee_ref: string;
}

async function loadGrants(admin: Admin, categoryId: string, action: SigningAction): Promise<GrantRow[]> {
  const { data } = await admin
    .from('signing_authority_grants')
    .select('grantee_kind, grantee_ref')
    .eq('category_id', categoryId)
    .eq('action', action);
  return (data ?? []) as GrantRow[];
}

async function headDepartmentIds(admin: Admin, userId: string): Promise<string[]> {
  const { data } = await admin.from('departments').select('id').eq('head_id', userId);
  return (data ?? []).map((d: { id: string }) => d.id);
}

function grantMatches(grants: GrantRow[], user: Caller, headedDeptIds: string[]): boolean {
  return grants.some((g) => {
    if (g.grantee_kind === 'user') return g.grantee_ref === user.id;
    if (g.grantee_kind === 'role') return g.grantee_ref === user.profile.role;
    if (g.grantee_kind === 'department') {
      return (
        g.grantee_ref === user.profile.department_id ||
        headedDeptIds.includes(g.grantee_ref)
      );
    }
    return false;
  });
}

/** Does any authority grant exist for this category+action (configured?). */
async function hasAnyGrant(admin: Admin, categoryId: string, action: SigningAction): Promise<boolean> {
  const grants = await loadGrants(admin, categoryId, action);
  return grants.length > 0;
}

async function userHasAuthority(
  admin: Admin,
  categoryId: string,
  action: SigningAction,
  user: Caller,
): Promise<boolean> {
  const grants = await loadGrants(admin, categoryId, action);
  if (grants.length === 0) return false;
  const headed = await headDepartmentIds(admin, user.id);
  return grantMatches(grants, user, headed);
}

/** Step assignee check (user / role / department incl. department heads). */
async function isStepAssignee(
  admin: Admin,
  step: { assignee_kind: string; assignee_ref: string },
  user: Caller,
): Promise<boolean> {
  if (step.assignee_kind === 'user') return step.assignee_ref === user.id;
  if (step.assignee_kind === 'role') return step.assignee_ref === user.profile.role;
  if (step.assignee_kind === 'department') {
    if (step.assignee_ref === user.profile.department_id) return true;
    const headed = await headDepartmentIds(admin, user.id);
    return headed.includes(step.assignee_ref);
  }
  return false;
}

async function resolveAssigneeUserIds(
  admin: Admin,
  step: { assignee_kind: string; assignee_ref: string },
): Promise<string[]> {
  if (step.assignee_kind === 'user') return [step.assignee_ref];
  if (step.assignee_kind === 'role') {
    const { data } = await admin
      .from('profiles')
      .select('id')
      .eq('role', step.assignee_ref)
      .eq('status', 'active')
      .limit(100);
    return (data ?? []).map((p: { id: string }) => p.id);
  }
  const { data: members } = await admin
    .from('profiles')
    .select('id')
    .eq('department_id', step.assignee_ref)
    .eq('status', 'active')
    .limit(200);
  const { data: heads } = await admin
    .from('departments')
    .select('head_id')
    .eq('id', step.assignee_ref);
  const ids = (members ?? []).map((p: { id: string }) => p.id);
  const headId = heads?.[0]?.head_id;
  if (headId && !ids.includes(headId)) ids.push(headId);
  return ids;
}

async function notifyUsers(admin: Admin, userIds: string[], title: string, body: string, link: string) {
  const unique = [...new Set(userIds)].filter(Boolean);
  if (unique.length === 0) return;
  try {
    await admin
      .from('notifications')
      .insert(unique.map((user_id) => ({ user_id, type: 'system', title, body, link })));
  } catch {
    // Best effort — notifications never block the workflow action.
  }
}

function sha256Hex(bytes: ArrayBuffer): string {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

/* ------------------------------------------------------------------ */
/* Create / register versions / submit                                 */
/* ------------------------------------------------------------------ */

export async function createDocumentAction(
  input: unknown,
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.create');
    const parsed = validate(documentCreateSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;
    if (!z.string().uuid().safeParse(operationId).success) {
      return fail('The document creation operation is invalid.');
    }

    // Direct insert under the caller's own session. RLS (documents_insert
    // policy) enforces the same category create-authority gate, and raw
    // Postgres errors are mapped to actionable messages instead of surfacing
    // "new row violates row-level security policy" to the user. Used when no
    // service-role key is configured, or when the idempotent RPC from
    // migration 00016 has not been applied to this database yet.
    const createViaUserSession = async (): Promise<ActionResult> => {
      const supabase = await createClient();
      const { data, error } = await supabase
        .from('documents')
        .insert({
          title: v.title,
          category_id: v.categoryId,
          source: v.source,
          department_id: v.departmentId || null,
          profile_id: v.profileId || null,
          author_id: caller.id,
        })
        .select('id')
        .single();
      if (error) {
        if (/row-level security|42501/.test(error.message)) {
          return fail(
            'You are not authorised to create documents in this category. Ask an administrator to grant create authority for this category.',
          );
        }
        return fail(error.message);
      }
      revalidatePath('/documents');
      return succeed(data.id);
    };

    if (!hasServiceRoleKey()) {
      return createViaUserSession();
    }

    const admin = createAdminClient();
    const configured = await hasAnyGrant(admin, v.categoryId, 'create');
    const allowed =
      hasPermission(caller.profile, 'documents.configure') ||
      (await userHasAuthority(admin, v.categoryId, 'create', caller)) ||
      !configured;
    if (!allowed) {
      return fail('You are not authorised to create documents in this category. Ask an administrator to grant create authority.');
    }

    const { data, error } = await admin.rpc('create_dms_document_request', {
      p_operation_id: operationId,
      p_owner_id: caller.id,
      p_request_fingerprint: fingerprintRequest({ kind: 'document', input: v }),
      p_template_id: null,
      p_title: v.title,
      p_category_id: v.categoryId,
      p_source: v.source,
      p_department_id: v.departmentId || null,
      p_profile_id: v.profileId || null,
    });
    if (error) {
      const code = (error as { code?: string }).code ?? '';
      if (code === '42501' || /row-level security/.test(error.message)) {
        return fail(
          'You are not authorised to create documents in this category. Ask an administrator to grant create authority for this category.',
        );
      }
      if (code === 'PGRST202' || /create_dms_document_request|schema cache/.test(error.message)) {
        // Migration 00016 not applied on this database yet — fall back to the
        // direct user-session insert (loses RPC idempotency, keeps RLS gate).
        return createViaUserSession();
      }
      return fail(error.message);
    }

    revalidatePath('/documents');
    return succeed(typeof data === 'string' ? data : undefined);
  } catch (error) {
    return toFailure(error, 'Could not create the document.');
  }
}

export async function registerDocumentVersionAction(
  documentId: string,
  input: unknown,
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const parsed = validate(documentVersionSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;
    if (!z.string().uuid().safeParse(operationId).success) {
      return fail('The upload operation is invalid.');
    }

    const supabase = await createClient();
    const { data: doc, error: docError } = await supabase
      .from('documents')
      .select('id, author_id, status, current_version_id')
      .eq('id', documentId)
      .single();
    if (docError) return fail('That document no longer exists or is not accessible.');
    if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
      return fail('Only the author or an administrator can add versions to this document.');
    }
    const admin = createAdminClient();
    let operation: Awaited<ReturnType<typeof getDmsStorageOperation>>;
    try {
      operation = await getDmsStorageOperation(admin, operationId, caller.id);
    } catch (e) {
      // TEMPORARY fallback until migration 00016 is applied: the coordination
      // RPC/table don't exist on this database yet. Synthesize the operation
      // from the validated request + path (attempt id is the filename prefix)
      // and let the checks below re-validate bucket/path/type/metadata.
      const msg = e instanceof Error ? e.message : '';
      if (!/get_dms_upload_operation|schema cache|PGRST202/.test(msg)) throw e;
      const attemptId = (v.storagePath.split('/')[3] ?? '').slice(0, 36);
      operation = {
        operation_id: operationId,
        attempt_id: attemptId,
        operation_type: 'document_version',
        bucket_id: 'documents',
        storage_path: v.storagePath,
        document_id: documentId,
        state: 'uploaded',
        metadata: {
          fileName: v.fileName,
          mimeType: v.mimeType,
          fileSizeBytes: v.fileSizeBytes,
        },
      };
    }
    if (
      !operation ||
      operation.bucket_id !== 'documents' ||
      operation.storage_path !== v.storagePath ||
      !isDocumentUploadPath(
        documentId,
        caller.id,
        operationId,
        operation.attempt_id,
        v.storagePath,
      ) ||
      operation.document_id !== documentId ||
      !['document_version', 'template_copy', 'signed_version'].includes(operation.operation_type) ||
      !matchesOperationMetadata(operation.metadata, {
        fileName: v.fileName,
        mimeType: v.mimeType,
        fileSizeBytes: v.fileSizeBytes,
      })
    ) {
      return fail('The upload operation does not match this document version.');
    }

    const { data: existingVersion, error: existingError } = await admin
      .from('document_versions')
      .select('id, document_id, sha256, file_name, mime_type, file_size_bytes')
      .eq('storage_path', v.storagePath)
      .maybeSingle();
    if (existingError) return fail(existingError.message);

    // Hash the exact stored bytes server-side (authoritative integrity).
    const { data: file, error: downloadError } = await admin.storage
      .from('documents')
      .download(v.storagePath);
    if (downloadError || !file) return fail('The uploaded file could not be read back from storage.');
    if (file.size !== v.fileSizeBytes) {
      return fail('The uploaded file size does not match the registered file details.');
    }
    const hash = sha256Hex(await file.arrayBuffer());

    let versionId: string;
    if (existingVersion) {
      if (
        existingVersion.document_id !== documentId ||
        existingVersion.file_name !== v.fileName ||
        existingVersion.mime_type !== v.mimeType ||
        existingVersion.file_size_bytes !== v.fileSizeBytes ||
        (existingVersion.sha256 && existingVersion.sha256 !== hash)
      ) {
        return fail('This storage object is already registered with different document details.');
      }
      versionId = existingVersion.id;
    } else {
      if (!['draft', 'changes_requested', 'rejected'].includes(doc.status)) {
        return fail('Versions can only be added while the document is a draft, changes-requested, or rejected.');
      }
      if (operation.state !== 'uploaded') {
        try {
          await confirmDmsStorageUpload(admin, operationId, caller.id);
        } catch (error) {
          return toFailure(error, 'The uploaded file could not be confirmed.');
        }
      }

      const { data: latest, error: latestError } = await admin
        .from('document_versions')
        .select('version')
        .eq('document_id', documentId)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestError) return fail(latestError.message);
      const nextVersion = ((latest?.version as number | undefined) ?? 0) + 1;

      const { data, error } = await supabase
        .from('document_versions')
        .insert({
          document_id: documentId,
          version: nextVersion,
          storage_path: v.storagePath,
          file_name: v.fileName,
          mime_type: v.mimeType,
          file_size_bytes: v.fileSizeBytes,
          sha256: hash,
          uploaded_by: caller.id,
        })
        .select('id')
        .single();
      if (error) {
        // A retried/concurrent request may already have inserted this exact
        // storage path. Reconcile it instead of creating another version.
        const { data: racedVersion, error: racedError } = await admin
          .from('document_versions')
          .select('id, document_id, sha256, file_name, mime_type, file_size_bytes')
          .eq('storage_path', v.storagePath)
          .maybeSingle();
        if (racedError) return fail(racedError.message);
        if (
          !racedVersion ||
          racedVersion.document_id !== documentId ||
          racedVersion.file_name !== v.fileName ||
          racedVersion.mime_type !== v.mimeType ||
          racedVersion.file_size_bytes !== v.fileSizeBytes ||
          (racedVersion.sha256 && racedVersion.sha256 !== hash)
        ) {
          return fail(error.message);
        }
        versionId = racedVersion.id;
      } else {
        versionId = data.id;
      }
    }

    if (doc.current_version_id !== versionId) {
      if (!['draft', 'changes_requested', 'rejected'].includes(doc.status)) {
        return fail('The version is registered, but the document has advanced; its current version was not changed.');
      }
      const { data: updated, error: updateError } = await supabase
        .from('documents')
        .update({ current_version_id: versionId })
        .eq('id', documentId)
        .in('status', ['draft', 'changes_requested', 'rejected'])
        .select('id')
        .maybeSingle();
      if (updateError) return fail(updateError.message);
      if (!updated) {
        const { data: latestDocument, error: latestDocumentError } = await supabase
          .from('documents')
          .select('current_version_id')
          .eq('id', documentId)
          .maybeSingle();
        if (latestDocumentError) return fail(latestDocumentError.message);
        if (latestDocument?.current_version_id !== versionId) {
          return fail('The version is registered, but the document advanced before it could become current.');
        }
      }
    }

    revalidatePath(`/documents/${documentId}`);
    return succeed(versionId);
  } catch (error) {
    return toFailure(error, 'Could not register the document version.');
  }
}

/**
 * Remove only a caller-owned upload that has not been registered or attached
 * to any DMS record. A referenced object is deliberately left untouched.
 */
export async function cleanupUnregisteredDocumentUploadAction(
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const admin = createAdminClient();
    const operation = await getDmsStorageOperation(admin, operationId, caller.id);
    if (!operation || operation.bucket_id !== 'documents') {
      return fail('The document upload operation was not found.');
    }
    if (
      operation.operation_type === 'document_template' &&
      operation.document_id === null
    ) {
      if (!hasPermission(caller.profile, 'documents.configure')) {
        return fail('Only an administrator can clean up a template upload.');
      }
    } else if (!operation.document_id) {
      return fail('The document upload operation is not bound to a document.');
    } else if (
      !isDocumentUploadPath(
        operation.document_id,
        caller.id,
        operation.operation_id,
        operation.attempt_id,
        operation.storage_path,
      )
    ) {
      return fail('The uploaded file path is invalid for this document.');
    } else {
      const { data: doc, error: docError } = await (await createClient())
        .from('documents')
        .select('author_id')
        .eq('id', operation.document_id)
        .maybeSingle();
      if (docError) return fail(docError.message);
      if (!doc) return fail('That document no longer exists.');
      if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
        return fail('Only the document author or an administrator can clean up this upload.');
      }
    }

    const cleanup = await claimAndRunDmsStorageCleanup(admin, operationId, caller.id);
    if (cleanup.state === 'referenced') {
      return { ok: true, data: { state: 'referenced' } };
    }
    if (cleanup.state === 'in_progress') {
      return {
        ok: false,
        data: { operationId, state: 'in_progress' },
        error: { message: cleanup.error ?? 'Cleanup is blocked until the upload or registration state is confirmed.' },
      };
    }
    return { ok: true, data: { state: 'removed' } };
  } catch (error) {
    return toFailure(error, 'Could not safely clean up the uploaded file.');
  }
}

export async function submitDocumentAction(id: string): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const supabase = await createClient();
    const { data: doc, error: docError } = await supabase
      .from('documents')
      .select('id, author_id, status, category_id, department_id, current_version_id')
      .eq('id', id)
      .single();
    if (docError) return fail('That document no longer exists or is not accessible.');
    if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
      return fail('Only the author or an administrator can submit this document.');
    }
    if (!['draft', 'changes_requested', 'rejected'].includes(doc.status)) {
      return fail('This document cannot be submitted in its current state.');
    }
    if (!doc.current_version_id) {
      return fail('Upload a file version before submitting.');
    }

    const admin = createAdminClient();

    // Resolve the applicable workflow: department-specific wins over global.
    const { data: workflows } = await admin
      .from('document_workflows')
      .select('id, department_id')
      .eq('category_id', doc.category_id)
      .eq('is_active', true);
    const workflow =
      (workflows ?? []).find((w) => w.department_id === doc.department_id) ??
      (workflows ?? []).find((w) => w.department_id === null) ??
      null;
    if (!workflow) {
      return fail(
        'No active workflow is configured for this category yet. Ask an administrator to configure one under Settings → Document workflows.',
      );
    }

    const { data: defSteps } = await admin
      .from('workflow_steps')
      .select('*')
      .eq('workflow_id', workflow.id)
      .order('step_order', { ascending: true });
    const steps = defSteps ?? [];
    if (steps.length === 0) {
      return fail('The configured workflow has no steps. Ask an administrator to complete it.');
    }

    // Signing workflows require a PDF current version.
    if (steps.some((s: { kind: string }) => s.kind === 'sign')) {
      const { data: version } = await admin
        .from('document_versions')
        .select('mime_type')
        .eq('id', doc.current_version_id)
        .single();
      if (version?.mime_type !== 'application/pdf') {
        return fail('This workflow requires signatures, so the current version must be a PDF.');
      }
    }

    // Snapshot the steps onto the document (replace any prior snapshot).
    await admin.from('document_steps').delete().eq('document_id', id);
    const { error: stepsError } = await admin.from('document_steps').insert(
      steps.map((s: Record<string, unknown>) => ({
        document_id: id,
        workflow_step_id: s.id,
        kind: s.kind,
        title: s.title,
        assignee_kind: s.assignee_kind,
        assignee_ref: s.assignee_ref,
        required: s.required,
        seq: s.step_order,
        parallel_group: s.parallel_group ?? null,
        signature_placement: s.signature_placement ?? 'last_bottom_right',
      })),
    );
    if (stepsError) return fail(stepsError.message);

    const { error: updateError } = await admin
      .from('documents')
      .update({
        workflow_id: workflow.id,
        status: 'under_review',
        submitted_at: new Date().toISOString(),
      })
      .eq('id', id);
    if (updateError) return fail(updateError.message);

    const firstGroup = steps.find((s: { step_order: number }) => s.step_order === Math.min(...steps.map((x: { step_order: number }) => x.step_order)))?.parallel_group ?? null;
    const firstSteps = steps.filter((s: { parallel_group: number | null; step_order: number }) =>
      firstGroup !== null
        ? s.parallel_group === firstGroup
        : s.step_order === Math.min(...steps.map((x: { step_order: number }) => x.step_order)),
    );
    const notifyIds: string[] = [];
    for (const step of firstSteps) {
      notifyIds.push(...(await resolveAssigneeUserIds(admin, step)));
    }
    await notifyUsers(admin, notifyIds, 'Document awaiting review', 'A document was submitted and needs your attention.', `/documents/${id}`);

    revalidatePath(`/documents/${id}`);
    revalidatePath('/documents');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not submit the document.');
  }
}

/* ------------------------------------------------------------------ */
/* Review / approve steps                                              */
/* ------------------------------------------------------------------ */

export async function actOnStepAction(stepId: string, input: unknown): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const parsed = validate(documentReviewSchema, input);
    if (!parsed.ok) return parsed.result;

    const admin = createAdminClient();
    const { data: step } = await admin
      .from('document_steps')
      .select('*, document:documents(id, title, status, category_id, current_version_id, author_id)')
      .eq('id', stepId)
      .single();
    if (!step) return fail('That workflow step no longer exists.');

    const isVerify = step.kind === 'verify';
    if (isVerify) {
      await requirePermission('documents.verify');
    } else {
      await requirePermission('documents.approve');
      const allowed =
        hasPermission(caller.profile, 'documents.configure') ||
        (await userHasAuthority(admin, step.document.category_id, step.kind === 'sign' ? 'sign' : 'approve', caller)) ||
        (await isStepAssignee(admin, step, caller));
      if (!allowed) {
        return fail('You are not authorised to act on this step for this document category.');
      }
    }

    if (step.status !== 'pending') return fail('This step has already been completed.');
    if (!(await isStepAssignee(admin, step, caller))) {
      return fail('This step is assigned to someone else.');
    }

    const { data: allSteps } = await admin
      .from('document_steps')
      .select('kind, required, parallel_group, seq, status')
      .eq('document_id', step.document_id);
    if (!isStepUnlocked(allSteps ?? [], step)) {
      return fail('Earlier steps must be completed first.');
    }

    const decision = parsed.value.decision;
    const nextStepStatus =
      decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'changes_requested';

    const { error: stepError } = await admin
      .from('document_steps')
      .update({
        status: nextStepStatus,
        acted_by: caller.id,
        acted_at: new Date().toISOString(),
        version_id: step.document.current_version_id,
      })
      .eq('id', stepId);
    if (stepError) return fail(stepError.message);

    await admin.from('document_approvals').insert({
      document_id: step.document_id,
      version_id: step.document.current_version_id,
      step_id: stepId,
      actor_id: caller.id,
      decision,
      notes: parsed.value.notes || null,
    });

    let nextStatus = step.document.status;
    if (decision === 'reject') nextStatus = 'rejected';
    else if (decision === 'changes_requested') nextStatus = 'changes_requested';
    else {
      const { data: refreshed } = await admin
        .from('document_steps')
        .select('kind, required, parallel_group, seq, status')
        .eq('document_id', step.document_id);
      nextStatus = deriveDocumentStatus(refreshed ?? []);
    }

    if (nextStatus !== step.document.status) {
      if (!canTransitionDocument(step.document.status, nextStatus)) {
        return fail(`Document cannot move from ${step.document.status} to ${nextStatus}.`);
      }
      await admin.from('documents').update({ status: nextStatus }).eq('id', step.document_id);
    }

    if (step.document.author_id && step.document.author_id !== caller.id) {
      await notifyUsers(
        admin,
        [step.document.author_id],
        'Document update',
        `“${step.document.title}”: ${decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'changes requested'}.`,
        `/documents/${step.document_id}`,
      );
    }

    revalidatePath(`/documents/${step.document_id}`);
    revalidatePath('/documents');
    return succeed(stepId);
  } catch (error) {
    return toFailure(error, 'Could not record your decision.');
  }
}

/* ------------------------------------------------------------------ */
/* Signing                                                             */
/* ------------------------------------------------------------------ */

export async function signDocumentAction(stepId: string): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    await requirePermission('documents.sign');

    const admin = createAdminClient();
    const { data: step } = await admin
      .from('document_steps')
      .select('*, document:documents(id, title, status, category_id, current_version_id, author_id)')
      .eq('id', stepId)
      .single();
    if (!step) return fail('That signing step no longer exists.');
    if (step.kind !== 'sign') return fail('This step is not a signing step.');
    if (step.status !== 'pending') return fail('This signing step has already been completed.');
    if (!(await isStepAssignee(admin, step, caller))) {
      return fail('You are not the designated signer for this step. Signing as another person is not permitted.');
    }

    const grantsConfigured = await hasAnyGrant(admin, step.document.category_id, 'sign');
    if (
      grantsConfigured &&
      !(await userHasAuthority(admin, step.document.category_id, 'sign', caller)) &&
      !(step.assignee_kind === 'user' && step.assignee_ref === caller.id)
    ) {
      return fail('You do not hold signing authority for this document category.');
    }

    const { data: allSteps } = await admin
      .from('document_steps')
      .select('kind, required, parallel_group, seq, status')
      .eq('document_id', step.document_id);
    if (!isStepUnlocked(allSteps ?? [], step)) {
      return fail('Earlier steps must be completed before signing.');
    }
    if (!['under_review', 'awaiting_signature', 'partially_signed'].includes(step.document.status)) {
      return fail('This document is not ready for signature.');
    }

    // The caller's OWN verified, active signature profile is mandatory.
    const { data: sigProfile } = await admin
      .from('staff_signature_profiles')
      .select('*')
      .eq('profile_id', caller.id)
      .eq('is_active', true)
      .maybeSingle();
    if (!sigProfile || sigProfile.verification_status !== 'verified' || !sigProfile.is_active) {
      return fail(
        'You do not have a verified, active signature profile yet. Enrol one in Settings → My signature and ask an administrator to verify it.',
      );
    }

    const versionId = step.document.current_version_id;
    if (!versionId) return fail('The document has no current version to sign.');

    const { data: version } = await admin
      .from('document_versions')
      .select('*')
      .eq('id', versionId)
      .single();
    if (!version || version.mime_type !== 'application/pdf') {
      return fail('Only PDF versions can be signed.');
    }

    // Integrity: recompute the hash of the stored bytes and compare.
    const { data: originalFile, error: dlError } = await admin.storage
      .from('documents')
      .download(version.storage_path);
    if (dlError || !originalFile) return fail('Could not read the document version from storage.');
    const originalBytes = await originalFile.arrayBuffer();
    const recomputed = sha256Hex(originalBytes);
    if (version.sha256 && recomputed !== version.sha256) {
      return fail('Document integrity check failed: the file changed since registration. Signing refused.');
    }
    const signedHash = recomputed;

    // Download the signer's signature asset.
    const { data: sigFile, error: sigError } = await admin.storage
      .from('signatures')
      .download(sigProfile.signature_path);
    if (sigError || !sigFile) return fail('Your signature image could not be loaded. Please re-enrol your signature.');
    const sigBytes = await sigFile.arrayBuffer();

    // Stamp signature + printed attestation into a NEW version.
    const pdf = await PDFDocument.load(originalBytes);
    const signatureImage = await pdf.embedPng(sigBytes);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const placement =
      (step as { signature_placement?: string }).signature_placement ?? 'last_bottom_right';
    const pages = pdf.getPages();
    const stampPage =
      placement === 'first_bottom_right' ? pages[0] : pages[pages.length - 1];
    if (!stampPage) return fail('The document has no pages to sign.');
    const { width } = stampPage.getSize();
    // Anchor the whole stamp block in the bottom margin so it does not cover
    // body text: attestation lines sit at the very bottom (first line 54pt
    // from the edge), the signature image directly above them, size-capped
    // in both dimensions regardless of the source image's aspect ratio.
    const scale = Math.min(120 / signatureImage.width, 42 / signatureImage.height);
    const imgW = signatureImage.width * scale;
    const imgH = signatureImage.height * scale;
    const x = placement === 'last_bottom_left' ? 36 : width - imgW - 36;
    const linesTopY = 54;
    stampPage.drawImage(signatureImage, { x, y: linesTopY + 8, width: imgW, height: imgH });
    const lines = [
      sigProfile.display_name,
      sigProfile.official_position,
      new Date().toISOString().slice(0, 10),
      `SHA-256 ${signedHash.slice(0, 16)}…`,
    ];
    lines.forEach((line, i) => {
      stampPage.drawText(line, {
        x,
        y: linesTopY - i * 11,
        size: 8,
        font,
        color: rgb(0.09, 0.13, 0.27),
        maxWidth: 190,
      });
    });
    const stampedBytes = await pdf.save();
    const stampedHash = createHash('sha256').update(stampedBytes).digest('hex');

    const { data: latest } = await admin
      .from('document_versions')
      .select('version')
      .eq('document_id', step.document_id)
      .order('version', { ascending: false })
      .limit(1)
      .single();
    const nextVersion = ((latest?.version as number | undefined) ?? 0) + 1;
    const uploadOperationId = randomUUID();
    const storageOperation = await reserveDmsStorageOperation(admin, {
      operationId: uploadOperationId,
      ownerId: caller.id,
      operationType: 'signed_version',
      bucket: 'documents',
      fileName: `signed-v${nextVersion}.pdf`,
      documentId: step.document_id,
      metadata: {
        fileName: `signed-v${nextVersion}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: stampedBytes.length,
      },
    });
    const stampedPath = storageOperation.storage_path;

    if (storageOperation.can_upload) {
      const { error: uploadError } = await admin.storage
        .from('documents')
        .upload(stampedPath, stampedBytes, { contentType: 'application/pdf' });
      if (uploadError) {
        await markDmsStorageOperation(admin, uploadOperationId, caller.id, 'uncertain', uploadError.message);
        return fail(
          `The signed copy upload outcome is uncertain: ${uploadError.message}. The attempt was retained and will not be reused; reconcile it before retrying.`,
        );
      }
      await markDmsStorageOperation(admin, uploadOperationId, caller.id, 'uploaded');
    } else if (storageOperation.state !== 'uploaded' && storageOperation.state !== 'registered') {
      return fail('The signed-copy upload is already in progress. Retry after it settles.');
    }

    let { data: newVersion, error: versionError } = await admin
      .from('document_versions')
      .insert({
        document_id: step.document_id,
        version: nextVersion,
        storage_path: stampedPath,
        file_name: `signed-v${nextVersion}.pdf`,
        mime_type: 'application/pdf',
        file_size_bytes: stampedBytes.length,
        sha256: stampedHash,
        uploaded_by: caller.id,
      })
      .select('id')
      .single();
    if (versionError || !newVersion) {
      const { data: existingVersion, error: existingVersionError } = await admin
        .from('document_versions')
        .select('id, document_id, sha256, file_name, mime_type, file_size_bytes')
        .eq('storage_path', stampedPath)
        .maybeSingle();
      if (existingVersionError) return fail(existingVersionError.message);
      if (
        !existingVersion ||
        existingVersion.document_id !== step.document_id ||
        existingVersion.sha256 !== stampedHash ||
        existingVersion.file_name !== `signed-v${nextVersion}.pdf` ||
        existingVersion.mime_type !== 'application/pdf' ||
        existingVersion.file_size_bytes !== stampedBytes.length
      ) {
        const cleanup = await claimAndRunDmsStorageCleanup(admin, uploadOperationId, caller.id);
        return fail(
          `${versionError?.message ?? 'The signed version could not be registered.'}${
            cleanup.state === 'removed'
              ? ' The unregistered file was removed.'
              : ' Safe cleanup remains pending or the file is referenced.'
          }`,
        );
      }
      newVersion = { id: existingVersion.id };
    }

    const { error: sigError2 } = await admin.from('document_signatures').insert({
      document_id: step.document_id,
      version_id: versionId,
      step_id: stepId,
      signer_id: caller.id,
      signature_profile_id: sigProfile.id,
      signer_name: sigProfile.display_name,
      signer_position: sigProfile.official_position,
      signer_department_id: sigProfile.department_id,
      method: 'visual',
      document_hash: signedHash,
    });
    if (sigError2) return fail(sigError2.message);

    const { error: stepError } = await admin
      .from('document_steps')
      .update({
        status: 'signed',
        acted_by: caller.id,
        acted_at: new Date().toISOString(),
        version_id: versionId,
      })
      .eq('id', stepId);
    if (stepError) return fail(stepError.message);

    await admin
      .from('documents')
      .update({ current_version_id: newVersion.id })
      .eq('id', step.document_id);

    const { data: refreshed } = await admin
      .from('document_steps')
      .select('kind, required, parallel_group, seq, status')
      .eq('document_id', step.document_id);
    const nextStatus = deriveDocumentStatus(refreshed ?? []);
    if (nextStatus !== step.document.status && canTransitionDocument(step.document.status, nextStatus)) {
      await admin.from('documents').update({ status: nextStatus }).eq('id', step.document_id);
    }

    if (step.document.author_id && step.document.author_id !== caller.id) {
      await notifyUsers(
        admin,
        [step.document.author_id],
        'Document signed',
        `“${step.document.title}” was signed by ${sigProfile.display_name}.`,
        `/documents/${step.document_id}`,
      );
    }

    revalidatePath(`/documents/${step.document_id}`);
    revalidatePath('/documents');
    return succeed(stepId);
  } catch (error) {
    return toFailure(error, 'Signing failed. Please try again.');
  }
}

/* ------------------------------------------------------------------ */
/* Issue / cancel / revoke                                             */
/* ------------------------------------------------------------------ */

export async function issueDocumentAction(id: string): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const admin = createAdminClient();
    const { data: doc } = await admin
      .from('documents')
      .select('id, title, status, category_id, author_id')
      .eq('id', id)
      .single();
    if (!doc) return fail('That document no longer exists.');

    const allowed =
      hasPermission(caller.profile, 'documents.configure') ||
      (await userHasAuthority(admin, doc.category_id, 'issue', caller));
    if (!allowed) return fail('You are not authorised to issue this document category.');

    if (doc.status !== 'fully_signed') {
      return fail('Only a fully signed document can be issued.');
    }

    const { error } = await admin
      .from('documents')
      .update({
        status: 'issued',
        issued_at: new Date().toISOString(),
        issued_by: caller.id,
        issued_by_position: caller.profile.position,
      })
      .eq('id', id);
    if (error) return fail(error.message);

    if (doc.author_id && doc.author_id !== caller.id) {
      await notifyUsers(admin, [doc.author_id], 'Document issued', `“${doc.title}” has been issued.`, `/documents/${id}`);
    }

    revalidatePath(`/documents/${id}`);
    revalidatePath('/documents');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not issue the document.');
  }
}

export async function cancelDocumentAction(id: string): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const admin = createAdminClient();
    const { data: doc } = await admin
      .from('documents')
      .select('id, status, author_id')
      .eq('id', id)
      .single();
    if (!doc) return fail('That document no longer exists.');
    if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
      return fail('Only the author or an administrator can cancel this document.');
    }
    if (['issued', 'revoked', 'superseded', 'cancelled'].includes(doc.status)) {
      return fail(`A ${doc.status} document cannot be cancelled.`);
    }

    const { error } = await admin.from('documents').update({ status: 'cancelled' }).eq('id', id);
    if (error) return fail(error.message);

    revalidatePath(`/documents/${id}`);
    revalidatePath('/documents');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not cancel the document.');
  }
}

export async function revokeDocumentAction(id: string, input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');
    const parsed = validate(revokeSchema, input);
    if (!parsed.ok) return parsed.result;

    const admin = createAdminClient();
    const { data: doc } = await admin
      .from('documents')
      .select('id, title, status, author_id')
      .eq('id', id)
      .single();
    if (!doc) return fail('That document no longer exists.');
    if (!['issued', 'fully_signed'].includes(doc.status)) {
      return fail('Only an issued or fully signed document can be revoked.');
    }
    if (!canTransitionDocument(doc.status, 'revoked')) {
      return fail(`A ${doc.status} document cannot be revoked.`);
    }

    const { error } = await admin.from('documents').update({ status: 'revoked' }).eq('id', id);
    if (error) return fail(error.message);

    if (doc.author_id) {
      await notifyUsers(admin, [doc.author_id], 'Document revoked', `“${doc.title}” was revoked: ${parsed.value.reason}`, `/documents/${id}`);
    }

    revalidatePath(`/documents/${id}`);
    revalidatePath('/documents');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not revoke the document.');
  }
}

/* ------------------------------------------------------------------ */
/* Signed viewing                                                      */
/* ------------------------------------------------------------------ */

export interface DocumentUrlResult {
  ok: boolean;
  error?: { message: string };
  data?: { url: string };
}

export async function getDocumentVersionUrlAction(versionId: string): Promise<DocumentUrlResult> {
  try {
    await requireUser();
    const supabase = await createClient();
    const { data: version, error } = await supabase
      .from('document_versions')
      .select('storage_path, mime_type')
      .eq('id', versionId)
      .single();
    if (error || !version) {
      return { ok: false, error: { message: 'That version no longer exists or is not accessible.' } };
    }
    // Office files are rendered by an external embedded viewer that fetches
    // the URL server-to-server, so they need a longer-lived signed link.
    const ttlSeconds = version.mime_type.startsWith('application/vnd.openxmlformats-officedocument.')
      ? 600
      : 60;
    const { data, error: urlError } = await supabase.storage
      .from('documents')
      .createSignedUrl(version.storage_path, ttlSeconds);
    if (urlError || !data?.signedUrl) {
      return { ok: false, error: { message: 'Could not open the document. Please try again.' } };
    }
    return { ok: true, data: { url: data.signedUrl } };
  } catch (error) {
    return { ok: false, error: { message: error instanceof Error ? error.message : 'Could not open the document.' } };
  }
}

/* ------------------------------------------------------------------ */
/* Administration: categories, workflows, authority, ACLs              */
/* ------------------------------------------------------------------ */

export async function createCategoryAction(input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');
    const parsed = validate(documentCategorySchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;

    const supabase = await createClient();
    const { data, error } = await supabase
      .from('document_categories')
      .insert({
        code: v.code,
        display_name: v.displayName,
        description: v.description || null,
        source_kind: v.sourceKind,
        is_confidential: v.isConfidential ?? false,
        is_active: v.isActive ?? true,
      })
      .select('id')
      .single();
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/authority');
    revalidatePath('/documents/new');
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not create the category.');
  }
}

export async function updateCategoryAction(id: string, input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');
    const parsed = validate(documentCategorySchema.partial(), input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;

    const payload: Record<string, unknown> = {};
    if (v.code !== undefined) payload.code = v.code;
    if (v.displayName !== undefined) payload.display_name = v.displayName;
    if (v.description !== undefined) payload.description = v.description || null;
    if (v.sourceKind !== undefined) payload.source_kind = v.sourceKind;
    if (v.isConfidential !== undefined) payload.is_confidential = v.isConfidential;
    if (v.isActive !== undefined) payload.is_active = v.isActive;

    const supabase = await createClient();
    const { error } = await supabase.from('document_categories').update(payload).eq('id', id);
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/authority');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not update the category.');
  }
}

async function validateAssigneeRefs(
  admin: Admin,
  steps: { assigneeKind: string; assigneeRef: string }[],
): Promise<string | null> {
  const { SYSTEM_ROLES } = await import('@rca/types');
  for (const step of steps) {
    if (step.assigneeKind === 'role') {
      if (!(SYSTEM_ROLES as readonly string[]).includes(step.assigneeRef)) {
        return `Unknown role “${step.assigneeRef}” in workflow steps.`;
      }
    } else if (step.assigneeKind === 'user') {
      const { data } = await admin.from('profiles').select('id').eq('id', step.assigneeRef).maybeSingle();
      if (!data) return 'One of the step assignees is not an existing staff account.';
    } else if (step.assigneeKind === 'department') {
      const { data } = await admin.from('departments').select('id').eq('id', step.assigneeRef).maybeSingle();
      if (!data) return 'One of the step assignees is not an existing department.';
    }
  }
  return null;
}

export async function createWorkflowAction(input: unknown): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.configure');
    const parsed = validate(workflowSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;

    const admin = createAdminClient();
    const refError = await validateAssigneeRefs(admin, v.steps);
    if (refError) return fail(refError);

    const supabase = await createClient();
    const { data: workflow, error } = await supabase
      .from('document_workflows')
      .insert({
        category_id: v.categoryId,
        department_id: v.departmentId || null,
        name: v.name,
        is_active: v.isActive ?? true,
        created_by: caller.id,
      })
      .select('id')
      .single();
    if (error) return fail(error.message);

    const { error: stepsError } = await supabase.from('workflow_steps').insert(
      v.steps.map((s, i) => ({
        workflow_id: workflow.id,
        step_order: i + 1,
        kind: s.kind,
        title: s.title,
        assignee_kind: s.assigneeKind,
        assignee_ref: s.assigneeRef,
        required: s.required ?? true,
        parallel_group: s.parallelGroup ?? null,
        signature_placement: s.signaturePlacement ?? 'last_bottom_right',
      })),
    );
    if (stepsError) return fail(stepsError.message);

    revalidatePath('/settings/documents/workflows');
    return succeed(workflow.id);
  } catch (error) {
    return toFailure(error, 'Could not create the workflow.');
  }
}

const workflowActiveSchema = z.object({ isActive: z.boolean() });

export async function setWorkflowActiveAction(id: string, input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');
    const parsed = validate(workflowActiveSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { error } = await supabase
      .from('document_workflows')
      .update({ is_active: parsed.value.isActive })
      .eq('id', id);
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/workflows');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not update the workflow.');
  }
}

export async function deleteWorkflowAction(id: string): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');
    const supabase = await createClient();
    const { error } = await supabase.from('document_workflows').delete().eq('id', id);
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/workflows');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not delete the workflow.');
  }
}

export async function setAuthorityGrantAction(input: unknown): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.configure');
    const parsed = validate(authorityGrantSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;

    const admin = createAdminClient();
    const refError = await validateAssigneeRefs(admin, [
      { assigneeKind: v.granteeKind, assigneeRef: v.granteeRef },
    ]);
    if (refError) return fail(refError);

    const { data, error } = await admin
      .from('signing_authority_grants')
      .upsert(
        {
          category_id: v.categoryId,
          action: v.action,
          grantee_kind: v.granteeKind,
          grantee_ref: v.granteeRef,
          granted_by: caller.id,
        },
        { onConflict: 'category_id,action,grantee_kind,grantee_ref', ignoreDuplicates: true },
      )
      .select('id')
      .single();
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/authority');
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not save the authority grant.');
  }
}

export async function deleteAuthorityGrantAction(id: string): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');
    const admin = createAdminClient();
    const { error } = await admin.from('signing_authority_grants').delete().eq('id', id);
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/authority');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not remove the authority grant.');
  }
}

export async function setDocumentAclAction(documentId: string, input: unknown): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const parsed = validate(documentAclSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { data: doc } = await supabase
      .from('documents')
      .select('author_id')
      .eq('id', documentId)
      .single();
    if (!doc) return fail('That document no longer exists or is not accessible.');
    if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
      return fail('Only the author or an administrator can share this document.');
    }

    const { error } = await supabase.from('document_access_permissions').insert({
      document_id: documentId,
      grantee_kind: parsed.value.granteeKind,
      grantee_ref: parsed.value.granteeRef,
      access: parsed.value.access,
      granted_by: caller.id,
    });
    if (error) {
      if (/unique|duplicate/i.test(error.message)) return fail('That access grant already exists.');
      return fail(error.message);
    }

    revalidatePath(`/documents/${documentId}`);
    return succeed(documentId);
  } catch (error) {
    return toFailure(error, 'Could not share the document.');
  }
}

/* ------------------------------------------------------------------ */
/* Signature profiles                                                  */
/* ------------------------------------------------------------------ */

export async function registerSignatureProfileAction(
  input: unknown,
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const parsed = validate(signatureProfileSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;
    if (!z.string().uuid().safeParse(operationId).success) {
      return fail('The signature upload operation is invalid.');
    }

    const admin = createAdminClient();
    const operation = await getDmsStorageOperation(admin, operationId, caller.id);
    if (
      !operation ||
      operation.bucket_id !== 'signatures' ||
      operation.operation_type !== 'signature_profile' ||
      operation.storage_path !== v.signaturePath ||
      !isSignatureUploadPath(
        caller.id,
        operationId,
        operation.attempt_id,
        v.signaturePath,
      ) ||
      !matchesOperationMetadata(operation.metadata, {
        displayName: v.displayName,
        officialPosition: v.officialPosition,
        departmentId: v.departmentId || null,
        fileName: v.fileName,
        mimeType: v.mimeType,
        fileSizeBytes: v.fileSizeBytes,
      })
    ) {
      return fail('The signature upload operation does not match this image.');
    }

    const { data: existingPathProfile, error: existingPathError } = await admin
      .from('staff_signature_profiles')
      .select('*')
      .eq('signature_path', v.signaturePath)
      .maybeSingle();
    if (existingPathError) return fail(existingPathError.message);
    if (existingPathProfile) {
      if (
        existingPathProfile.profile_id !== caller.id ||
        existingPathProfile.display_name !== v.displayName ||
        existingPathProfile.official_position !== v.officialPosition ||
        existingPathProfile.department_id !== (v.departmentId || null) ||
        existingPathProfile.mime_type !== v.mimeType ||
        existingPathProfile.file_size_bytes !== v.fileSizeBytes
      ) {
        return fail('This signature image is already registered with different profile details.');
      }
      return succeed(existingPathProfile.id);
    }

    if (operation.state !== 'uploaded') {
      try {
        await confirmDmsStorageUpload(admin, operationId, caller.id);
      } catch (error) {
        return toFailure(error, 'The uploaded signature image could not be confirmed.');
      }
    }

    const { data: image, error: imageError } = await admin.storage
      .from('signatures')
      .download(v.signaturePath);
    if (imageError || !image) return fail('The uploaded signature image could not be read back from storage.');
    if (image.size !== v.fileSizeBytes) {
      return fail('The uploaded signature image size does not match the submitted details.');
    }

    const { data: pendingProfile, error: pendingError } = await admin
      .from('staff_signature_profiles')
      .select('*')
      .eq('profile_id', caller.id)
      .eq('verification_status', 'pending')
      .maybeSingle();
    if (pendingError) return fail(pendingError.message);
    if (pendingProfile) {
      return fail('A signature profile is already awaiting verification. Resolve that request before enrolling another.');
    }

    const newProfile = {
      profile_id: caller.id,
      display_name: v.displayName,
      official_position: v.officialPosition,
      department_id: v.departmentId || null,
      signature_path: v.signaturePath,
      mime_type: v.mimeType,
      file_size_bytes: v.fileSizeBytes,
      verification_status: 'pending',
      verification_notes: null,
      verified_by: null,
      verified_at: null,
      is_active: false,
      revoked_at: null,
      revoked_by: null,
      revocation_reason: null,
    };

    const { data, error } = await admin
      .from('staff_signature_profiles')
      .insert(newProfile)
      .select('id')
      .single();
    let profileId = data?.id;
    if (error || !profileId) {
      const { data: committed, error: reconcileError } = await admin
        .from('staff_signature_profiles')
        .select('*')
        .eq('signature_path', v.signaturePath)
        .maybeSingle();
      if (reconcileError) {
        return fail(
          `${error?.message ?? 'Registration response was interrupted.'} Registration could not be confirmed; retry this operation without removing the uploaded image.`,
        );
      }
      if (
        committed?.profile_id !== caller.id ||
        committed.display_name !== v.displayName ||
        committed.official_position !== v.officialPosition ||
        committed.department_id !== (v.departmentId || null) ||
        committed.mime_type !== v.mimeType ||
        committed.file_size_bytes !== v.fileSizeBytes
      ) {
        return fail(error?.message ?? 'Could not register the signature profile.');
      }
      profileId = committed.id;
    }

    revalidatePath('/settings/signatures');
    revalidatePath('/settings/documents/verifications');
    return succeed(profileId);
  } catch (error) {
    return toFailure(error, 'Could not register your signature profile.');
  }
}

export async function cleanupUnregisteredSignatureUploadAction(
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const admin = createAdminClient();
    const operation = await getDmsStorageOperation(admin, operationId, caller.id);
    if (
      !operation ||
      operation.bucket_id !== 'signatures' ||
      operation.operation_type !== 'signature_profile' ||
      !isSignatureUploadPath(
        caller.id,
        operationId,
        operation.attempt_id,
        operation.storage_path,
      )
    ) {
      return fail('The signature image path is invalid for this account.');
    }

    const cleanup = await claimAndRunDmsStorageCleanup(admin, operationId, caller.id);
    if (cleanup.state === 'referenced') {
      return { ok: true, data: { state: 'referenced' } };
    }
    if (cleanup.state === 'in_progress') {
      return {
        ok: false,
        data: { operationId, state: 'in_progress' },
        error: { message: cleanup.error ?? 'Cleanup could not be confirmed.' },
      };
    }
    return { ok: true, data: { state: 'removed' } };
  } catch (error) {
    return toFailure(error, 'Could not safely clean up the uploaded signature image.');
  }
}

export async function verifySignatureProfileAction(
  profileId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.verify');
    const parsed = validate(verifySignatureProfileSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc('verify_signature_profile_version', {
      p_profile_id: profileId,
      p_status: parsed.value.status,
      p_notes: parsed.value.notes || null,
      p_verifier_id: caller.id,
    });
    if (error) return fail(error.message);
    const row = Array.isArray(data) ? data[0] : null;
    if (!row) return fail('That signature profile no longer exists.');

    const admin = createAdminClient();
    await notifyUsers(
      admin,
      [row.profile_id],
      'Signature profile',
      parsed.value.status === 'verified'
        ? 'Your signature profile has been verified and activated.'
        : 'Your signature profile was rejected. Please contact an administrator.',
      '/settings/signatures',
    );

    revalidatePath('/settings/signatures');
    revalidatePath('/settings/documents/verifications');
    return succeed(row.id);
  } catch (error) {
    return toFailure(error, 'Could not update the signature profile.');
  }
}

export async function revokeSignatureProfileAction(
  profileId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.configure');
    const parsed = validate(revokeSchema, input);
    if (!parsed.ok) return parsed.result;

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('staff_signature_profiles')
      .update({
        is_active: false,
        revoked_at: new Date().toISOString(),
        revoked_by: caller.id,
        revocation_reason: parsed.value.reason,
      })
      .eq('id', profileId)
      .select('id, profile_id')
      .single();
    if (error) return fail(error.code === 'PGRST116' ? 'That signature profile no longer exists.' : error.message);

    await notifyUsers(
      admin,
      [data.profile_id],
      'Signature profile revoked',
      `Your signature profile was revoked: ${parsed.value.reason}`,
      '/settings/signatures',
    );

    revalidatePath('/settings/signatures');
    revalidatePath('/settings/documents/verifications');
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not revoke the signature profile.');
  }
}

/** Mint a 60-second signed URL for a signature asset (owner/verifier only,
 *  enforced by storage RLS + the row read below). */
export async function getSignatureProfileUrlAction(profileId: string): Promise<DocumentUrlResult> {
  try {
    await requireUser();
    const supabase = await createClient();
    const { data: profile, error } = await supabase
      .from('staff_signature_profiles')
      .select('signature_path')
      .eq('id', profileId)
      .maybeSingle();
    if (error || !profile) {
      return { ok: false, error: { message: 'No signature profile found or not accessible.' } };
    }
    const { data, error: urlError } = await supabase.storage
      .from('signatures')
      .createSignedUrl(profile.signature_path, 60);
    if (urlError || !data?.signedUrl) {
      return { ok: false, error: { message: 'Could not open the signature image.' } };
    }
    return { ok: true, data: { url: data.signedUrl } };
  } catch (error) {
    return {
      ok: false,
      error: { message: error instanceof Error ? error.message : 'Could not open the signature image.' },
    };
  }
}

/* ------------------------------------------------------------------ */
/* Document templates                                                  */
/* ------------------------------------------------------------------ */

export async function createTemplateAction(
  input: unknown,
  operationId?: string,
): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.configure');
    const parsed = validate(documentTemplateSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;

    if (v.storagePath && !v.storagePath.startsWith('templates/')) {
      return fail('Template files must be stored under the templates/ prefix.');
    }

    const supabase = await createClient();
    const admin = v.storagePath ? createAdminClient() : null;
    if (v.storagePath) {
      if (!operationId || !z.string().uuid().safeParse(operationId).success || !admin) {
        return fail('The template upload operation is invalid.');
      }
      const operation = await getDmsStorageOperation(admin, operationId, caller.id);
      if (
        !operation ||
        operation.operation_type !== 'document_template' ||
        operation.bucket_id !== 'documents' ||
        operation.storage_path !== v.storagePath ||
        operation.document_id !== null ||
        !matchesOperationMetadata(operation.metadata, {
          fileName: v.fileName,
          mimeType: v.mimeType,
          fileSizeBytes: v.fileSizeBytes,
          name: v.name,
          categoryId: v.categoryId,
          departmentId: v.departmentId || null,
          titleTemplate: v.titleTemplate || null,
          description: v.description || null,
        })
      ) {
        return fail('The upload operation does not match this template file.');
      }
      const { data: existing, error: existingError } = await admin
        .from('document_templates')
        .select('id, name, category_id, department_id, title_template, description, file_name, mime_type, file_size_bytes, created_by')
        .eq('storage_path', v.storagePath)
        .maybeSingle();
      if (existingError) return fail(existingError.message);
      if (existing) {
        if (
          existing.created_by !== caller.id ||
          existing.name !== v.name ||
          existing.category_id !== v.categoryId ||
          existing.department_id !== (v.departmentId || null) ||
          existing.title_template !== (v.titleTemplate || null) ||
          existing.description !== (v.description || null) ||
          existing.file_name !== v.fileName ||
          existing.mime_type !== v.mimeType ||
          existing.file_size_bytes !== v.fileSizeBytes
        ) {
          return fail('This template file is already registered with different template details.');
        }
        return succeed(existing.id);
      }
      if (operation.state !== 'uploaded') {
        try {
          await confirmDmsStorageUpload(admin, operationId, caller.id);
        } catch (error) {
          return toFailure(error, 'The template file upload could not be confirmed.');
        }
      }
      const { data: storedFile, error: storedFileError } = await admin.storage
        .from('documents')
        .download(v.storagePath);
      if (storedFileError || !storedFile || storedFile.size !== v.fileSizeBytes) {
        return fail('The uploaded template file could not be verified in Storage.');
      }
    }

    const { data, error } = await supabase
      .from('document_templates')
      .insert({
        name: v.name,
        category_id: v.categoryId,
        department_id: v.departmentId || null,
        title_template: v.titleTemplate || null,
        description: v.description || null,
        storage_path: v.storagePath || null,
        file_name: v.fileName || null,
        mime_type: v.mimeType || null,
        file_size_bytes: v.fileSizeBytes ?? null,
        created_by: caller.id,
      })
      .select('id')
      .single();
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/templates');
    revalidatePath('/documents/new');
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not create the template.');
  }
}

export async function deleteTemplateAction(id: string): Promise<ActionResult> {
  try {
    await requirePermission('documents.configure');

    const supabase = await createClient();
    const { data: template, error: fetchError } = await supabase
      .from('document_templates')
      .select('storage_path')
      .eq('id', id)
      .single();
    if (fetchError) return fail('That template no longer exists.');

    if (template.storage_path) {
      const admin = createAdminClient();
      await admin.storage.from('documents').remove([template.storage_path]).catch(() => undefined);
    }

    const { error } = await supabase.from('document_templates').delete().eq('id', id);
    if (error) return fail(error.message);

    revalidatePath('/settings/documents/templates');
    revalidatePath('/documents/new');
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not delete the template.');
  }
}

const fromTemplateSchema = z.object({
  title: z.string().trim().max(200).optional().or(z.literal('')),
});

/** Create a draft document from a template, copying its starter file (if any) as version 1. */
export async function createDocumentFromTemplateAction(
  templateId: string,
  input: unknown,
  operationId: string,
  uploadOperationId?: string,
): Promise<ActionResult> {
  try {
    const caller = await requirePermission('documents.create');
    const parsed = validate(fromTemplateSchema, input ?? {});
    if (!parsed.ok) return parsed.result;
    if (!z.string().uuid().safeParse(operationId).success) {
      return fail('The document creation operation is invalid.');
    }
    if (uploadOperationId && !z.string().uuid().safeParse(uploadOperationId).success) {
      return fail('The template-copy upload attempt is invalid.');
    }

    const supabase = await createClient();
    const { data: template, error: templateError } = await supabase
      .from('document_templates')
      .select('*')
      .eq('id', templateId)
      .single();
    if (templateError || !template) return fail('That template no longer exists or is not accessible.');
    if (!template.is_active) return fail('That template is inactive.');

    const admin = createAdminClient();
    const configured = await hasAnyGrant(admin, template.category_id, 'create');
    const allowed =
      hasPermission(caller.profile, 'documents.configure') ||
      (await userHasAuthority(admin, template.category_id, 'create', caller)) ||
      !configured;
    if (!allowed) {
      return fail('You are not authorised to create documents in this category.');
    }

    const title =
      parsed.value.title || template.title_template || template.name;

    const hasTemplateFile =
      template.storage_path !== null ||
      template.mime_type !== null ||
      template.file_size_bytes !== null;
    let templateFile: Blob | null = null;
    if (hasTemplateFile) {
      if (!template.storage_path || !template.mime_type || template.file_size_bytes === null) {
        return fail('The template starter file is not configured correctly. Ask an administrator to repair the template.');
      }
      const { data, error } = await admin.storage
        .from('documents')
        .download(template.storage_path);
      if (error || !data) {
        return fail('The template starter file could not be read from storage; no document was created.');
      }
      if (data.size !== template.file_size_bytes) {
        return fail('The template starter file size does not match its registered details; no document was created.');
      }
      templateFile = data;
    }

    const { data: docId, error: docError } = await admin.rpc('create_dms_document_request', {
      p_operation_id: operationId,
      p_owner_id: caller.id,
      p_request_fingerprint: fingerprintRequest({
        kind: 'template',
        templateId,
        title: parsed.value.title || '',
      }),
      p_template_id: templateId,
      p_title: title,
      p_profile_id: null,
    });
    if (docError || typeof docId !== 'string') {
      return fail(docError?.message ?? 'Could not create the document draft.');
    }

    if (templateFile && template.mime_type) {
      const safeName = (template.file_name ?? 'template.pdf').replace(/[^\w.\-]+/g, '_');
      const fileUploadOperationId = uploadOperationId ?? operationId;
      const fileName = template.file_name ?? safeName;
      const registrationInputBase = {
        fileName: template.file_name ?? safeName,
        mimeType: template.mime_type,
        fileSizeBytes: templateFile.size,
      };
      const operation = await reserveDmsStorageOperation(admin, {
        operationId: fileUploadOperationId,
        ownerId: caller.id,
        operationType: 'template_copy',
        bucket: 'documents',
        fileName,
        documentId: docId,
        metadata: {
          fileName: registrationInputBase.fileName,
          mimeType: registrationInputBase.mimeType,
          fileSizeBytes: registrationInputBase.fileSizeBytes,
          templateId,
        },
      });
      const registrationInput = {
        ...registrationInputBase,
        storagePath: operation.storage_path,
      };
      if (operation.can_upload) {
        const { error: uploadError } = await admin.storage
          .from('documents')
          .upload(
          registrationInput.storagePath,
            new Uint8Array(await templateFile.arrayBuffer()),
            { contentType: template.mime_type },
          );
        if (uploadError) {
          const { data: existingCopy } = await admin.storage
            .from('documents')
            .download(registrationInput.storagePath);
          const sourceHash = sha256Hex(await templateFile.arrayBuffer());
          const existingHash = existingCopy
            ? sha256Hex(await existingCopy.arrayBuffer())
            : null;
          if (!existingHash || existingHash !== sourceHash) {
            await markDmsStorageOperation(admin, fileUploadOperationId, caller.id, 'uncertain', uploadError.message);
            return {
              ok: false,
              data: { id: docId, operationId: fileUploadOperationId },
              error: {
                message: `The draft exists, but the template copy outcome is uncertain: ${uploadError.message}. The attempt was retained and will not be reused.`,
              },
            };
          }
        }
        await markDmsStorageOperation(admin, fileUploadOperationId, caller.id, 'uploaded');
      }

      const registration = await registerDocumentVersionAction(
        docId,
        registrationInput,
        fileUploadOperationId,
      );
      if (!registration.ok) {
        const cleanup = await cleanupUnregisteredDocumentUploadAction(fileUploadOperationId);
        if (!cleanup.ok || cleanup.data?.state === 'in_progress') {
          const currentOperation = await getDmsStorageOperation(
            admin,
            fileUploadOperationId,
            caller.id,
          );
          return {
            ok: false,
            data: {
              id: docId,
              operationId: fileUploadOperationId,
              newAttemptRequired: currentOperation?.state === 'upload_uncertain',
            },
            error: {
              message: `${registration.error?.message ?? 'Version registration failed.'} Cleanup remains pending: ${cleanup.error?.message ?? 'retry this operation safely.'}`,
            },
          };
        }
        if (cleanup.data?.state === 'referenced') {
          const retry = await registerDocumentVersionAction(
            docId,
            registrationInput,
            fileUploadOperationId,
          );
          if (retry.ok) {
            revalidatePath('/documents');
            return succeed(docId);
          }
        }
        return {
          ok: false,
          data: {
            id: docId,
            operationId: fileUploadOperationId,
            newAttemptRequired: cleanup.data?.state === 'removed',
          },
          error: {
            message: `${registration.error?.message ?? 'Version registration failed.'} The draft remains available; retry with the same operation.`,
          },
        };
      }
    }

    revalidatePath('/documents');
    return succeed(docId);
  } catch (error) {
    return toFailure(error, 'Could not create the document from the template.');
  }
}

/* ------------------------------------------------------------------ */
/* Supporting attachments                                              */
/* ------------------------------------------------------------------ */

export async function registerAttachmentAction(
  documentId: string,
  input: unknown,
  operationId: string,
): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const parsed = validate(documentAttachmentSchema, input);
    if (!parsed.ok) return parsed.result;
    const v = parsed.value;
    if (!z.string().uuid().safeParse(operationId).success) {
      return fail('The attachment upload operation is invalid.');
    }

    const supabase = await createClient();
    const { data: doc, error: docError } = await supabase
      .from('documents')
      .select('author_id')
      .eq('id', documentId)
      .single();
    if (docError) return fail('That document no longer exists or is not accessible.');
    if (doc.author_id !== caller.id && !hasPermission(caller.profile, 'documents.configure')) {
      return fail('Only the author or an administrator can add attachments to this document.');
    }

    const admin = createAdminClient();
    const operation = await getDmsStorageOperation(admin, operationId, caller.id);
    if (
      !operation ||
      operation.operation_type !== 'document_attachment' ||
      operation.bucket_id !== 'documents' ||
      operation.storage_path !== v.storagePath ||
      !isDocumentUploadPath(
        documentId,
        caller.id,
        operationId,
        operation.attempt_id,
        v.storagePath,
      ) ||
      operation.document_id !== documentId ||
      !matchesOperationMetadata(operation.metadata, {
        fileName: v.fileName,
        mimeType: v.mimeType,
        fileSizeBytes: v.fileSizeBytes,
      })
    ) {
      return fail('The upload operation does not match this document attachment.');
    }

    const { data: imageOrVersion, error: versionError } = await admin
      .from('document_versions')
      .select('id')
      .eq('storage_path', v.storagePath)
      .maybeSingle();
    if (versionError) return fail(versionError.message);
    if (imageOrVersion) return fail('This storage object is already registered as a document version.');

    const { data: template, error: templateError } = await admin
      .from('document_templates')
      .select('id')
      .eq('storage_path', v.storagePath)
      .maybeSingle();
    if (templateError) return fail(templateError.message);
    if (template) return fail('This storage object is already used by a document template.');

    const { data: storedFile, error: storedFileError } = await admin.storage
      .from('documents')
      .download(v.storagePath);
    if (storedFileError || !storedFile) {
      return fail('The uploaded attachment could not be read back from storage.');
    }
    if (storedFile.size !== v.fileSizeBytes) {
      return fail('The uploaded attachment size does not match the registered file details.');
    }

    const { data: existingAttachment, error: existingError } = await admin
      .from('document_attachments')
      .select('id, document_id, file_name, mime_type, file_size_bytes')
      .eq('storage_path', v.storagePath)
      .maybeSingle();
    if (existingError) return fail(existingError.message);
    if (existingAttachment) {
      if (
        existingAttachment.document_id !== documentId ||
        existingAttachment.file_name !== v.fileName ||
        existingAttachment.mime_type !== v.mimeType ||
        existingAttachment.file_size_bytes !== v.fileSizeBytes
      ) {
        return fail('This storage object is already registered with different attachment details.');
      }
      return succeed(existingAttachment.id);
    }

    if (operation.state !== 'uploaded') {
      try {
        await confirmDmsStorageUpload(admin, operationId, caller.id);
      } catch (error) {
        return toFailure(error, 'The uploaded attachment could not be confirmed.');
      }
    }

    const { data, error } = await supabase
      .from('document_attachments')
      .insert({
        document_id: documentId,
        storage_path: v.storagePath,
        file_name: v.fileName,
        mime_type: v.mimeType,
        file_size_bytes: v.fileSizeBytes,
        uploaded_by: caller.id,
      })
      .select('id')
      .single();
    if (error) {
      const { data: racedAttachment, error: racedError } = await admin
        .from('document_attachments')
        .select('id, document_id, file_name, mime_type, file_size_bytes')
        .eq('storage_path', v.storagePath)
        .maybeSingle();
      if (racedError) return fail(racedError.message);
      if (
        !racedAttachment ||
        racedAttachment.document_id !== documentId ||
        racedAttachment.file_name !== v.fileName ||
        racedAttachment.mime_type !== v.mimeType ||
        racedAttachment.file_size_bytes !== v.fileSizeBytes
      ) {
        return fail(error.message);
      }
      revalidatePath(`/documents/${documentId}`);
      return succeed(racedAttachment.id);
    }

    revalidatePath(`/documents/${documentId}`);
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not register the attachment.');
  }
}

export async function deleteAttachmentAction(id: string): Promise<ActionResult> {
  try {
    const caller = await requireUser();
    const supabase = await createClient();
    const { data: attachment, error: fetchError } = await supabase
      .from('document_attachments')
      .select('storage_path, uploaded_by, document_id')
      .eq('id', id)
      .single();
    if (fetchError) return fail('That attachment no longer exists or is not accessible.');
    if (
      attachment.uploaded_by !== caller.id &&
      !hasPermission(caller.profile, 'documents.configure')
    ) {
      return fail('Only the uploader or an administrator can delete this attachment.');
    }

    const admin = createAdminClient();
    await admin.storage.from('documents').remove([attachment.storage_path]).catch(() => undefined);

    const { error } = await supabase.from('document_attachments').delete().eq('id', id);
    if (error) return fail(error.message);

    revalidatePath(`/documents/${attachment.document_id}`);
    return succeed(id);
  } catch (error) {
    return toFailure(error, 'Could not delete the attachment.');
  }
}

export async function getAttachmentUrlAction(id: string): Promise<DocumentUrlResult> {
  try {
    await requireUser();
    const supabase = await createClient();
    const { data: attachment, error } = await supabase
      .from('document_attachments')
      .select('storage_path, mime_type')
      .eq('id', id)
      .single();
    if (error || !attachment) {
      return { ok: false, error: { message: 'That attachment no longer exists or is not accessible.' } };
    }
    const ttlSeconds = attachment.mime_type.startsWith('application/vnd.openxmlformats-officedocument.')
      ? 600
      : 60;
    const { data, error: urlError } = await supabase.storage
      .from('documents')
      .createSignedUrl(attachment.storage_path, ttlSeconds);
    if (urlError || !data?.signedUrl) {
      return { ok: false, error: { message: 'Could not open the attachment. Please try again.' } };
    }
    return { ok: true, data: { url: data.signedUrl } };
  } catch (error) {
    return {
      ok: false,
      error: { message: error instanceof Error ? error.message : 'Could not open the attachment.' },
    };
  }
}
