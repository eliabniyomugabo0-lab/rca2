'use client';

import {
  CheckCircle2,
  Download,
  Eye,
  ExternalLink,
  FileWarning,
  Lock,
  Paperclip,
  Send,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { formatRelativeTime } from '@rca/shared';
import type {
  DocumentApproval,
  DocumentAttachment,
  DocumentSignature,
  DocumentStatus,
  DocumentStep,
  DocumentVersion,
} from '@rca/types';
import { humanize, STATUS_VARIANT } from '../types';
import { createClient } from '@/lib/supabase/client';
import {
  actOnStepAction,
  beginDmsStorageUploadAction,
  cancelDocumentAction,
  cleanupUnregisteredDocumentUploadAction,
  deleteAttachmentAction,
  getAttachmentUrlAction,
  getDocumentVersionUrlAction,
  issueDocumentAction,
  markDmsStorageUploadAction,
  registerAttachmentAction,
  revokeDocumentAction,
  signDocumentAction,
  submitDocumentAction,
} from '../actions';
import { runUploadRecovery, type UploadSession } from '@/lib/upload-recovery';
import { fileFingerprint } from '@/lib/upload-operation-persistence';

export interface EnrichedStep extends DocumentStep {
  mine: boolean;
  unlocked: boolean;
}

type ConfirmKind =
  | { kind: 'sign'; stepId: string }
  | { kind: 'cancel' }
  | { kind: 'issue' }
  | { kind: 'revoke' }
  | { kind: 'delete-attachment'; attachmentId: string };

export function DocumentActions({
  document,
  versions,
  steps,
  signatures,
  approvals,
  attachments,
  currentVersion,
  canSubmit,
  canIssue,
  canCancel,
  canRevoke,
  canUploadAttachments,
}: {
  document: { id: string; title: string; status: DocumentStatus; author_id: string | null };
  versions: DocumentVersion[];
  steps: EnrichedStep[];
  signatures: DocumentSignature[];
  approvals: DocumentApproval[];
  attachments: DocumentAttachment[];
  currentVersion: DocumentVersion | null;
  canSubmit: boolean;
  canIssue: boolean;
  canCancel: boolean;
  canRevoke: boolean;
  canUploadAttachments: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const [preview, setPreview] = useState<{ url: string; title: string; mime: string } | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [showRevokeForm, setShowRevokeForm] = useState(false);
  const [attFile, setAttFile] = useState<File | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<
    (UploadSession & { file?: File; fileFingerprint: string }) | null
  >(null);
  const [attBusy, setAttBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const recoveryKey = `rca:dms:attachment:${document.id}`;

  useEffect(() => {
    const raw = window.localStorage.getItem(recoveryKey);
    if (!raw) return;
    try {
      setPendingAttachment(JSON.parse(raw) as UploadSession & { fileFingerprint: string });
    } catch {
      window.localStorage.removeItem(recoveryKey);
    }
  }, [recoveryKey]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await fn();
    setBusy(false);
    if (!result.ok) {
      setError(result.error?.message ?? 'Something went wrong.');
      return false;
    }
    setNotice(success);
    router.refresh();
    return true;
  };

  const onView = async (version: DocumentVersion) => {
    setError(null);
    const result = await getDocumentVersionUrlAction(version.id);
    if (!result.ok || !result.data?.url) {
      setError(result.error?.message ?? 'Could not open the document.');
      return;
    }
    // Inline preview inside the app (no new tab).
    setPreview({ url: result.data.url, title: version.file_name, mime: version.mime_type });
  };

  const onConfirm = async () => {
    if (!confirm) return;
    let ok = false;
    if (confirm.kind === 'sign') {
      ok = await run(() => signDocumentAction(confirm.stepId), 'Document signed. The signed copy is now the current version.');
    } else if (confirm.kind === 'cancel') {
      ok = await run(() => cancelDocumentAction(document.id), 'Document cancelled.');
    } else if (confirm.kind === 'issue') {
      ok = await run(() => issueDocumentAction(document.id), 'Document issued.');
    } else if (confirm.kind === 'revoke') {
      if (revokeReason.trim().length < 2) {
        setError('Give a reason for revoking this document.');
        return;
      }
      ok = await run(() => revokeDocumentAction(document.id, { reason: revokeReason.trim() }), 'Document revoked.');
    } else if (confirm.kind === 'delete-attachment') {
      ok = await run(() => deleteAttachmentAction(confirm.attachmentId), 'Attachment deleted.');
    }
    if (ok) setConfirm(null);
  };

  const onAddAttachment = async () => {
    const pendingSession = pendingAttachment?.nextAttemptRequired
      ? {
          ...pendingAttachment,
          operationId: crypto.randomUUID(),
          attemptId: undefined,
          storagePath: '',
          retryAt: 'upload' as const,
          nextAttemptRequired: false,
          retiredOperationIds: [
            ...(pendingAttachment.retiredOperationIds ?? []),
            pendingAttachment.operationId,
          ],
        }
      : pendingAttachment;
    const selectedFile = pendingSession?.file ?? attFile;
    if (!selectedFile) {
      setError('Choose a file to attach.');
      return;
    }
    if (
      ![
        'application/pdf',
        'image/jpeg',
        'image/png',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ].includes(selectedFile.type)
    ) {
      setError('Attachments must be PDF, JPG, PNG, Word, Excel or PowerPoint files.');
      return;
    }
    if (selectedFile.size > 10 * 1024 * 1024) {
      setError('Attachment must be 10 MB or smaller.');
      return;
    }
    const selectedFingerprint = fileFingerprint(selectedFile);
    if (pendingSession && pendingSession.fileFingerprint !== selectedFingerprint) {
      setError('Select the same file used for the interrupted upload before retrying.');
      return;
    }
    setAttBusy(true);
    setError(null);
    setNotice(null);
    const safeName = selectedFile.name.replace(/[^\w.\-]+/g, '_');
    const session: UploadSession = pendingSession ?? {
      documentId: document.id,
      operationId: crypto.randomUUID(),
      storagePath: '',
      retryAt: 'upload',
    };
    const persistedSession = { ...session, fileFingerprint: selectedFingerprint };
    window.localStorage.setItem(recoveryKey, JSON.stringify(persistedSession));
    setPendingAttachment({ ...persistedSession, file: selectedFile });
    const result = await runUploadRecovery({
      session,
      resumeAt: pendingSession?.retryAt,
      prepareUpload: async (currentSession) => {
        const reserved = await beginDmsStorageUploadAction({
          operationId: currentSession.operationId,
          operationType: 'document_attachment',
          bucket: 'documents',
          documentId: document.id,
          metadata: {
            fileName: selectedFile.name,
            mimeType: selectedFile.type,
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
            JSON.stringify({ ...resolved, fileFingerprint: selectedFingerprint }),
          );
          setPendingAttachment({ ...resolved, file: selectedFile, fileFingerprint: selectedFingerprint });
        }
        return reserved;
      },
      upload: async (currentSession) => {
        const supabase = createClient();
        const { error: uploadError } = await supabase.storage
          .from('documents')
          .upload(currentSession.storagePath, selectedFile, { contentType: selectedFile.type });
        return { error: uploadError };
      },
      markUpload: (currentSession, outcome, message) =>
        markDmsStorageUploadAction(currentSession.operationId, outcome, message),
      register: (currentSession) =>
        registerAttachmentAction(document.id, {
          storagePath: currentSession.storagePath,
          fileName: selectedFile.name,
          mimeType: selectedFile.type,
          fileSizeBytes: selectedFile.size,
        }, currentSession.operationId),
      cleanup: (currentSession) =>
        cleanupUnregisteredDocumentUploadAction(currentSession.operationId),
    });
    setAttBusy(false);
    if (!result.ok) {
      if (result.retryAt !== 'draft') {
        const nextPending = {
          ...session,
          operationId: result.operationId ?? session.operationId,
          storagePath: result.storagePath ?? session.storagePath,
          retryAt: result.retryAt,
          attemptId: result.attemptId,
          nextAttemptRequired: result.newAttemptRequired,
          retiredOperationIds: result.retiredOperationIds,
          file: selectedFile,
          fileFingerprint: selectedFingerprint,
        };
        setPendingAttachment(nextPending);
        window.localStorage.setItem(
          recoveryKey,
          JSON.stringify({ ...nextPending, file: undefined }),
        );
      }
      setError(result.message);
      return;
    }
    setPendingAttachment(null);
    window.localStorage.removeItem(recoveryKey);
    setNotice('Attachment added.');
    setAttFile(null);
    const input = window.document.getElementById('attFileInput') as HTMLInputElement | null;
    if (input) input.value = '';
    router.refresh();
  };

  const onRetryAttachmentCleanup = async () => {
    if (!pendingAttachment) return;
    setError(null);
    try {
      const result = await cleanupUnregisteredDocumentUploadAction(
        pendingAttachment.operationId,
      );
      if (!result.ok || result.data?.state === 'in_progress') {
        setError(result.error?.message ?? 'Cleanup is still in progress. Retry safely later.');
        return;
      }
      setError(
        result.data?.state === 'referenced'
          ? 'The attachment is already registered and was retained. Retry registration to reconcile it.'
        : 'The unregistered attachment was removed safely. Retry to upload it to a new Storage path.',
      );
      if (result.data?.state === 'removed') {
        const nextPending = {
        ...pendingAttachment,
        nextAttemptRequired: true,
        };
        setPendingAttachment(nextPending);
        window.localStorage.setItem(recoveryKey, JSON.stringify(nextPending));
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Cleanup could not be confirmed.');
    }
  };

  const onViewAttachment = async (attachment: DocumentAttachment) => {
    setError(null);
    const result = await getAttachmentUrlAction(attachment.id);
    if (!result.ok || !result.data?.url) {
      setError(result.error?.message ?? 'Could not open the attachment.');
      return;
    }
    // Inline preview inside the app (no new tab).
    setPreview({ url: result.data.url, title: attachment.file_name, mime: attachment.mime_type });
  };

  const stepStatusBadge = (step: EnrichedStep) => {
    switch (step.status) {
      case 'approved':
        return <Badge variant="success">Approved</Badge>;
      case 'signed':
        return <Badge variant="success">Signed</Badge>;
      case 'rejected':
        return <Badge variant="danger">Rejected</Badge>;
      case 'changes_requested':
        return <Badge variant="warning">Changes requested</Badge>;
      case 'skipped':
        return <Badge variant="outline">Skipped</Badge>;
      default:
        return <Badge variant="secondary">Pending</Badge>;
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="flex items-start gap-2 rounded-md border border-border bg-cricket-50 px-3 py-2 text-sm text-cricket-700 dark:bg-cricket-950 dark:text-cricket-300">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{notice}</span>
        </p>
      )}

      {/* Document-level actions */}
      <div className="flex flex-wrap gap-2">
        {canSubmit && (
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(() => submitDocumentAction(document.id), 'Document submitted into its workflow.')
            }
          >
            <Send className="h-4 w-4" aria-hidden /> Submit for review
          </Button>
        )}
        {canIssue && (
          <Button type="button" disabled={busy} onClick={() => setConfirm({ kind: 'issue' })}>
            <ShieldCheck className="h-4 w-4" aria-hidden /> Issue document
          </Button>
        )}
        {canCancel && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm({ kind: 'cancel' })}>
            <XCircle className="h-4 w-4" aria-hidden /> Cancel document
          </Button>
        )}
        {canRevoke && (
          <Button type="button" variant="destructive" disabled={busy} onClick={() => setShowRevokeForm((v) => !v)}>
            <FileWarning className="h-4 w-4" aria-hidden /> Revoke…
          </Button>
        )}
      </div>

      {showRevokeForm && (
        <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border bg-surface p-4">
          <Field id="revokeReason" label="Reason for revocation" required>
            <Input
              id="revokeReason"
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
              placeholder="e.g. Superseded by corrected issue"
              className="w-72"
            />
          </Field>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || revokeReason.trim().length < 2}
            onClick={() => setConfirm({ kind: 'revoke' })}
          >
            Revoke document
          </Button>
        </div>
      )}

      {/* Current version preview */}
      {currentVersion && (
        <Card>
          <CardHeader>
            <CardTitle>Current version (v{currentVersion.version})</CardTitle>
            <CardDescription>
              {currentVersion.file_name} · {(currentVersion.file_size_bytes / 1024).toFixed(1)} KB
              {currentVersion.sha256 ? ` · SHA-256 ${currentVersion.sha256.slice(0, 12)}…` : ''}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button type="button" variant="outline" onClick={() => void onView(currentVersion)}>
              <Eye className="h-4 w-4" aria-hidden /> Preview current version
            </Button>
            <p className="mt-2 text-xs text-muted-foreground">
              Opens inline in the app through a short-lived signed link. The exact bytes shown are the version in force.
            </p>
          </CardContent>
        </Card>
      )}

      {/* Workflow steps */}
      <Card>
        <CardHeader>
          <CardTitle>Approval &amp; signing workflow</CardTitle>
          <CardDescription>
            Steps were snapshotted from the configured workflow at submission. Signatures apply
            to the exact version shown and can never be made by anyone else.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {steps.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No workflow steps yet — submit the document to start the configured workflow.
            </p>
          ) : (
            <ol className="space-y-4">
              {steps.map((step) => (
                <li key={step.id} className="rounded-xl border border-border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">
                      {step.seq}. {step.title}
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        {humanize(step.kind)}
                        {step.parallel_group !== null ? ` · parallel group ${step.parallel_group}` : ''}
                        {!step.required ? ' · optional' : ''}
                      </span>
                    </p>
                    {stepStatusBadge(step)}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {step.status === 'pending'
                      ? step.unlocked
                        ? step.mine
                          ? 'Waiting for you.'
                          : 'Waiting for the assigned ' + humanize(step.assignee_kind) + '.'
                        : 'Locked until earlier steps complete.'
                      : step.acted_at
                        ? `Acted ${formatRelativeTime(step.acted_at)}`
                        : ''}
                  </p>

                  {step.mine && step.status === 'pending' && step.unlocked && (
                    <div className="mt-3 space-y-2">
                      {step.kind === 'sign' ? (
                        <Button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirm({ kind: 'sign', stepId: step.id })}
                        >
                          <Lock className="h-4 w-4" aria-hidden /> Sign this version
                        </Button>
                      ) : step.kind === 'issue' ? (
                        <Button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirm({ kind: 'issue' })}
                        >
                          <ShieldCheck className="h-4 w-4" aria-hidden /> Issue document
                        </Button>
                      ) : (
                        <>
                          <Input
                            aria-label={`Notes for ${step.title}`}
                            placeholder="Notes (optional)"
                            value={notes[step.id] ?? ''}
                            onChange={(e) => setNotes((prev) => ({ ...prev, [step.id]: e.target.value }))}
                          />
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () => actOnStepAction(step.id, { decision: 'approve', notes: notes[step.id] ?? '' }),
                                  'Step approved.',
                                )
                              }
                            >
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () => actOnStepAction(step.id, { decision: 'changes_requested', notes: notes[step.id] ?? '' }),
                                  'Changes requested from the author.',
                                )
                              }
                            >
                              Request changes
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () => actOnStepAction(step.id, { decision: 'reject', notes: notes[step.id] ?? '' }),
                                  'Document rejected.',
                                )
                              }
                            >
                              Reject
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      {/* Supporting attachments (not part of the signed version) */}
      <Card>
        <CardHeader>
          <CardTitle>Supporting attachments</CardTitle>
          <CardDescription>Reference files kept with this document. They are not stamped or signed.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {attachments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No attachments yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {attachments.map((attachment) => (
                <li key={attachment.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">{attachment.file_name}</span>
                    <span className="text-xs text-muted-foreground">
                      {(attachment.file_size_bytes / 1024).toFixed(1)} KB · {formatRelativeTime(attachment.created_at)}
                    </span>
                  </span>
                  <span className="flex gap-1">
                    <Button type="button" variant="ghost" size="sm" onClick={() => void onViewAttachment(attachment)}>
                      <Eye className="h-4 w-4" aria-hidden /> View
                    </Button>
                    {canUploadAttachments && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${attachment.file_name}`}
                        onClick={() => setConfirm({ kind: 'delete-attachment', attachmentId: attachment.id })}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" aria-hidden />
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {canUploadAttachments && (
            <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
              <Field id="attFileInput" label="Add attachment (PDF/JPG/PNG/Word/Excel/PowerPoint ≤10 MB)">
                <Input
                  id="attFileInput"
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,.docx,.xlsx,.pptx"
                  onChange={(e) => setAttFile(e.target.files?.[0] ?? null)}
                />
              </Field>
              <Button type="button" size="sm" variant="outline" disabled={!attFile && !pendingAttachment} loading={attBusy} onClick={() => void onAddAttachment()}>
                {pendingAttachment ? 'Retry attachment' : 'Add attachment'}
              </Button>
              {pendingAttachment && (
                <Button type="button" size="sm" variant="ghost" disabled={attBusy} onClick={() => void onRetryAttachmentCleanup()}>
                  Retry safe cleanup
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Signatures + approvals evidence */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Signatures</CardTitle>
          </CardHeader>
          <CardContent>
            {signatures.length === 0 ? (
              <p className="text-sm text-muted-foreground">No signatures recorded yet.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {signatures.map((sig) => (
                  <li key={sig.id} className="rounded-lg border border-border p-3">
                    <p className="font-medium">
                      {sig.signer_name}
                      <span className="text-muted-foreground"> · {sig.signer_position}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {humanize(sig.method)} signature · {formatRelativeTime(sig.signed_at)} · hash{' '}
                      <span className="font-mono">{sig.document_hash.slice(0, 12)}…</span>
                      {sig.status === 'revoked' ? ' · REVOKED' : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Versions &amp; approvals</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ul className="space-y-1 text-sm">
              {versions.map((version) => (
                <li key={version.id} className="flex items-center justify-between gap-2 py-1">
                  <span>
                    v{version.version} · {version.file_name}
                    {version.id === currentVersion?.id ? ' (current)' : ''}
                  </span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void onView(version)}>
                    <Eye className="h-4 w-4" aria-hidden /> View
                  </Button>
                </li>
              ))}
            </ul>
            {approvals.length > 0 && (
              <ul className="space-y-2 border-t border-border pt-3 text-sm">
                {approvals.map((approval) => (
                  <li key={approval.id}>
                    <span className="font-medium">{humanize(approval.decision)}</span>{' '}
                    <span className="text-muted-foreground">· {formatRelativeTime(approval.acted_at)}</span>
                    {approval.notes && (
                      <span className="block text-xs text-muted-foreground">“{approval.notes}”</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={preview !== null}
        onClose={() => setPreview(null)}
        title={preview?.title ?? 'Preview'}
        className="sm:max-w-5xl"
        footer={
          <>
            <span className="mr-auto text-xs text-muted-foreground">
              {preview?.mime.startsWith('application/vnd.openxmlformats-officedocument.')
                ? 'Office preview link expires in 10 minutes — reopen to refresh.'
                : 'Signed link expires in 60 seconds — reopen to refresh.'}
            </span>
            {preview ? (
              <a
                href={preview.url}
                target="_blank"
                rel="noreferrer"
                className="focus-ring inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-surface-raised"
              >
                <Download className="h-4 w-4" aria-hidden />
                Open original
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            ) : null}
            <Button type="button" variant="outline" onClick={() => setPreview(null)}>
              Close
            </Button>
          </>
        }
      >
        {preview ? (
          preview.mime === 'application/pdf' ? (
            <iframe
              title={preview.title}
              src={preview.url}
              className="h-[70vh] w-full rounded-md border border-border bg-white"
            />
          ) : preview.mime.startsWith('application/vnd.openxmlformats-officedocument.') ? (
            // Word/Excel/PowerPoint: render via Google's embedded viewer so
            // users without Microsoft Office installed can still preview
            // inside RCA. The signed URL is fetched server-to-server by the
            // viewer (URL actions mint a longer-lived link for Office files).
            <iframe
              title={preview.title}
              src={`https://docs.google.com/viewer?url=${encodeURIComponent(preview.url)}&embedded=true`}
              className="h-[70vh] w-full rounded-md border border-border bg-white"
            />
          ) : preview.mime.startsWith('image/') ? (
            // Signed URL from our own Supabase Storage bucket.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview.url}
              alt={preview.title}
              className="max-h-[70vh] w-full rounded-md border border-border object-contain"
            />
          ) : (
            <div className="space-y-2 py-6 text-center">
              <p className="text-sm text-muted-foreground">
                Inline preview isn’t available for this file type.
              </p>
              <a
                href={preview.url}
                target="_blank"
                rel="noreferrer"
                className="focus-ring inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
              >
                <ExternalLink className="h-4 w-4" aria-hidden />
                Open original file
              </a>
            </div>
          )
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => void onConfirm()}
        title={
          confirm?.kind === 'sign'
            ? 'Sign this document version?'
            : confirm?.kind === 'issue'
              ? 'Issue this document?'
              : confirm?.kind === 'revoke'
                ? 'Revoke this document?'
                : confirm?.kind === 'delete-attachment'
                  ? 'Delete attachment?'
                  : 'Cancel this document?'
        }
        message={
          confirm?.kind === 'sign'
            ? 'Your verified signature will be stamped onto the current version and recorded with its SHA-256 hash. Signed versions cannot be changed afterwards — corrections require a new version and a fresh workflow.'
            : confirm?.kind === 'issue'
              ? 'The fully signed document becomes the issued record.'
              : confirm?.kind === 'revoke'
                ? 'Revocation is recorded with your reason and the document can no longer be relied on as issued. The signed copies and audit trail are preserved.'
                : confirm?.kind === 'delete-attachment'
                  ? 'The attachment file and its record will be permanently removed.'
                  : 'The document will be cancelled. Drafts and history are preserved.'
        }
        confirmLabel={
          confirm?.kind === 'sign'
            ? 'Sign document'
            : confirm?.kind === 'issue'
              ? 'Issue document'
              : confirm?.kind === 'revoke'
                ? 'Revoke document'
                : confirm?.kind === 'delete-attachment'
                  ? 'Delete attachment'
                  : 'Cancel document'
        }
        destructive={confirm?.kind === 'cancel' || confirm?.kind === 'revoke' || confirm?.kind === 'delete-attachment'}
        loading={busy}
        error={confirm ? error : null}
      />
    </div>
  );
}
