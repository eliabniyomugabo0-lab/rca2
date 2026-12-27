'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { Input, Select } from '@/components/ui/input';
import { createClient } from '@/lib/supabase/client';
import { runUploadRecovery, type UploadSession } from '@/lib/upload-recovery';
import { fileFingerprint } from '@/lib/upload-operation-persistence';
import { signatureProfileSchema, type SignatureProfileInput } from '@rca/validation';
import {
  beginDmsStorageUploadAction,
  cleanupUnregisteredSignatureUploadAction,
  markDmsStorageUploadAction,
  registerSignatureProfileAction,
} from '../../documents/actions';

/**
 * Client-side enrolment schema. The full signatureProfileSchema also requires
 * signaturePath/fileName, but those are derived from the upload operation at
 * register time (server re-validates with the full schema) — requiring them
 * here made submit fail validation silently on hidden fields.
 */
const enrolmentFormSchema = signatureProfileSchema.pick({
  displayName: true,
  officialPosition: true,
  departmentId: true,
  mimeType: true,
  fileSizeBytes: true,
});
type EnrolmentFormValues = z.infer<typeof enrolmentFormSchema>;

export function SignatureEnrolForm({
  userId,
  defaultDisplayName,
  defaultPosition,
  departments,
}: {
  userId: string;
  defaultDisplayName: string;
  defaultPosition: string;
  departments: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [pendingUpload, setPendingUpload] = useState<
    (UploadSession & { file?: File; fileFingerprint: string; values: EnrolmentFormValues }) | null
  >(null);
  const recoveryKey = `rca:dms:signature:${userId}`;

  const form = useForm<EnrolmentFormValues>({
    resolver: zodResolver(enrolmentFormSchema),
    defaultValues: {
      displayName: defaultDisplayName,
      officialPosition: defaultPosition,
      departmentId: '',
      mimeType: 'image/png',
      fileSizeBytes: 1,
    },
  });

  useEffect(() => {
    const raw = window.localStorage.getItem(recoveryKey);
    if (!raw) return;
    try {
      const saved = JSON.parse(raw) as UploadSession & {
        fileFingerprint: string;
        values: EnrolmentFormValues;
      };
      setPendingUpload(saved);
      form.reset(saved.values);
    } catch {
      window.localStorage.removeItem(recoveryKey);
    }
  }, [form, recoveryKey]);

  const onSubmit = async (values: EnrolmentFormValues) => {
    setServerError(null);
    setWarning(null);
    const pendingSession = pendingUpload?.nextAttemptRequired
      ? {
          ...pendingUpload,
          operationId: crypto.randomUUID(),
          attemptId: undefined,
          storagePath: '',
          retryAt: 'upload' as const,
          nextAttemptRequired: false,
          retiredOperationIds: [
            ...(pendingUpload.retiredOperationIds ?? []),
            pendingUpload.operationId,
          ],
        }
      : pendingUpload;
    const selectedFile = pendingSession?.file ?? file;
    if (!selectedFile) {
      setServerError('Choose a PNG image of your signature (up to 2 MB).');
      return;
    }
    if (selectedFile.type !== 'image/png') {
      setServerError('Signature image must be a PNG file.');
      return;
    }
    if (selectedFile.size > 2 * 1024 * 1024) {
      setServerError('Signature image must be 2 MB or smaller.');
      return;
    }
    const selectedFingerprint = fileFingerprint(selectedFile);
    if (pendingSession && pendingSession.fileFingerprint !== selectedFingerprint) {
      setServerError('Select the same image used for the interrupted enrollment before retrying.');
      return;
    }

    const session: UploadSession = pendingSession ?? {
      documentId: userId,
      operationId: crypto.randomUUID(),
      storagePath: '',
      retryAt: 'upload',
    };
    const persistedSession = {
      ...session,
      fileFingerprint: selectedFingerprint,
      values,
    };
    window.localStorage.setItem(recoveryKey, JSON.stringify(persistedSession));
    setPendingUpload({ ...persistedSession, file: selectedFile });
    let result: Awaited<ReturnType<typeof runUploadRecovery>>;
    try {
      result = await runUploadRecovery({
      session,
      resumeAt: pendingSession?.retryAt,
      prepareUpload: async (currentSession) => {
        const currentPending = {
          ...currentSession,
          fileFingerprint: selectedFingerprint,
          values,
        };
        window.localStorage.setItem(recoveryKey, JSON.stringify(currentPending));
        setPendingUpload({ ...currentPending, file: selectedFile });
        const reserved = await beginDmsStorageUploadAction({
          operationId: currentSession.operationId,
          operationType: 'signature_profile',
          bucket: 'signatures',
          metadata: {
            displayName: values.displayName,
            officialPosition: values.officialPosition,
            departmentId: values.departmentId || null,
            fileName: selectedFile.name,
            mimeType: 'image/png',
            fileSizeBytes: selectedFile.size,
          },
        });
        if (reserved.ok && reserved.data?.storagePath) {
          const resolved = {
            ...currentSession,
            attemptId: reserved.data.attemptId,
            storagePath: reserved.data.storagePath,
          };
          window.localStorage.setItem(
            recoveryKey,
            JSON.stringify({
              ...resolved,
              fileFingerprint: selectedFingerprint,
              values,
            }),
          );
          setPendingUpload({
            ...resolved,
            file: selectedFile,
            fileFingerprint: selectedFingerprint,
            values,
          });
        }
        return reserved;
      },
      upload: async (currentSession) => {
        const supabase = createClient();
        const { error: uploadError } = await supabase.storage
          .from('signatures')
          .upload(currentSession.storagePath, selectedFile, { contentType: 'image/png' });
        return { error: uploadError };
      },
      markUpload: (currentSession, outcome, message) =>
        markDmsStorageUploadAction(currentSession.operationId, outcome, message),
      register: (currentSession) =>
        registerSignatureProfileAction({
          ...values,
          signaturePath: currentSession.storagePath,
          fileName: selectedFile.name,
          mimeType: 'image/png',
          fileSizeBytes: selectedFile.size,
        }, currentSession.operationId),
      cleanup: (currentSession) =>
        cleanupUnregisteredSignatureUploadAction(currentSession.operationId),
      });
    } catch (error) {
      // Never fail silently: surface the failure (pending session is already
      // persisted above, so retry/cleanup remain available).
      setServerError(error instanceof Error ? error.message : 'Signature enrollment failed. Please try again.');
      return;
    }
    if (!result.ok) {
      setPendingUpload({
        ...session,
        operationId: result.operationId ?? session.operationId,
        storagePath: result.storagePath ?? session.storagePath,
        retryAt: result.retryAt === 'register' ? 'register' : 'upload',
        attemptId: result.attemptId,
        nextAttemptRequired: result.newAttemptRequired,
        retiredOperationIds: result.retiredOperationIds,
        file: selectedFile,
        fileFingerprint: selectedFingerprint,
        values,
      });
      window.localStorage.setItem(
        recoveryKey,
        JSON.stringify({
          ...session,
          operationId: result.operationId ?? session.operationId,
          storagePath: result.storagePath ?? session.storagePath,
          retryAt: result.retryAt === 'register' ? 'register' : 'upload',
          attemptId: result.attemptId,
          nextAttemptRequired: result.newAttemptRequired,
          retiredOperationIds: result.retiredOperationIds,
          fileFingerprint: selectedFingerprint,
          values,
        }),
      );
      setServerError(result.message);
      return;
    }
    setDone(true);
    setPendingUpload(null);
    window.localStorage.removeItem(recoveryKey);
    setFile(null);
    setWarning(result.warning ?? null);
    form.reset(values);
    router.refresh();
  };

  const retryCleanup = async () => {
    if (!pendingUpload) return;
    setServerError(null);
    try {
      const result = await cleanupUnregisteredSignatureUploadAction(
        pendingUpload.operationId,
      );
      if (!result.ok || result.data?.state === 'in_progress') {
        setServerError(result.error?.message ?? 'Cleanup is still in progress. Retry safely later.');
        return;
      }
      setServerError(
        result.data?.state === 'referenced'
          ? 'This signature image is already registered and was retained. Retry enrollment to reconcile it.'
          : 'The unregistered signature image was removed safely. Retry to upload it to a new Storage path.',
      );
      if (result.data?.state === 'removed') {
        const nextPending = { ...pendingUpload, nextAttemptRequired: true };
        setPendingUpload(nextPending);
        window.localStorage.setItem(recoveryKey, JSON.stringify(nextPending));
      }
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Cleanup could not be confirmed.');
    }
  };

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-4">
      {serverError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{serverError}</span>
        </div>
      )}
      {done && (
        <p role="status" className="flex items-start gap-2 rounded-md border border-border bg-cricket-50 px-3 py-2 text-sm text-cricket-700 dark:bg-cricket-950 dark:text-cricket-300">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>Signature submitted for verification. An administrator must verify it before you can sign.</span>
        </p>
      )}
      {warning && <p role="alert" className="rounded-md border border-warning-border bg-warning-bg px-3 py-2 text-sm text-warning">{warning}</p>}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="sigDisplayName" label="Full name (as it should appear)" error={form.formState.errors.displayName?.message} required>
          <Input id="sigDisplayName" disabled={Boolean(pendingUpload)} invalid={!!form.formState.errors.displayName} {...form.register('displayName')} />
        </Field>
        <Field id="sigPosition" label="Official position" error={form.formState.errors.officialPosition?.message} required>
          <Input id="sigPosition" disabled={Boolean(pendingUpload)} invalid={!!form.formState.errors.officialPosition} {...form.register('officialPosition')} />
        </Field>
        <Field id="sigDepartment" label="Department" error={form.formState.errors.departmentId?.message}>
          <Select id="sigDepartment" disabled={Boolean(pendingUpload)} {...form.register('departmentId')}>
            <option value="">None</option>
            {departments.map((dept) => (
              <option key={dept.id} value={dept.id}>{dept.name}</option>
            ))}
          </Select>
        </Field>
        <Field id="sigFile" label="Signature image (PNG, transparent background recommended)" required>
          <Input
            id="sigFile"
            type="file"
            accept="image/png"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
      </div>

      <p className="text-xs text-muted-foreground">
        Your signature image is stored privately and is only applied to documents you sign
        yourself, after an administrator verifies this profile. Your profile photograph is
        never used as a signature.
      </p>

      <div className="flex justify-end gap-2">
        {pendingUpload && (
          <Button type="button" variant="outline" onClick={() => void retryCleanup()}>
            Retry safe cleanup
          </Button>
        )}
        <Button type="submit" loading={form.formState.isSubmitting}>
          {pendingUpload ? 'Retry signature registration' : 'Submit for verification'}
        </Button>
      </div>
    </form>
  );
}
