export type UploadRetryStage = 'upload' | 'register' | 'draft';

export interface UploadActionResult {
  ok: boolean;
  data?: {
    id?: string;
    operationId?: string;
    attemptId?: string;
    storagePath?: string;
    documentId?: string;
    state?:
      | 'removed'
      | 'referenced'
      | 'in_progress'
      | 'uploading'
      | 'upload_uncertain'
      | 'uploaded'
      | 'upload_failed'
      | 'registered'
      | 'deleting'
      | 'cleanup_failed'
      | 'deleted';
    canUpload?: boolean;
    warning?: string;
  };
  error?: { message?: string };
}

export interface UploadSession {
  operationId: string;
  documentId: string;
  storagePath: string;
  retryAt: Exclude<UploadRetryStage, 'draft'>;
  attemptId?: string;
  nextAttemptRequired?: boolean;
  retiredOperationIds?: string[];
}

export type UploadRecoveryResult =
  | ({ ok: true; warning?: string } & UploadSession)
  | ({
      ok: false;
      message: string;
      retryAt: UploadRetryStage;
      newAttemptRequired?: boolean;
    } & Partial<Omit<UploadSession, 'retryAt'>>);

type UploadOutcome = 'uploaded' | 'uncertain';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function tryRegistration(
  register: () => Promise<UploadActionResult>,
): Promise<{ result: UploadActionResult; uncertain: boolean }> {
  try {
    return { result: await register(), uncertain: false };
  } catch (error) {
    return {
      result: { ok: false, error: { message: errorMessage(error, 'Registration response was interrupted.') } },
      uncertain: true,
    };
  }
}

async function tryCleanup(
  cleanup: () => Promise<UploadActionResult>,
): Promise<UploadActionResult> {
  try {
    return await cleanup();
  } catch (error) {
    return {
      ok: false,
      error: { message: errorMessage(error, 'Cleanup response was interrupted.') },
    };
  }
}

function registered(
  result: UploadActionResult,
  session: UploadSession,
): UploadRecoveryResult | null {
  return result.ok
    ? {
        ok: true,
        ...session,
        ...(result.data?.warning ? { warning: result.data.warning } : {}),
      }
    : null;
}

function failed(
  session: UploadSession,
  retryAt: UploadRetryStage,
  message: string,
  newAttemptRequired = false,
): UploadRecoveryResult {
  return {
    ok: false,
    ...session,
    retryAt,
    message,
    ...(newAttemptRequired ? { newAttemptRequired: true } : {}),
  };
}

function newUploadAttempt(session: UploadSession): UploadSession {
  return {
    ...session,
    operationId: crypto.randomUUID(),
    attemptId: undefined,
    storagePath: '',
    retryAt: 'upload',
    nextAttemptRequired: false,
    retiredOperationIds: [
      ...(session.retiredOperationIds ?? []),
      session.operationId,
    ],
  };
}

