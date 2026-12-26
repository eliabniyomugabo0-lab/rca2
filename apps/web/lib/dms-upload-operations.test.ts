jest.mock('server-only', () => ({}), { virtual: true });

import {
  claimAndRunDmsStorageCleanup,
  generateDmsStoragePath,
  type DmsStorageBucket,
} from './dms-upload-operations';

describe('DMS Storage path generation', () => {
  it('binds each upload attempt to its owner and operation without reusing caller paths', () => {
    const path = generateDmsStoragePath({
      ownerId: 'user-1',
      operationId: 'operation-1',
      attemptId: 'attempt-1',
      operationType: 'document_version',
      documentId: 'document-1',
      fileName: '..\\untrusted name.pdf',
    });

    expect(path).toBe('document-1/user-1/operation-1/attempt-1-untrusted_name.pdf');
    expect(
      generateDmsStoragePath({
        ownerId: 'user-1',
        operationId: 'operation-1',
        attemptId: 'attempt-2',
        operationType: 'document_version',
        documentId: 'document-1',
        fileName: 'untrusted name.pdf',
      }),
    ).not.toBe(path);
  });
});

function makeAdmin(
  rpcResults: Array<{ data: unknown; error: { message: string } | null }>,
  removeResult: { error: { message: string } | null },
) {
  const remove = jest.fn().mockResolvedValue(removeResult);
  const from = jest.fn((_bucket: DmsStorageBucket) => ({ remove }));
  const rpc = jest.fn().mockImplementation(async () => rpcResults.shift());
  return {
    admin: { rpc, storage: { from } } as unknown as Parameters<
      typeof claimAndRunDmsStorageCleanup
    >[0],
    rpc,
    from,
    remove,
  };
}

describe('DMS Storage cleanup coordination', () => {
  it('does not remove an object the database reports as referenced', async () => {
    const { admin, rpc, remove } = makeAdmin(
      [{ data: [{ status: 'referenced' }], error: null }],
      { error: null },
    );

    await expect(claimAndRunDmsStorageCleanup(admin, 'op-1', 'user-1')).resolves.toEqual({
      state: 'referenced',
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes only the exact path returned by the database cleanup claim', async () => {
    const { admin, rpc, from, remove } = makeAdmin(
      [
        {
          data: [{
            status: 'delete',
            bucket_id: 'documents',
            storage_path: 'doc-1/user-1/op-1/attempt-1-file.pdf',
            attempt_id: 'attempt-1',
            claim_token: 'claim-token',
            claim_generation: 3,
          }],
          error: null,
        },
        { data: 'deleted', error: null },
      ],
      { error: null },
    );

    await expect(claimAndRunDmsStorageCleanup(admin, 'op-1', 'user-1')).resolves.toEqual({
      state: 'removed',
    });
    expect(from).toHaveBeenCalledWith('documents');
    expect(remove).toHaveBeenCalledWith(['doc-1/user-1/op-1/attempt-1-file.pdf']);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      'finish_dms_upload_cleanup',
      expect.objectContaining({
        p_operation_id: 'op-1',
        p_owner_id: 'user-1',
        p_claim_token: 'claim-token',
        p_claim_generation: 3,
        p_error: null,
      }),
    );
  });

  it('records a failed Storage removal and surfaces cleanup as recoverable', async () => {
    const { admin, rpc, remove } = makeAdmin(
      [
        {
          data: [{
            status: 'delete',
            bucket_id: 'signatures',
            storage_path: 'user-1/op-1/attempt-1.png',
            attempt_id: 'attempt-1',
            claim_token: 'claim-token',
            claim_generation: 4,
          }],
          error: null,
        },
        { data: 'cleanup_failed', error: null },
      ],
      { error: { message: 'Storage unavailable' } },
    );

    await expect(claimAndRunDmsStorageCleanup(admin, 'op-1', 'user-1')).resolves.toEqual({
      state: 'in_progress',
      error: 'Storage unavailable',
    });
    expect(remove).toHaveBeenCalledWith(['user-1/op-1/attempt-1.png']);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      'finish_dms_upload_cleanup',
      expect.objectContaining({
        p_claim_token: 'claim-token',
        p_claim_generation: 4,
        p_error: 'Storage unavailable',
      }),
    );
  });

  it('does not touch Storage while another upload or cleanup owns the operation', async () => {
    const { admin, remove } = makeAdmin(
      [{ data: [{ status: 'in_progress' }], error: null }],
      { error: null },
    );

    await expect(claimAndRunDmsStorageCleanup(admin, 'op-1', 'user-1')).resolves.toEqual({
      state: 'in_progress',
    });
    expect(remove).not.toHaveBeenCalled();
  });

  it('refuses a deletion claim without its fencing token', async () => {
    const { admin, remove } = makeAdmin(
      [{
        data: [{
          status: 'delete',
          bucket_id: 'documents',
          storage_path: 'doc-1/user-1/op-1/attempt-1-file.pdf',
          attempt_id: 'attempt-1',
          claim_token: null,
          claim_generation: 5,
        }],
        error: null,
      }],
      { error: null },
    );

    await expect(claimAndRunDmsStorageCleanup(admin, 'op-1', 'user-1')).resolves.toMatchObject({
      state: 'in_progress',
    });
    expect(remove).not.toHaveBeenCalled();
  });
});
