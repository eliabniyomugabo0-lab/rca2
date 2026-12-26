import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import type { createAdminClient } from '@/lib/supabase/admin';

type AdminClient = ReturnType<typeof createAdminClient>;

export type DmsStorageBucket = 'documents' | 'signatures';
export type DmsStorageOperationType =
  | 'document_version'
  | 'document_attachment'
  | 'document_template'
  | 'template_copy'
  | 'signature_profile'
  | 'signed_version';
export type DmsStorageOperationState =
  | 'uploading'
  | 'upload_uncertain'
  | 'uploaded'
  | 'upload_failed'
  | 'registered'
  | 'deleting'
  | 'cleanup_failed'
  | 'deleted';

export interface DmsStorageOperation {
  operation_id: string;
  attempt_id: string;
  operation_type: DmsStorageOperationType;
  bucket_id: DmsStorageBucket;
  storage_path: string;
  document_id: string | null;
  state: DmsStorageOperationState;
  metadata?: Record<string, unknown>;
  can_upload?: boolean;
}

function safeStorageFileName(value: unknown): string {
  const name = typeof value === 'string' ? value.split(/[\\/]/).pop() ?? '' : '';
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 180);
  return safe || 'upload.bin';
}

export function generateDmsStoragePath(input: {
  ownerId: string;
  operationId: string;
  attemptId: string;
  operationType: DmsStorageOperationType;
  documentId?: string | null;
  fileName?: unknown;
}): string {
  if (input.operationType === 'signature_profile') {
    return `${input.ownerId}/${input.operationId}/${input.attemptId}.png`;
  }
  const fileName = `${input.attemptId}-${safeStorageFileName(input.fileName)}`;
  if (input.operationType === 'document_template') {
    return `templates/${input.ownerId}/${input.operationId}/${fileName}`;
  }
  if (!input.documentId) {
    throw new Error('A document ID is required to generate this Storage path.');
  }
  return `${input.documentId}/${input.ownerId}/${input.operationId}/${fileName}`;
}

/** True when a PostgREST RPC is absent (migration 00016 not yet applied). */
function isMissingRpc(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return (
    e.code === 'PGRST202' ||
    /schema cache|Could not find the function/i.test(e.message ?? '')
  );
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null;
  if (data && typeof data === 'object') return data as T;
  return null;
}

