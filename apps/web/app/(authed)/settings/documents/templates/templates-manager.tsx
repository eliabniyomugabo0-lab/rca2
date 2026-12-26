'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, FileText, Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { Input, Select, Textarea } from '@/components/ui/input';
import { createClient } from '@/lib/supabase/client';
import type { DocumentCategoryRecord, DocumentTemplate } from '@rca/types';
import { documentTemplateSchema, type DocumentTemplateInput } from '@rca/validation';
import {
  beginDmsStorageUploadAction,
  cleanupUnregisteredDocumentUploadAction,
  createTemplateAction,
  deleteTemplateAction,
  markDmsStorageUploadAction,
} from '../../../documents/actions';
import { fileFingerprint } from '@/lib/upload-operation-persistence';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = ['application/pdf', 'image/jpeg', 'image/png'];

export function TemplatesManager({
  userId,
  templates,
  categories,
  departments,
}: {
  userId: string;
  templates: DocumentTemplate[];
  categories: DocumentCategoryRecord[];
  departments: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [pendingTemplate, setPendingTemplate] = useState<{
    operationId: string;
    storagePath: string;
    attemptId?: string;
    nextAttemptRequired?: boolean;
    retiredOperationIds?: string[];
    fileFingerprint: string;
    values: DocumentTemplateInput;
    file?: File;
  } | null>(null);
  const recoveryKey = `rca:dms:template:${userId}`;

  const form = useForm<DocumentTemplateInput>({
    resolver: zodResolver(documentTemplateSchema),
    defaultValues: {
      name: '',
      categoryId: '',
      departmentId: '',
      titleTemplate: '',
      description: '',
      storagePath: '',
      fileName: '',
      mimeType: '',
      fileSizeBytes: undefined,
    },
  });

  const categoryName = (id: string) =>
    categories.find((c) => c.id === id)?.display_name ?? id;
  const deptName = (id: string | null) =>
    id ? (departments.find((d) => d.id === id)?.name ?? id) : 'All departments';

  useEffect(() => {
    const raw = window.localStorage.getItem(recoveryKey);
    if (!raw) return;
    try {
      const saved = JSON.parse(raw) as NonNullable<typeof pendingTemplate>;
      setPendingTemplate(saved);
      form.reset(saved.values);
      setShowForm(true);
    } catch {
      window.localStorage.removeItem(recoveryKey);
    }
  }, [form, recoveryKey]);

  const onSubmit = async (values: DocumentTemplateInput) => {
    setError(null);
    try {
    let storagePath = '';
    let fileName = '';
    let mimeType: DocumentTemplateInput['mimeType'] = '';
    let fileSizeBytes: number | undefined;

    let activePending = pendingTemplate;
    if (activePending?.nextAttemptRequired) {
      activePending = {
        ...activePending,
        operationId: crypto.randomUUID(),
        storagePath: '',
        attemptId: undefined,
        nextAttemptRequired: false,
        retiredOperationIds: [
          ...(activePending.retiredOperationIds ?? []),
          activePending.operationId,
        ],
      };
    }
    const selectedFile = activePending?.file ?? file;
    if (activePending && !selectedFile) {
      setError('Select the same starter file used for the interrupted upload before retrying.');
      return;
    }
    if (selectedFile) {
      if (!ALLOWED_MIME.includes(selectedFile.type)) {
        setError('Template file must be PDF, JPG or PNG.');
        return;
      }
      if (selectedFile.size > MAX_FILE_BYTES) {
        setError('Template file must be 10 MB or smaller.');
        return;
      }
      const selectedFingerprint = fileFingerprint(selectedFile);
      if (activePending && activePending.fileFingerprint !== selectedFingerprint) {
        setError('Select the same starter file used for the interrupted upload before retrying.');
        return;
      }
      if (
        activePending &&
        (values.name !== activePending.values.name ||
          values.categoryId !== activePending.values.categoryId ||
          values.departmentId !== activePending.values.departmentId ||
          values.titleTemplate !== activePending.values.titleTemplate ||
          values.description !== activePending.values.description)
      ) {
        setError('Restore the original template details before retrying this upload.');
        return;
      }
      setBusy(true);
      const operationId = activePending?.operationId ?? crypto.randomUUID();
      storagePath = activePending?.storagePath ?? '';
      fileName = selectedFile.name;
      mimeType = selectedFile.type as DocumentTemplateInput['mimeType'];
      fileSizeBytes = selectedFile.size;
      let templateValues = { ...values, storagePath, fileName, mimeType, fileSizeBytes };
      const operation = {
        operationId,
        storagePath,
        attemptId: activePending?.attemptId,
        nextAttemptRequired: false,
        retiredOperationIds: activePending?.retiredOperationIds ?? [],
        fileFingerprint: selectedFingerprint,
        values: templateValues,
      };
      window.localStorage.setItem(recoveryKey, JSON.stringify(operation));
      setPendingTemplate({ ...operation, file: selectedFile });

      const reserved = await beginDmsStorageUploadAction({
        operationId,
        operationType: 'document_template',
        bucket: 'documents',
        metadata: {
          fileName,
          mimeType,
          fileSizeBytes,
          name: values.name,
          categoryId: values.categoryId,
          departmentId: values.departmentId || null,
          titleTemplate: values.titleTemplate || null,
          description: values.description || null,
        },
      });
      if (!reserved.ok) {
        setBusy(false);
        setError(reserved.error?.message ?? 'Could not reserve the template upload.');
        return;
      }
      if (
        reserved.data?.state === 'upload_failed' ||
        reserved.data?.state === 'deleted' ||
        reserved.data?.state === 'cleanup_failed' ||
        reserved.data?.state === 'deleting'
      ) {
        const retryPending = { ...operation, nextAttemptRequired: true };
        setPendingTemplate({ ...retryPending, file: selectedFile });
        window.localStorage.setItem(recoveryKey, JSON.stringify(retryPending));
        setBusy(false);
        setError('The previous template upload attempt is terminal. Retry to use a new Storage path.');
        return;
      }
      storagePath = reserved.data?.storagePath ?? '';
      if (!storagePath) {
        setBusy(false);
        setError('The server did not return a reserved Storage path.');
        return;
      }
      templateValues = { ...values, storagePath, fileName, mimeType, fileSizeBytes };
      const reservedOperation = {
        ...operation,
        storagePath,
        attemptId: reserved.data?.attemptId,
        values: templateValues,
      };
      window.localStorage.setItem(recoveryKey, JSON.stringify(reservedOperation));
      setPendingTemplate({ ...reservedOperation, file: selectedFile });
      if (reserved.data?.canUpload) {
        const supabase = createClient();
        let uploadError: { message: string } | null = null;
        let uploadResponseUncertain = false;
        try {
          const upload = await supabase.storage
            .from('documents')
            .upload(storagePath, selectedFile, { contentType: selectedFile.type });
          uploadError = upload.error;
        } catch (error) {
          uploadResponseUncertain = true;
          uploadError = {
            message: error instanceof Error ? error.message : 'Storage upload response was interrupted.',
          };
        }
        if (uploadError) {
          await markDmsStorageUploadAction(operationId, 'uncertain', uploadError.message);
          setBusy(false);
          setError(
            `Template upload ${uploadResponseUncertain ? 'response was interrupted' : 'returned an error'}: ${uploadError.message}. The attempt is quarantined and will not be reused; retry to reconcile it.`,
          );
          return;
        }
        const marked = await markDmsStorageUploadAction(operationId, 'uploaded');
        if (!marked.ok) {
          setBusy(false);
          setError(`The file uploaded, but its operation state could not be confirmed: ${marked.error?.message ?? 'retry safely.'}`);
          return;
        }
      } else if (
        reserved.data?.state !== 'uploaded' &&
        reserved.data?.state !== 'registered' &&
        reserved.data?.state !== 'uploading' &&
        reserved.data?.state !== 'upload_uncertain'
      ) {
        setBusy(false);
        setError('This template upload is already in progress. Retry after the current attempt settles.');
        return;
      }

      let result;
      try {
        result = await createTemplateAction(templateValues, operationId);
      } catch (error) {
        setBusy(false);
        setError(error instanceof Error ? error.message : 'Template registration response was interrupted. Retry safely.');
        return;
      }
      if (!result.ok) {
        const cleanup = await cleanupUnregisteredDocumentUploadAction(operationId);
        const removed = cleanup.ok && cleanup.data?.state === 'removed';
        const uncertainWithoutObject =
          reserved.data?.state === 'upload_uncertain' &&
          cleanup.data?.state === 'in_progress';
        if (removed || uncertainWithoutObject) {
          const retryPending = { ...reservedOperation, nextAttemptRequired: true };
          setPendingTemplate({ ...retryPending, file: selectedFile });
          window.localStorage.setItem(recoveryKey, JSON.stringify(retryPending));
        }
        setBusy(false);
        setError(
          `${result.error?.message ?? 'Could not create the template.'}${
            removed
              ? ' The unregistered file was removed; retry will use a new Storage path.'
              : cleanup.ok && cleanup.data?.state === 'referenced'
                ? ' The file is already referenced and was retained.'
                : ` Cleanup remains pending: ${cleanup.error?.message ?? 'retry this operation.'}`
          }`,
        );
        return;
      }
    } else {
      setBusy(true);
      let result;
      try {
        result = await createTemplateAction({ ...values, storagePath, fileName, mimeType, fileSizeBytes });
      } catch (error) {
        setBusy(false);
        setError(error instanceof Error ? error.message : 'Could not create the template.');
        return;
      }
      if (!result.ok) {
        setBusy(false);
        setError(result.error?.message ?? 'Could not create the template.');
        return;
      }
    }
    setBusy(false);
    window.localStorage.removeItem(recoveryKey);
    setPendingTemplate(null);
    setShowForm(false);
    setFile(null);
    form.reset();
    router.refresh();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The template operation was interrupted. Retry using the saved operation.',
      );
    } finally {
      setBusy(false);
    }
  };

  const retryCleanup = async () => {
    if (!pendingTemplate) return;
    setError(null);
    try {
      const result = await cleanupUnregisteredDocumentUploadAction(
        pendingTemplate.operationId,
      );
      if (!result.ok || result.data?.state === 'in_progress') {
        setError(result.error?.message ?? 'Cleanup is still in progress. Retry safely later.');
        return;
      }
      setError(
        result.data?.state === 'referenced'
          ? 'The template file is already registered and was retained. Retry registration to reconcile it.'
          : 'The unregistered template file was removed safely. Retry to use a new Storage path.',
      );
      if (result.data?.state === 'removed') {
        const retryPending = { ...pendingTemplate, nextAttemptRequired: true };
        setPendingTemplate(retryPending);
        window.localStorage.setItem(recoveryKey, JSON.stringify(retryPending));
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Cleanup could not be confirmed.');
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{error}</span>
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Templates prefill category, department and title — and optionally carry a starter PDF
          that becomes version 1 of documents created from them.
        </p>
        {!showForm && (
          <Button size="sm" onClick={() => setShowForm(true)}>
            <Plus className="h-4 w-4" aria-hidden /> New template
          </Button>
        )}
      </div>

      {showForm && (
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-3 rounded-xl border border-border p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="tplName" label="Template name" error={form.formState.errors.name?.message} required>
              <Input id="tplName" disabled={Boolean(pendingTemplate)} invalid={!!form.formState.errors.name} {...form.register('name')} />
            </Field>
            <Field id="tplCategory" label="Category" error={form.formState.errors.categoryId?.message} required>
              <Select id="tplCategory" disabled={Boolean(pendingTemplate)} invalid={!!form.formState.errors.categoryId} {...form.register('categoryId')}>
                <option value="">Select…</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.display_name}</option>
                ))}
              </Select>
            </Field>
            <Field id="tplDepartment" label="Department (optional)">
              <Select id="tplDepartment" disabled={Boolean(pendingTemplate)} {...form.register('departmentId')}>
                <option value="">All departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <Field id="tplTitle" label="Default document title (optional)" error={form.formState.errors.titleTemplate?.message}>
              <Input id="tplTitle" disabled={Boolean(pendingTemplate)} {...form.register('titleTemplate')} />
            </Field>
            <Field id="tplFile" label="Starter file (optional, PDF/JPG/PNG ≤10 MB)">
              <Input
                id="tplFile"
                type="file"
                accept="application/pdf,image/jpeg,image/png"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </Field>
          </div>
          <Field id="tplDescription" label="Description (optional)" error={form.formState.errors.description?.message}>
            <Textarea id="tplDescription" disabled={Boolean(pendingTemplate)} rows={2} {...form.register('description')} />
          </Field>
          <div className="flex justify-end gap-2">
            {pendingTemplate && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => void retryCleanup()}>
                Retry safe cleanup
              </Button>
            )}
            <Button type="button" variant="outline" disabled={Boolean(pendingTemplate)} onClick={() => setShowForm(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Create template
            </Button>
          </div>
        </form>
      )}

      {templates.length === 0 ? (
        <p className="text-sm text-muted-foreground">No templates yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {templates.map((template) => (
            <li key={template.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />
                  {template.name}
                  {!template.is_active && <Badge variant="outline">Inactive</Badge>}
                  {template.storage_path && <Badge variant="secondary">Has starter file</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {categoryName(template.category_id)} · {deptName(template.department_id)}
                  {template.title_template ? ` · “${template.title_template}”` : ''}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Delete template ${template.name}`}
                onClick={() => setDeletingId(template.id)}
              >
                <Trash2 className="h-4 w-4 text-destructive" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={deletingId !== null}
        onClose={() => setDeletingId(null)}
        onConfirm={async () => {
          if (!deletingId) return;
          const result = await deleteTemplateAction(deletingId);
          if (result.ok) {
            setDeletingId(null);
            router.refresh();
          } else {
            setError(result.error?.message ?? 'Could not delete the template.');
            setDeletingId(null);
          }
        }}
        title="Delete template?"
        message="Existing documents created from this template are unaffected. Future creation from it will no longer be possible."
        confirmLabel="Delete template"
        destructive
      />
    </div>
  );
}
