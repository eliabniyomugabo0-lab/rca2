jest.mock('server-only', () => ({}), { virtual: true });
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/auth', () => ({
  requireUser: jest.fn(),
  requirePermission: jest.fn(),
  hasPermission: jest.fn(),
}));
jest.mock('@/lib/supabase/admin', () => ({
  createAdminClient: jest.fn(),
}));
jest.mock('@/lib/supabase/server', () => ({
  createClient: jest.fn(),
}));

import {
  cleanupUnregisteredSignatureUploadAction,
  createDocumentAction,
  registerSignatureProfileAction,
} from './actions';
import { requirePermission, requireUser } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';

const userId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';
const attemptId = '33333333-3333-4333-8333-333333333333';
const storagePath = `${userId}/${operationId}/${attemptId}.png`;

function makeAdmin(options?: {
  profileRows?: Array<{ data: unknown; error: unknown }>;
  insertResult?: { data: unknown; error: unknown };
  operation?: unknown;
}) {
  const maybeSingle = jest.fn();
  const profileResults = options?.profileRows ?? [
    { data: null, error: null },
    { data: null, error: null },
  ];
  profileResults.forEach((result) => maybeSingle.mockResolvedValueOnce(result));
  const insertSingle = jest
    .fn()
    .mockResolvedValue(options?.insertResult ?? { data: { id: 'profile-new' }, error: null });
  type ChainQuery = {
    select: jest.Mock;
    eq: jest.Mock;
    maybeSingle: jest.Mock;
    insert: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
    single: jest.Mock;
  };
  const insertQuery = {} as ChainQuery;
  insertQuery.select = jest.fn(() => insertQuery);
  insertQuery.single = insertSingle;
  const query = {} as ChainQuery;
  query.select = jest.fn(() => query);
  query.eq = jest.fn(() => query);
  query.maybeSingle = maybeSingle;
  query.insert = jest.fn(() => insertQuery);
  query.update = jest.fn(() => query);
  query.delete = jest.fn(() => query);
  query.single = jest.fn();
  const from = jest.fn(() => query);
  const rpc = jest.fn(async (name: string) => {
    if (name === 'get_dms_upload_operation') {
      return {
        data: options?.operation === undefined
          ? [{
              operation_id: operationId,
              attempt_id: attemptId,
              operation_type: 'signature_profile',
              bucket_id: 'signatures',
              storage_path: storagePath,
              document_id: null,
              state: 'uploaded',
              metadata: {
                displayName: 'RCA Staff',
                officialPosition: 'Secretary',
                departmentId: null,
                fileName: 'signature.png',
                mimeType: 'image/png',
                fileSizeBytes: 9,
              },
            }]
          : options.operation,
        error: null,
      };
    }
    return { data: null, error: null };
  });
  const remove = jest.fn(async () => ({ error: null }));
  const download = jest.fn(async () => ({ data: new Blob(['signature']), error: null }));
  const storageFrom = jest.fn(() => ({ download, remove }));
  return {
    admin: {
      from,
      rpc,
      storage: { from: storageFrom },
    } as unknown as ReturnType<typeof createAdminClient>,
    from,
    rpc,
    remove,
    download,
    query,
    insertQuery,
  };
}