export async function reserveDmsStorageOperation(
  admin: AdminClient,
  operation: {
    operationId: string;
    ownerId: string;
    operationType: DmsStorageOperationType;
    bucket: DmsStorageBucket;
    fileName?: unknown;
    documentId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<DmsStorageOperation> {
  const attemptId = randomUUID();
  const storagePath = generateDmsStoragePath({
    ownerId: operation.ownerId,
    operationId: operation.operationId,
    attemptId,
    operationType: operation.operationType,
    documentId: operation.documentId,
    fileName: operation.fileName,
  });
  const { data, error } = await admin.rpc('reserve_dms_upload_operation', {
    p_operation_id: operation.operationId,
    p_owner_id: operation.ownerId,
    p_attempt_id: attemptId,
    p_operation_type: operation.operationType,
    p_bucket_id: operation.bucket,
    p_storage_path: storagePath,
    p_document_id: operation.documentId ?? null,
    p_metadata: operation.metadata ?? {},
  });
  const row = firstRow<DmsStorageOperation>(data);
  if (error) {
    // TEMPORARY fallback until migration 00016 is applied: without the
    // coordination table there is nowhere to persist state, but the path is
    // deterministic and register re-validates it, so uploads can proceed.
    if (isMissingRpc(error)) {
      return {
        operation_id: operation.operationId,
        attempt_id: attemptId,
        operation_type: operation.operationType,
        bucket_id: operation.bucket,
        storage_path: storagePath,
        document_id: operation.documentId ?? null,
        state: 'uploading',
        metadata: operation.metadata ?? {},
        can_upload: true,
      };
    }
    throw new Error(error.message);
  }
  if (!row) throw new Error('The Storage operation could not be reserved.');
  return row;
}

export async function markDmsStorageOperation(
  admin: AdminClient,
  operationId: string,
  ownerId: string,
  outcome: 'uploaded' | 'uncertain',
  message?: string,
): Promise<DmsStorageOperationState> {
  const { data, error } = await admin.rpc('mark_dms_upload_operation', {
    p_operation_id: operationId,
    p_owner_id: ownerId,
    p_outcome: outcome,
    p_error: message ?? null,
  });
  if (error) {
    // TEMPORARY fallback until migration 00016 is applied (see reserve above).
    if (isMissingRpc(error)) return outcome === 'uploaded' ? 'uploaded' : 'upload_uncertain';
    throw new Error(error.message);
  }
  if (
    data !== 'uploading' &&
    data !== 'upload_uncertain' &&
    data !== 'uploaded' &&
    data !== 'upload_failed' &&
    data !== 'registered' &&
    data !== 'deleting' &&
    data !== 'cleanup_failed' &&
    data !== 'deleted'
  ) {
    throw new Error('The Storage operation state could not be confirmed.');
  }
  return data as DmsStorageOperationState;
}

export async function getDmsStorageOperation(
  admin: AdminClient,
  operationId: string,
  ownerId: string,
): Promise<DmsStorageOperation | null> {
  const { data, error } = await admin.rpc('get_dms_upload_operation', {
    p_operation_id: operationId,
    p_owner_id: ownerId,
  });
  if (error) throw new Error(error.message);
  return firstRow<DmsStorageOperation>(data);
}

export async function confirmDmsStorageUpload(
  admin: AdminClient,
  operationId: string,
  ownerId: string,
): Promise<DmsStorageOperationState> {
  const operation = await getDmsStorageOperation(admin, operationId, ownerId);
  if (!operation) throw new Error('The Storage operation was not found.');
  if (operation.state === 'uploaded' || operation.state === 'registered') return operation.state;
  if (operation.state !== 'uploading' && operation.state !== 'upload_uncertain') {
    throw new Error(`The Storage operation cannot be registered from state ${operation.state}.`);
  }

  const { data: file, error } = await admin.storage
    .from(operation.bucket_id)
    .download(operation.storage_path);
  if (error || !file) {
    throw new Error('The upload is not yet visible in Storage. Retry after the upload settles.');
  }
  return markDmsStorageOperation(admin, operationId, ownerId, 'uploaded');
}

export async function claimAndRunDmsStorageCleanup(
  admin: AdminClient,
  operationId: string,
  ownerId: string,
): Promise<{ state: 'removed' | 'referenced' | 'in_progress'; error?: string }> {
  const { data, error: claimError } = await admin.rpc('claim_dms_upload_cleanup', {
    p_operation_id: operationId,
    p_owner_id: ownerId,
  });
  const claim = firstRow<{
    status: string;
    bucket_id: DmsStorageBucket;
    storage_path: string;
    attempt_id: string;
    claim_token: string | null;
    claim_generation: number;
  }>(data);
  if (claimError) return { state: 'in_progress', error: claimError.message };
  if (!claim) return { state: 'in_progress', error: 'Cleanup claim could not be confirmed.' };
  if (claim.status === 'referenced') return { state: 'referenced' };
  if (claim.status === 'removed') return { state: 'removed' };
  if (claim.status === 'in_progress') return { state: 'in_progress' };
  if (claim.status === 'uncertain') {
    return {
      state: 'in_progress',
      error: 'The upload outcome is uncertain; this attempt is quarantined and cannot be safely deleted.',
    };
  }
  if (claim.status !== 'delete' || !claim.claim_token) {
    return { state: 'in_progress', error: 'Cleanup returned an unknown operation state.' };
  }

  const { error: removeError } = await admin.storage
    .from(claim.bucket_id)
    .remove([claim.storage_path]);
  const { data: finishState, error: finishError } = await admin.rpc('finish_dms_upload_cleanup', {
    p_operation_id: operationId,
    p_owner_id: ownerId,
    p_claim_token: claim.claim_token,
    p_claim_generation: claim.claim_generation,
    p_error: removeError?.message ?? null,
  });
  if (removeError) return { state: 'in_progress', error: removeError.message };
  if (finishError || finishState !== 'deleted') {
    return {
      state: 'in_progress',
      error: finishError?.message ?? 'Storage removal completed, but cleanup finalization must be retried.',
    };
  }
  return { state: 'removed' };
}

export function fingerprintRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