export async function runUploadRecovery(params: {
  session: UploadSession;
  resumeAt?: UploadSession['retryAt'];
  prepareUpload: (session: UploadSession) => Promise<UploadActionResult>;
  upload: (session: UploadSession) => Promise<{ error: { message: string } | null }>;
  markUpload: (
    session: UploadSession,
    outcome: UploadOutcome,
    message?: string,
  ) => Promise<UploadActionResult>;
  register: (session: UploadSession) => Promise<UploadActionResult>;
  cleanup: (session: UploadSession) => Promise<UploadActionResult>;
}): Promise<UploadRecoveryResult> {
  const shouldStartNewAttempt = params.session.nextAttemptRequired === true;
  let activeSession = shouldStartNewAttempt
    ? newUploadAttempt(params.session)
    : params.session;
  const resumeAt = shouldStartNewAttempt ? 'upload' : params.resumeAt ?? 'upload';

  const reconcile = async (): Promise<
    | { action: 'continue' }
    | { action: 'stop'; result: UploadRecoveryResult }
  > => {
    const registration = await tryRegistration(() => params.register(activeSession));
    const success = registered(registration.result, activeSession);
    if (success) return { action: 'stop', result: success };
    if (registration.uncertain) {
      return {
        action: 'stop',
        result: failed(
          activeSession,
          'register',
          registration.result.error?.message ?? 'Could not confirm registration. Retry to check its status.',
        ),
      };
    }

    const cleanupResult = await tryCleanup(() => params.cleanup(activeSession));
    if (cleanupResult.data?.state === 'in_progress') {
      return { action: 'continue' };
    }
    if (!cleanupResult.ok || !cleanupResult.data?.state) {
      return {
        action: 'stop',
        result: failed(
          activeSession,
          'register',
          `${registration.result.error?.message ?? 'Registration failed.'} Safe cleanup could not be confirmed: ${cleanupResult.error?.message ?? 'unknown cleanup error'}`,
        ),
      };
    }

    if (cleanupResult.data.state === 'referenced') {
      const retry = await tryRegistration(() => params.register(activeSession));
      const retrySuccess = registered(retry.result, activeSession);
      if (retrySuccess) return { action: 'stop', result: retrySuccess };
      return {
        action: 'stop',
        result: failed(
          activeSession,
          'register',
          retry.result.error?.message ??
            'The uploaded file is already referenced. Retry registration; the file was not removed.',
        ),
      };
    }

    if (cleanupResult.data.state === 'removed') {
      activeSession = newUploadAttempt(activeSession);
      return {
        action: 'continue',
      };
    }
    return { action: 'continue' };
  };

  if (resumeAt === 'register') {
    const reconciled = await reconcile();
    if (reconciled.action === 'stop') return reconciled.result;
  }

  let reservation: UploadActionResult;
  try {
    reservation = await params.prepareUpload(activeSession);
  } catch (error) {
    return failed(activeSession, 'upload', errorMessage(error, 'Could not reserve the Storage upload.'));
  }
  if (!reservation.ok) {
    return failed(
      activeSession,
      'upload',
      reservation.error?.message ?? 'Could not reserve the Storage upload.',
    );
  }

  activeSession = {
    ...activeSession,
    operationId: reservation.data?.operationId ?? activeSession.operationId,
    attemptId: reservation.data?.attemptId,
    storagePath: reservation.data?.storagePath ?? activeSession.storagePath,
  };

  if (!reservation.data?.canUpload) {
    if (
      reservation.data?.state === 'uploaded' ||
      reservation.data?.state === 'registered' ||
      reservation.data?.state === 'uploading' ||
      reservation.data?.state === 'upload_uncertain'
    ) {
      const retry = await tryRegistration(() => params.register(activeSession));
      const success = registered(retry.result, activeSession);
      if (success) return success;
      if (reservation.data.state === 'upload_uncertain') {
        return failed(
          activeSession,
          'upload',
          'The previous upload outcome is uncertain and has been quarantined. A new retry will use a different Storage path; the old attempt remains available for reconciliation.',
          true,
        );
      }
      return failed(
        activeSession,
        'register',
        retry.result.error?.message ?? 'The upload is still being reconciled. Retry safely.',
      );
    }
    if (
      reservation.data?.state === 'upload_failed' ||
      reservation.data?.state === 'deleted' ||
      reservation.data?.state === 'cleanup_failed' ||
      reservation.data?.state === 'deleting'
    ) {
      return failed(
        activeSession,
        'upload',
        'The previous upload attempt is terminal or being cleaned up. Retry using a new Storage path.',
        true,
      );
    }
    return failed(
      activeSession,
      'upload',
      'This upload operation is already in progress. Retry after the current attempt settles.',
    );
  }

  let uploadError: string | null = null;
  let uploadResponseUncertain = false;
  try {
    const uploadResult = await params.upload(activeSession);
    uploadError = uploadResult.error?.message ?? null;
  } catch (error) {
    uploadError = errorMessage(error, 'Storage upload response was interrupted.');
    uploadResponseUncertain = true;
  }

  if (uploadError) {
    const marked = await tryRegistration(() =>
      params.markUpload(activeSession, 'uncertain', uploadError ?? undefined),
    );
    return failed(
      activeSession,
      'register',
      uploadResponseUncertain
        ? `Storage upload response was interrupted: ${uploadError}. The attempt is quarantined without cleanup; retry to reconcile before taking further action.`
        : `Storage returned an error: ${uploadError}. The attempt is quarantined because the remote outcome cannot be proven; retry to reconcile it safely.`,
      !marked.result.ok,
    );
  }

  const marked = await tryRegistration(() => params.markUpload(activeSession, 'uploaded'));
  if (!marked.result.ok) {
    return failed(
      activeSession,
      'register',
      `The file uploaded, but the operation state could not be confirmed: ${marked.result.error?.message ?? 'unknown error'}`,
    );
  }

  const registration = await tryRegistration(() => params.register(activeSession));
  const success = registered(registration.result, activeSession);
  if (success) return success;
  if (registration.uncertain) {
    return failed(
      activeSession,
      'register',
      registration.result.error?.message ?? 'Could not confirm registration. Retry to check its status.',
    );
  }

  const cleanupResult = await tryCleanup(() => params.cleanup(activeSession));
  if (!cleanupResult.ok || cleanupResult.data?.state === 'in_progress' || !cleanupResult.data?.state) {
    return failed(
      activeSession,
      'register',
      `${registration.result.error?.message ?? 'Registration failed.'} Safe cleanup could not be confirmed: ${cleanupResult.error?.message ?? 'unknown cleanup error'}`,
    );
  }
  if (cleanupResult.data.state === 'referenced') {
    const retry = await tryRegistration(() => params.register(activeSession));
    const retrySuccess = registered(retry.result, activeSession);
    if (retrySuccess) return retrySuccess;
    return failed(
      activeSession,
      'register',
      retry.result.error?.message ??
        'The uploaded file is already referenced. Retry registration; the file was not removed.',
    );
  }

  return failed(
    activeSession,
    'upload',
    `${registration.result.error?.message ?? 'Registration failed.'} The unregistered file was removed; retry to upload it using a new Storage path.`,
    true,
  );
}

