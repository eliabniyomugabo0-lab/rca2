import {
  runDmsUploadWithDraft,
  runUploadRecovery,
  type UploadActionResult,
} from './upload-recovery';

const ok = (id = 'record-1'): UploadActionResult => ({ ok: true, data: { id } });
const rejected = (message = 'database unavailable'): UploadActionResult => ({
  ok: false,
  error: { message },
});
const removed: UploadActionResult = { ok: true, data: { state: 'removed' } };
const referenced: UploadActionResult = { ok: true, data: { state: 'referenced' } };
const operationId = 'operation-1';
const prepareUpload = async (): Promise<UploadActionResult> => ({
  ok: true,
  data: { canUpload: true, state: 'uploading' },
});
const markUpload = async (): Promise<UploadActionResult> => ({
  ok: true,
  data: { state: 'uploaded' },
});

describe('DMS upload recovery', () => {
  it('does not upload when draft creation fails', async () => {
    const upload = jest.fn();
    const result = await runDmsUploadWithDraft({
      operationId,
      createDraft: async () => rejected('draft failed'),
      prepareUpload,
      upload,
      markUpload,
      register: async () => ok(),
      cleanup: async () => removed,
    });

    expect(result).toMatchObject({ ok: false, retryAt: 'draft', message: 'draft failed' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('reuses the same durable draft operation after a lost creation response', async () => {
    const seenIds: string[] = [];
    const firstUpload = jest.fn();
    const first = await runDmsUploadWithDraft({
      operationId,
      createDraft: async (id) => {
        seenIds.push(id);
        throw new Error('response lost');
      },
      prepareUpload,
      upload: firstUpload,
      markUpload,
      register: async () => ok(),
      cleanup: async () => removed,
    });
    const second = await runDmsUploadWithDraft({
      operationId,
      createDraft: async (id) => {
        seenIds.push(id);
        return ok('doc-1');
      },
      createUploadOperationId: () => 'upload-operation-1',
      prepareUpload,
      upload: async () => ({ error: null }),
      markUpload,
      register: async () => ok('version-1'),
      cleanup: async () => removed,
    });

    expect(first).toMatchObject({ ok: false, retryAt: 'draft' });
    expect(second).toMatchObject({ ok: true, documentId: 'doc-1' });
    expect(seenIds).toEqual([operationId, operationId]);
    expect(firstUpload).not.toHaveBeenCalled();
  });

  it('quarantines an upload failure without deleting an object with uncertain remote outcome', async () => {
    const cleanup = jest.fn(async () => removed);
    const result = await runDmsUploadWithDraft({
      operationId,
      createDraft: async () => ok('doc-1'),
      createUploadOperationId: () => 'upload-operation-1',
      prepareUpload,
      upload: async () => ({ error: { message: 'Storage unavailable' } }),
      markUpload,
      register: async () => ok(),
      cleanup,
    });

    expect(result).toMatchObject({ ok: false, documentId: 'doc-1', retryAt: 'register' });
    expect(cleanup).not.toHaveBeenCalled();
    expect(!result.ok && result.message).toContain('quarantined');
  });

  it('does not clean up after an interrupted upload response that may still be completing', async () => {
    const cleanup = jest.fn(async () => removed);
    const mark = jest.fn(markUpload);
    const result = await runUploadRecovery({
      session: { operationId, documentId: 'doc-1', storagePath: 'doc-1/file-1.pdf', retryAt: 'upload' },
      prepareUpload,
      upload: async () => {
        throw new Error('connection lost');
      },
      markUpload: mark,
      register: async () => rejected('file not visible'),
      cleanup,
    });

    expect(result).toMatchObject({ ok: false, retryAt: 'register' });
    expect(mark).toHaveBeenCalledWith(expect.anything(), 'uncertain', 'connection lost');
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('cleans the exact unregistered upload after version registration fails', async () => {
    const cleanup = jest.fn(async () => removed);
    const result = await runDmsUploadWithDraft({
      operationId,
      createDraft: async () => ok('doc-1'),
      createUploadOperationId: () => 'upload-operation-1',
      prepareUpload,
      upload: async () => ({ error: null }),
      markUpload,
      register: async () => rejected(),
      cleanup,
    });

    expect(result).toMatchObject({ ok: false, documentId: 'doc-1', retryAt: 'upload' });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('keeps a referenced object and retries registration instead of deleting it', async () => {
    const register = jest.fn().mockResolvedValueOnce(rejected()).mockResolvedValueOnce(ok('version-1'));
    const cleanup = jest.fn(async () => referenced);
    const result = await runDmsUploadWithDraft({
      operationId,
      createDraft: async () => ok('doc-1'),
      createUploadOperationId: () => 'upload-operation-1',
      prepareUpload,
      upload: async () => ({ error: null }),
      markUpload,
      register,
      cleanup,
    });

    expect(result).toMatchObject({ ok: true, documentId: 'doc-1' });
    expect(register).toHaveBeenCalledTimes(2);
  });

  it('does not upload a second time when retrying registration for a pending file', async () => {
    const upload = jest.fn(async () => ({ error: null }));
    const result = await runUploadRecovery({
      session: { operationId, documentId: 'doc-1', storagePath: 'doc-1/file-1.pdf', retryAt: 'register' },
      resumeAt: 'register',
      prepareUpload,
      upload,
      markUpload,
      register: async () => ok('version-1'),
      cleanup: async () => removed,
    });

    expect(result.ok).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });

  it('does not upload while an operation is already in progress', async () => {
    const upload = jest.fn(async () => ({ error: null }));
    const result = await runUploadRecovery({
      session: { operationId, documentId: 'doc-1', storagePath: 'doc-1/file-1.pdf', retryAt: 'upload' },
      prepareUpload: async () => ({
        ok: true,
        data: { canUpload: false, state: 'uploading' },
      }),
      upload,
      markUpload,
      register: async () => rejected('file is not visible yet'),
      cleanup: async () => removed,
    });

    expect(result).toMatchObject({ ok: false, retryAt: 'register' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('rotates quarantined attempts to a new operation and Storage path on retry', async () => {
    let reservedOperationId = '';
    const upload = jest.fn(async (session: { operationId: string; storagePath: string }) => {
      expect(session.operationId).not.toBe(operationId);
      expect(session.storagePath).toBe('doc-1/new-attempt/file.pdf');
      return { error: null };
    });
    const result = await runUploadRecovery({
      session: {
        operationId,
        documentId: 'doc-1',
        storagePath: 'doc-1/old-attempt/file.pdf',
        retryAt: 'register',
        nextAttemptRequired: true,
      },
      prepareUpload: async (session) => {
        reservedOperationId = session.operationId;
        return {
          ok: true,
          data: {
            operationId: session.operationId,
            attemptId: 'attempt-2',
            storagePath: 'doc-1/new-attempt/file.pdf',
            canUpload: true,
            state: 'uploading',
          },
        };
      },
      upload,
      markUpload,
      register: async () => ok('version-2'),
      cleanup: async () => removed,
    });

    expect(result).toMatchObject({
      ok: true,
      operationId: reservedOperationId,
      attemptId: 'attempt-2',
      retiredOperationIds: [operationId],
    });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('reconciles a committed registration when the first response was lost', async () => {
    const upload = jest.fn(async () => ({ error: null }));
    const register = jest
      .fn()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(ok('version-1'));
    const session = {
      operationId,
      documentId: 'doc-1',
      storagePath: 'doc-1/file-1.pdf',
      retryAt: 'register' as const,
    };
    const first = await runUploadRecovery({
      session,
      prepareUpload,
      upload,
      markUpload,
      register,
      cleanup: async () => removed,
    });
    const second = await runUploadRecovery({
      session,
      resumeAt: 'register',
      prepareUpload,
      upload,
      markUpload,
      register,
      cleanup: async () => removed,
    });

    expect(first).toMatchObject({ ok: false, retryAt: 'register' });
    expect(second).toMatchObject({ ok: true });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('surfaces cleanup failures for later reconciliation', async () => {
    const result = await runUploadRecovery({
      session: { operationId, documentId: 'doc-1', storagePath: 'doc-1/file-1.pdf', retryAt: 'register' },
      resumeAt: 'register',
      prepareUpload,
      upload: async () => ({ error: null }),
      markUpload,
      register: async () => rejected('registration failed'),
      cleanup: async () => rejected('cleanup failed'),
    });

    expect(result).toMatchObject({ ok: false, retryAt: 'register' });
    expect(!result.ok && result.message).toContain('cleanup failed');
  });

  it('uses the same safe cleanup/retry protocol for signature enrollment', async () => {
    const result = await runUploadRecovery({
      session: { operationId, documentId: 'user-1', storagePath: 'user-1/signature.png', retryAt: 'upload' },
      prepareUpload,
      upload: async () => ({ error: null }),
      markUpload,
      register: async () => rejected('signature registration failed'),
      cleanup: async () => removed,
    });

    expect(result).toMatchObject({ ok: false, retryAt: 'upload' });
    expect(!result.ok && result.message).toContain('signature registration failed');
    expect(!result.ok && result.message).toContain('new Storage path');
  });
});