describe('signature enrollment action', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (requireUser as jest.Mock).mockResolvedValue({
      id: userId,
      profile: { role: 'staff', department_id: null },
    });
  });

  it('reuses the same creation operation after a lost draft response', async () => {
    const rpc = jest
      .fn()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce({
        data: '33333333-3333-4333-8333-333333333333',
        error: null,
      });
    const query = Promise.resolve({ data: [] as unknown[], error: null }) as Promise<{
      data: unknown[];
      error: null;
    }> & { select: jest.Mock; eq: jest.Mock };
    query.select = jest.fn(() => query);
    query.eq = jest.fn(() => query);
    const admin = {
      rpc,
      from: jest.fn(() => query),
    } as unknown as ReturnType<typeof createAdminClient>;
    (createAdminClient as jest.Mock).mockReturnValue(admin);
    (requirePermission as jest.Mock).mockResolvedValue({
      id: userId,
      profile: { role: 'staff', department_id: null },
    });
    const input = {
      title: 'Meeting minutes',
      categoryId: '44444444-4444-4444-8444-444444444444',
      source: 'internal',
      departmentId: '',
      profileId: '',
    };

    const first = await createDocumentAction(input, operationId);
    const retried = await createDocumentAction(input, operationId);

    expect(first).toMatchObject({ ok: false });
    expect(retried).toMatchObject({
      ok: true,
      data: { id: '33333333-3333-4333-8333-333333333333' },
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0][1]).toEqual(rpc.mock.calls[1][1]);
  });

  it('does not create a draft when the caller lacks document-create permission', async () => {
    const rpc = jest.fn();
    const admin = {
      rpc,
      from: jest.fn(),
    } as unknown as ReturnType<typeof createAdminClient>;
    (createAdminClient as jest.Mock).mockReturnValue(admin);
    (requirePermission as jest.Mock).mockRejectedValue(new Error('permission denied'));

    const result = await createDocumentAction(
      {
        title: 'Meeting minutes',
        categoryId: '44444444-4444-4444-8444-444444444444',
        source: 'internal',
        departmentId: '',
        profileId: '',
      },
      operationId,
    );

    expect(result).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('adds a new version without deleting or mutating the prior profile that has signing evidence', async () => {
    const { admin, from, query } = makeAdmin();
    (createAdminClient as jest.Mock).mockReturnValue(admin);

    const result = await registerSignatureProfileAction(
      {
        displayName: 'RCA Staff',
        officialPosition: 'Secretary',
        departmentId: '',
        signaturePath: storagePath,
        fileName: 'signature.png',
        mimeType: 'image/png',
        fileSizeBytes: 9,
      },
      operationId,
    );

    expect(result).toMatchObject({ ok: true, data: { id: 'profile-new' } });
    expect(from).toHaveBeenCalledWith('staff_signature_profiles');
    expect(query.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        profile_id: userId,
        signature_path: storagePath,
        verification_status: 'pending',
        is_active: false,
      }),
    );
    expect(query.delete).not.toHaveBeenCalled();
    expect(query.update).not.toHaveBeenCalled();
  });

  it('keeps the prior profile unchanged when new-profile registration fails', async () => {
    const { admin, query } = makeAdmin({
      profileRows: [
        { data: null, error: null },
        { data: null, error: null },
        { data: null, error: null },
      ],
      insertResult: { data: null, error: { message: 'database unavailable' } },
    });
    (createAdminClient as jest.Mock).mockReturnValue(admin);

    const result = await registerSignatureProfileAction(
      {
        displayName: 'RCA Staff',
        officialPosition: 'Secretary',
        departmentId: '',
        signaturePath: storagePath,
        fileName: 'signature.png',
        mimeType: 'image/png',
        fileSizeBytes: 9,
      },
      operationId,
    );

    expect(result).toMatchObject({ ok: false });
    expect(query.delete).not.toHaveBeenCalled();
    expect(query.update).not.toHaveBeenCalled();
  });

  it('rejects retrying an existing path with changed signature metadata', async () => {
    const { admin, query } = makeAdmin({
      profileRows: [
        {
          data: {
            id: 'profile-old',
            profile_id: userId,
            display_name: 'Old Name',
            official_position: 'Secretary',
            department_id: null,
            mime_type: 'image/png',
            file_size_bytes: 9,
          },
          error: null,
        },
      ],
    });
    (createAdminClient as jest.Mock).mockReturnValue(admin);

    const result = await registerSignatureProfileAction(
      {
        displayName: 'Changed Name',
        officialPosition: 'Secretary',
        departmentId: '',
        signaturePath: storagePath,
        fileName: 'signature.png',
        mimeType: 'image/png',
        fileSizeBytes: 9,
      },
      operationId,
    );

    expect(result).toMatchObject({ ok: false });
    expect(query.insert).not.toHaveBeenCalled();
  });

  it('does not remove Storage when a caller cannot claim another operation', async () => {
    const { admin, remove } = makeAdmin({ operation: null });
    (createAdminClient as jest.Mock).mockReturnValue(admin);

    const result = await cleanupUnregisteredSignatureUploadAction(operationId);

    expect(result).toMatchObject({ ok: false });
    expect(remove).not.toHaveBeenCalled();
  });
});
