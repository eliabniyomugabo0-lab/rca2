import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { hasPermission, requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient, hasServiceRoleKey } from '@/lib/supabase/admin';
import { formatDate, isStepUnlocked } from '@rca/shared';
import type {
  DocumentApproval,
  DocumentSignature,
  DocumentStep,
  DocumentVersion,
} from '@rca/types';
import { DocumentActions, type EnrichedStep } from './document-actions';
import { humanize, STATUS_VARIANT, type DocumentListRow } from '../types';

export const metadata = { title: 'Document' };

export default async function DocumentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await requireUser();
  const supabase = await createClient();

  const { data: docData } = await supabase
    .from('documents')
    .select('*, category:document_categories(display_name, is_confidential), department:departments(name)')
    .eq('id', id)
    .maybeSingle();
  if (!docData) notFound();
  const doc = docData as unknown as DocumentListRow;

  const [{ data: versionRows }, { data: stepRows }, { data: approvalRows }, { data: signatureRows }, { data: attachmentRows }, { data: headDeptRows }] =
    await Promise.all([
      supabase.from('document_versions').select('*').eq('document_id', id).order('version', { ascending: false }),
      supabase.from('document_steps').select('*').eq('document_id', id).order('seq', { ascending: true }),
      supabase.from('document_approvals').select('*').eq('document_id', id).order('acted_at', { ascending: false }),
      supabase.from('document_signatures').select('*').eq('document_id', id).order('signed_at', { ascending: true }),
      supabase.from('document_attachments').select('*').eq('document_id', id).order('created_at', { ascending: false }),
      supabase.from('departments').select('id').eq('head_id', user.id),
    ]);

  const versions = (versionRows ?? []) as DocumentVersion[];
  const stepsRaw = (stepRows ?? []) as DocumentStep[];
  const approvals = (approvalRows ?? []) as DocumentApproval[];
  const signatures = (signatureRows ?? []) as DocumentSignature[];
  const attachments = (attachmentRows ?? []) as import('@rca/types').DocumentAttachment[];
  const currentVersion = versions.find((v) => v.id === doc.current_version_id) ?? null;

  const headedDeptIds = new Set(((headDeptRows ?? []) as { id: string }[]).map((d) => d.id));
  const isAssignee = (step: DocumentStep) => {
    if (step.assignee_kind === 'user') return step.assignee_ref === user.id;
    if (step.assignee_kind === 'role') return step.assignee_ref === user.profile.role;
    return step.assignee_ref === user.profile.department_id || headedDeptIds.has(step.assignee_ref);
  };

  const steps: EnrichedStep[] = stepsRaw.map((step) => ({
    ...step,
    mine: isAssignee(step),
    unlocked: isStepUnlocked(stepsRaw, step),
  }));

  const isAuthor = doc.author_id === user.id;
  const canConfigure = hasPermission(user.profile, 'documents.configure');
  const canSubmit =
    (isAuthor || canConfigure) &&
    ['draft', 'changes_requested', 'rejected'].includes(doc.status) &&
    currentVersion !== null;

  // Issue authority: configurators, or a category 'issue' grant holder.
  let canIssue = canConfigure && doc.status === 'fully_signed';
  if (!canIssue && doc.status === 'fully_signed' && hasServiceRoleKey()) {
    const admin = createAdminClient();
    const { data: grants } = await admin
      .from('signing_authority_grants')
      .select('grantee_kind, grantee_ref')
      .eq('category_id', doc.category_id)
      .eq('action', 'issue');
    canIssue = (grants ?? []).some((g: { grantee_kind: string; grantee_ref: string }) =>
      g.grantee_kind === 'user'
        ? g.grantee_ref === user.id
        : g.grantee_kind === 'role'
          ? g.grantee_ref === user.profile.role
          : g.grantee_ref === user.profile.department_id || headedDeptIds.has(g.grantee_ref),
    );
  }

  const canCancel =
    (isAuthor || canConfigure) &&
    !['issued', 'revoked', 'superseded', 'cancelled'].includes(doc.status);
  const canRevoke =
    canConfigure && (doc.status === 'issued' || doc.status === 'fully_signed');

  return (
    <div className="space-y-6">
      <PageHeader
        title={doc.title}
        description={doc.reference_number ?? undefined}
        breadcrumb={[{ label: 'Documents', href: '/documents' }]}
      />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={STATUS_VARIANT[doc.status]}>{humanize(doc.status)}</Badge>
        {doc.category && <Badge variant="secondary">{doc.category.display_name}</Badge>}
        {doc.category?.is_confidential && <Badge variant="warning">Confidential</Badge>}
        <Badge variant="outline">{humanize(doc.source)}</Badge>
        {doc.department && <Badge variant="outline">{doc.department.name}</Badge>}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reference</dt>
              <dd className="mt-0.5 font-mono">{doc.reference_number ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Created</dt>
              <dd className="mt-0.5">{formatDate(doc.created_at)}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Submitted</dt>
              <dd className="mt-0.5">{doc.submitted_at ? formatDate(doc.submitted_at) : 'Not submitted'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Issued</dt>
              <dd className="mt-0.5">{doc.issued_at ? formatDate(doc.issued_at) : 'Not issued'}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <DocumentActions
        document={{ id: doc.id, title: doc.title, status: doc.status, author_id: doc.author_id }}
        versions={versions}
        steps={steps}
        signatures={signatures}
        approvals={approvals}
        attachments={attachments}
        currentVersion={currentVersion}
        canSubmit={canSubmit}
        canIssue={canIssue}
        canCancel={canCancel}
        canRevoke={canRevoke}
        canUploadAttachments={isAuthor || canConfigure}
      />
    </div>
  );
}