export async function runDmsUploadWithDraft(params: {
  pending?: UploadSession;
  operationId: string;
  createDraft: (operationId: string) => Promise<UploadActionResult>;
  prepareUpload: (session: UploadSession) => Promise<UploadActionResult>;
  upload: (session: UploadSession) => Promise<{ error: { message: string } | null }>;
  markUpload: (
    operationId: string,
    outcome: UploadOutcome,
    message?: string,
  ) => Promise<UploadActionResult>;
  register: (session: UploadSession) => Promise<UploadActionResult>;
  cleanup: (session: UploadSession) => Promise<UploadActionResult>;
  createUploadOperationId?: () => string;
}): Promise<UploadRecoveryResult> {
  let session = params.pending;
  if (!session) {
    let draft: UploadActionResult;
    try {
      draft = await params.createDraft(params.operationId);
    } catch (error) {
      return {
        ok: false,
        retryAt: 'draft',
        message: errorMessage(error, 'Could not create the document draft.'),
      };
    }
    if (!draft.ok || !draft.data?.id) {
      return {
        ok: false,
        retryAt: 'draft',
        message: draft.error?.message ?? 'Could not create the document draft.',
      };
    }
    session = {
      operationId: (params.createUploadOperationId ?? (() => crypto.randomUUID()))(),
      documentId: draft.data.id,
      storagePath: '',
      retryAt: 'upload',
    };
  }

  return runUploadRecovery({
    session,
    resumeAt: params.pending?.retryAt,
    prepareUpload: params.prepareUpload,
    upload: params.upload,
    markUpload: (activeSession, outcome, message) =>
      params.markUpload(activeSession.operationId, outcome, message),
    register: params.register,
    cleanup: params.cleanup,
  });
}
