'use client';

import { AlertTriangle, Paperclip, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Textarea } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { createClient } from '@/lib/supabase/client';
import { registerTaskAttachmentAction, submitTaskAction, type ActionResult } from '../actions';

const ALLOWED_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/**
 * Completion submission (FR-04): the assignee records what was done and
 * hands the task to review. Shown only when the workflow allows
 * `in_progress → submitted`.
 */
export function TaskSubmitForm({ taskId }: { taskId: string }) {
  const router = useRouter();
  const [notes, setNotes] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const pickFiles = (picked: FileList | null) => {
    if (!picked?.length) return;
    const next = [...picked];
    for (const file of next) {
      if (!(ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) {
        setServerError(`"${file.name}" is not a supported file type (PDF, image, Office or text only).`);
        return;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setServerError(`"${file.name}" is larger than 10 MB.`);
        return;
      }
    }
    setServerError(null);
    setFiles((prev) => [...prev, ...next].slice(0, 10));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const submit = async () => {
    setSubmitting(true);
    setServerError(null);

    // Upload each selected file to the task-attachments bucket, register it
    // against the task, then link the registered ids into the submission.
    const attachmentIds: string[] = [];
    try {
      const supabase = createClient();
      for (const file of files) {
        const safeName = file.name.replace(/[^A-Za-z0-9._-]/g, '_');
        const storagePath = `${taskId}/${crypto.randomUUID()}-${safeName}`;
        const { error: uploadError } = await supabase.storage
          .from('task-attachments')
          .upload(storagePath, file, { contentType: file.type });
        if (uploadError) {
          throw new Error(
            /row-level|403|Unauthorized/i.test(uploadError.message)
              ? 'Attachment upload was refused by storage permissions. If migration 00013 has not been applied yet, apply the pending migrations and try again.'
              : uploadError.message,
          );
        }
        const registered: ActionResult = await registerTaskAttachmentAction(taskId, {
          fileName: file.name,
          storagePath,
          mimeType: file.type || 'application/octet-stream',
          fileSize: file.size,
        });
        if (!registered.ok || !registered.data?.id) {
          throw new Error(registered.error?.message ?? 'Could not register the attachment.');
        }
        attachmentIds.push(registered.data.id);
      }
    } catch (error) {
      setSubmitting(false);
      setServerError(error instanceof Error ? error.message : 'Attachment upload failed.');
      return;
    }

    const result: ActionResult = await submitTaskAction(taskId, { notes, attachmentIds });
    setSubmitting(false);

    if (!result.ok) {
      setServerError(result.error?.message ?? 'Could not submit the task.');
      return;
    }
    setNotes('');
    setFiles([]);
    router.refresh();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Submit for review</CardTitle>
        <CardDescription>
          Tell the reviewer what was done — they will approve or reject the submission.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {serverError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>{serverError}</span>
          </div>
        )}

        <Field id="submissionNotes" label="Completion notes" hint="Optional.">
          <Textarea
            id="submissionNotes"
            rows={4}
            placeholder="What was completed, and anything the reviewer should check"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>

        <Field
          id="submissionFiles"
          label="Attachments (optional)"
          hint="PDF, image, Office or text files up to 10 MB each — linked to your submission as evidence."
        >
          <div className="space-y-2">
            <Input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png,.webp,.txt,.docx,.xlsx"
              aria-label="Upload attachments"
              onChange={(event) => pickFiles(event.target.files)}
            />
            {files.length > 0 && (
              <ul className="space-y-1 text-sm text-muted-foreground">
                {files.map((file, idx) => (
                  <li key={`${file.name}-${idx}`} className="flex items-center gap-1.5">
                    <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{file.name}</span>
                    <button
                      type="button"
                      className="shrink-0 text-xs font-medium text-destructive hover:underline"
                      onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Field>

        <div className="flex justify-end">
          <Button loading={submitting} onClick={() => void submit()}>
            <Upload className="h-4 w-4" aria-hidden />
            Submit for review
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
