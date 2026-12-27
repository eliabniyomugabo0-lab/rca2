'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { Input, Select } from '@/components/ui/input';
import { createClient } from '@/lib/supabase/client';
import type { DocumentCategoryRecord } from '@rca/types';
import { documentCreateSchema, type DocumentCreateInput } from '@rca/validation';
import {
  beginDmsStorageUploadAction,
  cleanupUnregisteredDocumentUploadAction,
  createDocumentAction,
  createDocumentFromTemplateAction,
  markDmsStorageUploadAction,
  registerDocumentVersionAction,
} from '../actions';
import { runDmsUploadWithDraft, type UploadSession } from '@/lib/upload-recovery';
import type { z } from 'zod';
import { fileFingerprint } from '@/lib/upload-operation-persistence';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

export function NewDocumentForm({
  userId,
  categories,
  departments,
  profiles,
  workflowHints,
  templates = [],
}: {
  userId: string;
  categories: DocumentCategoryRecord[];
  departments: { id: string; name: string }[];
  profiles: { id: string; name: string }[];
  workflowHints: Record<string, string>;
  templates?: {
    id: string;
    name: string;
    category_id: string;
    department_id: string | null;
    title_template: string | null;
  }[];
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [phase, setPhase] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pendingUpload, setPendingUpload] = useState<
    (UploadSession & { file?: File; fileFingerprint: string }) | null
  >(null);
  const [draftOperationId, setDraftOperationId] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState('');
  const recoveryKey = `rca:dms:new-document:${userId}`;

  const form = useForm<z.input<typeof documentCreateSchema>, any, DocumentCreateInput>({
    resolver: zodResolver(documentCreateSchema),
    defaultValues: { title: '', categoryId: '', source: 'internal', departmentId: '', profileId: '' },
  });

  const watchedCategory = form.watch('categoryId');

  const retryCleanup = async () => {
    if (!pendingUpload) return;
    setServerError(null);
    try {
      const result = await cleanupUnregisteredDocumentUploadAction(pendingUpload.operationId);
      if (!result.ok || result.data?.state === 'in_progress') {
        setServerError(
          result.error?.message ?? 'Cleanup is still in progress. Retry safely later.',
        );
        return;
      }
      setServerError(
        result.data?.state === 'referenced'
          ? 'The file is already registered and was retained. Retry registration to reconcile the document.'
          : 'The unregistered file was removed safely. Select the same file and retry the upload.',
      );
    } catch (error) {
      setServerError(
        error instanceof Error ? error.message : 'Cleanup could not be confirmed. Retry safely.',
      );
    }
  };

  useEffect(() => {
    const raw = window.localStorage.getItem(recoveryKey);
    if (!raw) return;
    try {
      const saved = JSON.parse(raw) as {
        operationId?: string;
        values?: DocumentCreateInput;
        session?: UploadSession & { fileFingerprint: string };
      };
      if (saved.operationId) setDraftOperationId(saved.operationId);
      if (saved.values) form.reset(saved.values);
      if (saved.session) setPendingUpload(saved.session);
    } catch {
      window.localStorage.removeItem(recoveryKey);
    }
  }, [form, recoveryKey]);

  const onSubmit = async (values: DocumentCreateInput) => {
    setServerError(null);

    if (templateId) {
      setPhase('Creating from template…');
      const templateRecoveryKey = `rca:dms:template-document:${userId}`;
      let saved: {
        operationId?: string;
        uploadOperationId?: string;
        newUploadAttemptRequired?: boolean;
        templateId?: string;
        title?: string;
      } | null = null;
      try {
        const raw = window.localStorage.getItem(templateRecoveryKey);
        saved = raw ? JSON.parse(raw) : null;
      } catch {
        window.localStorage.removeItem(templateRecoveryKey);
      }
      if (
        saved?.operationId &&
        (saved.templateId !== templateId || saved.title !== values.title)
      ) {
        setPhase(null);
        setServerError('Retry the saved template and title first so an interrupted document is not duplicated.');
        return;
      }
      const operationId =
        saved?.templateId === templateId && saved.title === values.title
          ? saved.operationId ?? crypto.randomUUID()
          : crypto.randomUUID();
      const uploadOperationId =
        saved?.templateId === templateId && saved.title === values.title &&
        !saved.newUploadAttemptRequired
          ? saved.uploadOperationId ?? crypto.randomUUID()
          : crypto.randomUUID();
      window.localStorage.setItem(
        templateRecoveryKey,
        JSON.stringify({ operationId, uploadOperationId, templateId, title: values.title }),
      );
      let created;
      try {
        created = await createDocumentFromTemplateAction(
          templateId,
          { title: values.title },
          operationId,
          uploadOperationId,
        );
      } catch (error) {
        setPhase(null);
        setServerError(
          error instanceof Error
            ? `${error.message} Retry with the same template and title to recover the operation.`
            : 'The template creation response was interrupted. Retry with the same template and title.',
        );
        return;
      }
      setPhase(null);
      if (!created.ok || !created.data?.id) {
        if (created.data?.newAttemptRequired) {
          window.localStorage.setItem(
            templateRecoveryKey,
            JSON.stringify({
              operationId,
              uploadOperationId,
              newUploadAttemptRequired: true,
              templateId,
              title: values.title,
            }),
          );
        }
        setServerError(created.error?.message ?? 'Could not create the document from the template.');
        return;
      }
      window.localStorage.removeItem(templateRecoveryKey);
      router.push(`/documents/${created.data.id}`);
      router.refresh();
      return;
    }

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
      setServerError('Choose the document file (PDF, JPG or PNG, up to 10 MB).');
      return;
    }
    if (!ALLOWED_MIME.includes(selectedFile.type)) {
      setServerError('Only PDF, JPG and PNG files are accepted.');
      return;
    }
    if (selectedFile.size > MAX_FILE_BYTES) {
      setServerError('The file must be 10 MB or smaller.');
      return;
    }
    const selectedFingerprint = fileFingerprint(selectedFile);
    if (pendingSession && pendingSession.fileFingerprint !== selectedFingerprint) {
      setServerError('Select the same file used for the interrupted upload before retrying.');
      return;
    }
    if (pendingSession) {
      try {
        const raw = window.localStorage.getItem(recoveryKey);
        const saved = raw ? (JSON.parse(raw) as { values?: DocumentCreateInput }) : null;
        if (saved?.values && JSON.stringify(saved.values) !== JSON.stringify(values)) {
          setServerError('Restore the original document details before retrying this upload.');
          return;
        }
      } catch {
        setServerError('The saved upload details could not be read. Do not start a new upload yet.');
        return;
      }
    }

    const safeName = selectedFile.name.replace(/[^\w.\-]+/g, '_');
    let savedValues: DocumentCreateInput | undefined;
    if (draftOperationId && !pendingSession) {
      try {
        const raw = window.localStorage.getItem(recoveryKey);
        savedValues = raw ? (JSON.parse(raw) as { values?: DocumentCreateInput }).values : undefined;
      } catch {
        window.localStorage.removeItem(recoveryKey);
      }
    }
    const sameDraftRequest =
      !savedValues || JSON.stringify(savedValues) === JSON.stringify(values);
    if (draftOperationId && !pendingSession && !sameDraftRequest) {
      setServerError('Retry the saved document details first so an interrupted draft is not duplicated.');
      return;
    }
    const operationId =
      draftOperationId && sameDraftRequest ? draftOperationId : crypto.randomUUID();
    const savedSession = pendingSession
      ? {
          ...pendingSession,
          fileFingerprint: selectedFingerprint,
        }
      : undefined;
    window.localStorage.setItem(
      recoveryKey,
      JSON.stringify({ operationId, values, ...(savedSession ? { session: savedSession } : {}) }),
    );
    setDraftOperationId(operationId);
    const result = await runDmsUploadWithDraft({
      pending: savedSession,
      operationId,
      createDraft: async () => {
        setPhase('Creating draft…');
        return createDocumentAction(values, operationId);
      },
      prepareUpload: async (session) => {
        const nextPending = { ...session, fileFingerprint: selectedFingerprint };
        window.localStorage.setItem(
          recoveryKey,
          JSON.stringify({ operationId, values, session: nextPending }),
        );
        setPendingUpload({ ...nextPending, file: selectedFile });
        const reserved = await beginDmsStorageUploadAction({
          operationId: session.operationId,
          operationType: 'document_version',
          bucket: 'documents',
          documentId: session.documentId,
          metadata: {
            fileName: selectedFile.name,
            mimeType: selectedFile.type,
            fileSizeBytes: selectedFile.size,
          },
        });
        if (reserved.ok && reserved.data?.storagePath) {
          const reservedSession = {
            ...nextPending,
            attemptId: reserved.data.attemptId,
            storagePath: reserved.data.storagePath,
          };
          window.localStorage.setItem(
            recoveryKey,
            JSON.stringify({ operationId, values, session: reservedSession }),
          );
          setPendingUpload({ ...reservedSession, file: selectedFile });
        }
        return reserved;
      },
      upload: async (session) => {
        setPhase('Uploading file…');
        const supabase = createClient();
        const { error } = await supabase.storage
          .from('documents')
          .upload(session.storagePath, selectedFile, { contentType: selectedFile.type });
        return { error };
      },
      markUpload: (id, outcome, message) =>
        markDmsStorageUploadAction(id, outcome, message),
      register: async (session) => {
        setPhase('Registering version…');
        return registerDocumentVersionAction(session.documentId, {
          storagePath: session.storagePath,
          fileName: selectedFile.name,
          mimeType: selectedFile.type,
          fileSizeBytes: selectedFile.size,
        }, session.operationId);
      },
      cleanup: (session) =>
        cleanupUnregisteredDocumentUploadAction(session.operationId),
    });
    setPhase(null);
    if (!result.ok) {
      if (result.documentId && result.storagePath && result.retryAt !== 'draft') {
        setPendingUpload({
          documentId: result.documentId,
          storagePath: result.storagePath,
          operationId: result.operationId ?? (savedSession?.operationId ?? operationId),
          retryAt: result.retryAt,
          attemptId: result.attemptId,
          nextAttemptRequired: result.newAttemptRequired,
          retiredOperationIds: result.retiredOperationIds,
          file: selectedFile,
          fileFingerprint: selectedFingerprint,
        });
        window.localStorage.setItem(
          recoveryKey,
          JSON.stringify({
            operationId,
            values,
            session: {
              operationId: result.operationId ?? (savedSession?.operationId ?? operationId),
              documentId: result.documentId,
              storagePath: result.storagePath,
              retryAt: result.retryAt,
              attemptId: result.attemptId,
              nextAttemptRequired: result.newAttemptRequired,
              retiredOperationIds: result.retiredOperationIds,
              fileFingerprint: selectedFingerprint,
            },
          }),
        );
      }
      setServerError(result.message);
      return;
    }

    setPendingUpload(null);
    window.localStorage.removeItem(recoveryKey);
    setDraftOperationId(null);
    setFile(null);
    router.push(`/documents/${result.documentId}`);
    router.refresh();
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

      <fieldset disabled={Boolean(pendingUpload?.file)} className="contents">
      <div className="grid gap-4 sm:grid-cols-2">
        {templates.length > 0 && (
          <Field
            id="docTemplate"
            label="Start from template (optional)"
            hint="Prefills category/department and copies the template file as version 1. Enter a title above-right to override the default."
          >
            <Select id="docTemplate" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">No template — upload a file below</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </Field>
        )}
        <Field id="docTitle" label="Title" error={form.formState.errors.title?.message} required>
          <Input id="docTitle" invalid={!!form.formState.errors.title} {...form.register('title')} />
        </Field>
        <Field
          id="docCategory"
          label="Category"
          error={form.formState.errors.categoryId?.message}
          hint={
            watchedCategory && workflowHints[watchedCategory]
              ? `Workflow: ${workflowHints[watchedCategory]}`
              : watchedCategory
                ? 'No workflow configured for this category yet — it can be stored as a draft.'
                : undefined
          }
          required
        >
          <Select id="docCategory" invalid={!!form.formState.errors.categoryId} {...form.register('categoryId')}>
            <option value="">Select a category…</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.display_name}
                {category.is_confidential ? ' (confidential)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="docSource" label="Source" error={form.formState.errors.source?.message}>
          <Select id="docSource" {...form.register('source')}>
            <option value="internal">Prepared by RCA</option>
            <option value="external">Received from outside RCA</option>
          </Select>
        </Field>
        <Field id="docDepartment" label="Owning department" error={form.formState.errors.departmentId?.message}>
          <Select id="docDepartment" {...form.register('departmentId')}>
            <option value="">No department</option>
            {departments.map((dept) => (
              <option key={dept.id} value={dept.id}>{dept.name}</option>
            ))}
          </Select>
        </Field>
        <Field id="docProfile" label="Related staff member (optional)" error={form.formState.errors.profileId?.message}>
          <Select id="docProfile" {...form.register('profileId')}>
            <option value="">None</option>
            {profiles.map((person) => (
              <option key={person.id} value={person.id}>{person.name}</option>
            ))}
          </Select>
        </Field>
        <Field
          id="docFile"
          label="File (PDF, JPG, PNG, Word, Excel or PowerPoint — max 10 MB)"
          hint="Word/Excel/PowerPoint files preview inline in the app — no Microsoft Office needed. Signing still requires converting the final version to PDF."
          required
        >
          <Input
            id="docFile"
            type="file"
            accept="application/pdf,image/jpeg,image/png,.docx,.xlsx,.pptx"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
      </div>
      </fieldset>

      <div className="flex items-center justify-end gap-2 pt-2">
        {phase && <span className="mr-auto text-sm text-muted-foreground">{phase}</span>}
        {pendingUpload && (
          <Button type="button" variant="outline" disabled={Boolean(phase)} onClick={() => void retryCleanup()}>
            Retry safe cleanup
          </Button>
        )}
        <Button type="submit" loading={form.formState.isSubmitting}>
          {pendingUpload ? 'Retry pending upload' : 'Create document'}
        </Button>
      </div>
    </form>
  );
}
