import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Download,
  Eye,
  FileText,
  Folder,
  Lock,
  Plus,
  Search,
  Upload,
  User,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { RcaLogo } from '@/components/shared/rca-logo';
import { LinkPagination } from '@/components/shared/link-pagination';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { formatDateTime, formatFileSize, formatFullName } from '@rca/shared';
import { DOCUMENT_STATUSES, type Document, type DocumentStatus } from '@rca/types';
import { humanize, STATUS_VARIANT } from './types';

export const metadata = { title: 'Documents' };

/**
 * Documents register — template layout, real DMS data.
 *
 * Stat tiles are exact counts over the caller's RLS-visible documents
 * (Approved = issued/fully signed; Pending Review = submitted/under
 * review). Tabs are All / Mine / Shared-with-me (ACL grants). The former
 * in-page approval/signing inboxes moved to /approvals, which now covers
 * those queues. The preview panel renders a typographic cover from the
 * real title/reference — the DMS stores files, not cover images — and
 * links to the document detail page where signed-URL download lives.
 */
const PAGE_SIZE = 10;

type TabKey = 'all' | 'mine' | 'shared';
type RangeKey = 'all' | '7' | '30' | '90';
const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: '7', label: 'Last 7 Days' },
  { value: '30', label: 'Last 30 Days' },
  { value: '90', label: 'Last 90 Days' },
];

type DocRow = Document & {
  category: { display_name: string; is_confidential: boolean } | null;
  department: { name: string } | null;
};

interface VersionLite {
  id: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
}

function fileKind(version: VersionLite | undefined): { label: string; className: string } {
  if (!version) return { label: '—', className: 'bg-secondary text-muted-foreground' };
  const ext = version.file_name.split('.').pop()?.toLowerCase() ?? '';
  if (version.mime_type === 'application/pdf' || ext === 'pdf') {
    return { label: 'PDF', className: 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400' };
  }
  if (version.mime_type.includes('word') || ['doc', 'docx'].includes(ext)) {
    return { label: 'W', className: 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300' };
  }
  if (version.mime_type.includes('sheet') || version.mime_type.includes('excel') || ['xls', 'xlsx', 'csv'].includes(ext)) {
    return { label: 'X', className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' };
  }
  if (version.mime_type.startsWith('image/')) {
    return { label: 'IMG', className: 'bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300' };
  }
  return { label: 'FILE', className: 'bg-secondary text-muted-foreground' };
}

function StatusChip({ status }: { status: DocumentStatus }) {
  const icon =
    status === 'issued' || status === 'fully_signed' ? (
      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
    ) : status === 'rejected' || status === 'changes_requested' || status === 'revoked' ? (
      <XCircle className="h-3.5 w-3.5" aria-hidden />
    ) : status === 'submitted' ||
      status === 'under_review' ||
      status === 'awaiting_signature' ||
      status === 'partially_signed' ? (
      <Clock3 className="h-3.5 w-3.5" aria-hidden />
    ) : (
      <FileText className="h-3.5 w-3.5" aria-hidden />
    );
  return (
    <Badge variant={STATUS_VARIANT[status]}>
      {icon}
      {humanize(status)}
    </Badge>
  );
}

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    q?: string;
    category?: string;
    status?: string;
    dept?: string;
    range?: string;
    page?: string;
    selected?: string;
  }>;
}) {
  const user = await requirePagePermission('documents.view');
  const params = await searchParams;

  const tab: TabKey = params.tab === 'mine' || params.tab === 'shared' ? params.tab : 'all';
  const query = (params.q ?? '').trim().slice(0, 120);
  const categoryFilter = params.category ?? '';
  const statusFilter = DOCUMENT_STATUSES.find((s) => s === params.status) ?? '';
  const deptFilter = params.dept ?? '';
  const range: RangeKey = RANGE_OPTIONS.some((o) => o.value === params.range)
    ? (params.range as RangeKey)
    : 'all';
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);

  const canCreate =
    hasPermission(user.profile, 'documents.create') ||
    hasPermission(user.profile, 'documents.configure');

  const supabase = await createClient();

  const [{ data: categoryRows }, { data: deptRows }, { data: headDeptRows }] = await Promise.all([
    supabase
      .from('document_categories')
      .select('id, display_name, is_confidential')
      .order('display_name', { ascending: true })
      .limit(100),
    supabase
      .from('departments')
      .select('id, name')
      .eq('is_active', true)
      .order('name', { ascending: true })
      .limit(100),
    supabase.from('departments').select('id').eq('head_id', user.id),
  ]);
  const categories = (categoryRows ?? []) as { id: string; display_name: string; is_confidential: boolean }[];
  const departmentOptions = (deptRows ?? []) as { id: string; name: string }[];
  const confidentialCategoryIds = categories.filter((c) => c.is_confidential).map((c) => c.id);

  // Shared-with-me document ids from ACL grants (user / role / department).
  const headedDeptIds = ((headDeptRows ?? []) as { id: string }[]).map((d) => d.id);
  const sharedDeptRefs = [
    ...new Set([user.profile.department_id, ...headedDeptIds].filter(Boolean) as string[]),
  ];
  const [aclUser, aclRole, aclDept] = await Promise.all([
    supabase
      .from('document_access_permissions')
      .select('document_id')
      .eq('grantee_kind', 'user')
      .eq('grantee_ref', user.id)
      .limit(500),
    supabase
      .from('document_access_permissions')
      .select('document_id')
      .eq('grantee_kind', 'role')
      .eq('grantee_ref', user.profile.role)
      .limit(500),
    sharedDeptRefs.length
      ? supabase
          .from('document_access_permissions')
          .select('document_id')
          .eq('grantee_kind', 'department')
          .in('grantee_ref', sharedDeptRefs)
          .limit(500)
      : Promise.resolve({ data: [] as { document_id: string }[] }),
  ]);
  const sharedIds = [
    ...new Set(
      [...(aclUser.data ?? []), ...(aclRole.data ?? []), ...(aclDept.data ?? [])].map(
        (r) => (r as { document_id: string }).document_id,
      ),
    ),
  ];

  const countDocs = async (
    parts: {
      statusIn?: DocumentStatus[];
      statusEq?: DocumentStatus;
      categoryIn?: string[];
      authorId?: string;
    } = {},
  ): Promise<{ count: number | null }> => {
    let q = supabase.from('documents').select('id', { count: 'exact', head: true });
    if (parts.statusIn) q = q.in('status', parts.statusIn);
    if (parts.statusEq) q = q.eq('status', parts.statusEq);
    if (parts.categoryIn) q = q.in('category_id', parts.categoryIn);
    if (parts.authorId) q = q.eq('author_id', parts.authorId);
    const { count } = await q;
    return { count };
  };
  const [totalCount, approvedCount, pendingCount, rejectedCount, confidentialCount, mineCount] =
    await Promise.all([
      countDocs(),
      countDocs({ statusIn: ['issued', 'fully_signed'] }),
      countDocs({ statusIn: ['submitted', 'under_review'] }),
      countDocs({ statusEq: 'rejected' }),
      confidentialCategoryIds.length
        ? countDocs({ categoryIn: confidentialCategoryIds })
        : Promise.resolve({ count: 0 }),
      countDocs({ authorId: user.id }),
    ]);

  // Filtered, paginated register read.
  let documents: DocRow[] = [];
  let total = 0;
  let loadError: string | null = null;
  const skipList = tab === 'shared' && sharedIds.length === 0;
  if (!skipList) {
    let listQuery = supabase
      .from('documents')
      .select('*, category:document_categories(display_name, is_confidential), department:departments(name)', {
        count: 'exact',
      })
      .order('updated_at', { ascending: false });

    if (tab === 'mine') listQuery = listQuery.eq('author_id', user.id);
    if (tab === 'shared') listQuery = listQuery.in('id', sharedIds);
    if (categoryFilter) listQuery = listQuery.eq('category_id', categoryFilter);
    if (statusFilter) listQuery = listQuery.eq('status', statusFilter);
    if (deptFilter) listQuery = listQuery.eq('department_id', deptFilter);
    if (range !== 'all') {
      const cutoff = new Date(Date.now() - Number(range) * 24 * 60 * 60 * 1000).toISOString();
      listQuery = listQuery.gte('created_at', cutoff);
    }
    if (query) {
      const pattern = `%${query.replace(/[%_,().]/g, ' ')}%`;
      listQuery = listQuery.or(`title.ilike.${pattern},reference_number.ilike.${pattern}`);
    }

    const { data, count, error } = await listQuery.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
    loadError = error?.message ?? null;
    total = count ?? 0;
    documents = (data ?? []) as unknown as DocRow[];
  }
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Current-version file info + author names for the visible rows (two-step
  // lookups avoid guessing PostgREST relationship names).
  const versionIds = documents.map((d) => d.current_version_id).filter(Boolean) as string[];
  const authorIds = [...new Set(documents.map((d) => d.author_id).filter(Boolean) as string[])];
  const [versionResult, authorResult] = await Promise.all([
    versionIds.length
      ? supabase.from('document_versions').select('id, file_name, mime_type, file_size_bytes').in('id', versionIds)
      : Promise.resolve({ data: [] as VersionLite[] }),
    authorIds.length
      ? supabase.from('profiles').select('id, first_name, last_name').in('id', authorIds)
      : Promise.resolve({ data: [] as { id: string; first_name: string; last_name: string }[] }),
  ]);
  const versionMap = new Map<string, VersionLite>();
  for (const v of (versionResult.data ?? []) as VersionLite[]) versionMap.set(v.id, v);
  const authorNames = new Map<string, string>();
  for (const a of (authorResult.data ?? []) as { id: string; first_name: string; last_name: string }[]) {
    authorNames.set(a.id, formatFullName(a.first_name, a.last_name));
  }

  const selectedDoc = documents.find((d) => d.id === params.selected) ?? documents[0] ?? null;
  const selectedVersion = selectedDoc?.current_version_id
    ? versionMap.get(selectedDoc.current_version_id)
    : undefined;

  const buildHref = (overrides: {
    tab?: TabKey;
    q?: string;
    category?: string;
    status?: string;
    dept?: string;
    range?: RangeKey;
    page?: number;
    selected?: string;
  }) => {
    const sp = new URLSearchParams();
    const nextTab = overrides.tab ?? tab;
    if (nextTab !== 'all') sp.set('tab', nextTab);
    const nextQ = overrides.q ?? query;
    if (nextQ) sp.set('q', nextQ);
    const nextCategory = overrides.category ?? categoryFilter;
    if (nextCategory) sp.set('category', nextCategory);
    const nextStatus = overrides.status ?? statusFilter;
    if (nextStatus) sp.set('status', nextStatus);
    const nextDept = overrides.dept ?? deptFilter;
    if (nextDept) sp.set('dept', nextDept);
    const nextRange = overrides.range ?? range;
    if (nextRange !== 'all') sp.set('range', nextRange);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    if (overrides.selected) sp.set('selected', overrides.selected);
    const qs = sp.toString();
    return qs ? `/documents?${qs}` : '/documents';
  };

  const tabs: { key: TabKey; label: string; count: number }[] = [
    { key: 'all', label: 'All Documents', count: totalCount.count ?? 0 },
    { key: 'mine', label: 'My Documents', count: mineCount.count ?? 0 },
    { key: 'shared', label: 'Shared with Me', count: sharedIds.length },
  ];

  const stats = [
    { label: 'Total Documents', value: totalCount.count ?? 0, icon: FileText, cardClass: 'bg-blue-50 dark:bg-blue-500/10', iconClass: 'bg-blue-600 text-white' },
    { label: 'Approved', value: approvedCount.count ?? 0, icon: CheckCircle2, cardClass: 'bg-emerald-50 dark:bg-emerald-500/10', iconClass: 'bg-emerald-600 text-white' },
    { label: 'Pending Review', value: pendingCount.count ?? 0, icon: Clock3, cardClass: 'bg-amber-50 dark:bg-amber-500/10', iconClass: 'bg-amber-500 text-white' },
    { label: 'Rejected', value: rejectedCount.count ?? 0, icon: XCircle, cardClass: 'bg-rose-50 dark:bg-rose-500/10', iconClass: 'bg-rose-600 text-white' },
    { label: 'Confidential', value: confidentialCount.count ?? 0, icon: Lock, cardClass: 'bg-violet-50 dark:bg-violet-500/10', iconClass: 'bg-violet-600 text-white' },
  ];

  const pagerParams: Record<string, string> = {};
  if (tab !== 'all') pagerParams.tab = tab;
  if (query) pagerParams.q = query;
  if (categoryFilter) pagerParams.category = categoryFilter;
  if (statusFilter) pagerParams.status = statusFilter;
  if (deptFilter) pagerParams.dept = deptFilter;
  if (range !== 'all') pagerParams.range = range;

  const selectClass =
    'rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus-ring';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <Folder className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Documents Management</h1>
            <p className="text-sm text-muted-foreground">Manage and access all RCA documents securely</p>
          </div>
        </div>
        {canCreate && (
          <ButtonLink href="/documents/new">
            <Upload className="h-4 w-4" aria-hidden />
            Upload Document
          </ButtonLink>
        )}
      </div>

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-3.5 p-4">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${stat.iconClass}`}>
                <stat.icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{stat.label}</p>
                <p className="text-2xl font-bold leading-tight tabular-nums">{stat.value}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Filters */}
      <form method="get" action="/documents" className="flex flex-wrap items-center gap-2">
        {tab !== 'all' && <input type="hidden" name="tab" value={tab} />}
        <label className="flex min-w-44 flex-1 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm sm:max-w-64">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search documents…"
            aria-label="Search documents"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
        <select name="category" defaultValue={categoryFilter || undefined} aria-label="Category" className={selectClass}>
          <option value="">All Categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.display_name}
            </option>
          ))}
        </select>
        <select name="status" defaultValue={statusFilter || undefined} aria-label="Status" className={selectClass}>
          <option value="">All Status</option>
          {DOCUMENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {humanize(s)}
            </option>
          ))}
        </select>
        <select name="dept" defaultValue={deptFilter || undefined} aria-label="Department" className={selectClass}>
          <option value="">All Departments</option>
          {departmentOptions.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
          <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden />
          <select name="range" defaultValue={range} aria-label="Date range" className="bg-transparent outline-none">
            {RANGE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700"
        >
          Search
        </button>
        <Link
          href="/documents"
          className="rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted"
        >
          Clear
        </Link>
      </form>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        {/* Register column */}
        <div className="min-w-0 space-y-4">
          <nav aria-label="Document ownership" className="flex flex-wrap gap-2">
            {tabs.map((t) => (
              <Link
                key={t.key}
                href={buildHref({ tab: t.key, page: 1 })}
                aria-current={t.key === tab ? 'page' : undefined}
                className={
                  t.key === tab
                    ? 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground'
                    : 'rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted'
                }
              >
                {t.label} ({t.count})
              </Link>
            ))}
          </nav>

          <Card>
            <CardContent className="p-0">
              {loadError ? (
                <div className="p-6">
                  <EmptyState icon={<FileText className="h-8 w-8" />} title="Could not load documents" description={loadError} />
                </div>
              ) : documents.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    icon={<FileText className="h-8 w-8" />}
                    title={
                      tab === 'mine'
                        ? 'You have not created any documents yet.'
                        : tab === 'shared'
                          ? 'Nothing has been shared with you yet.'
                          : 'No documents found'
                    }
                    description={
                      canCreate && tab === 'all' && !query
                        ? 'Upload the first document to start the approval and signing workflow.'
                        : 'Try a different search or filter.'
                    }
                    action={
                      canCreate && tab === 'all' && !query ? (
                        <ButtonLink href="/documents/new">
                          <Plus className="h-4 w-4" aria-hidden /> Upload document
                        </ButtonLink>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Document Title</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Department</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Date</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {documents.map((doc) => {
                          const kind = fileKind(doc.current_version_id ? versionMap.get(doc.current_version_id) : undefined);
                          const isSelected = selectedDoc?.id === doc.id;
                          return (
                            <TableRow key={doc.id} className={isSelected ? 'bg-primary/5' : undefined}>
                              <TableCell>
                                <span className="flex items-center gap-3">
                                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold ${kind.className}`}>
                                    {kind.label}
                                  </span>
                                  <span className="min-w-0">
                                    <Link href={buildHref({ selected: doc.id })} className="focus-ring block truncate rounded font-medium hover:text-primary">
                                      {doc.title}
                                    </Link>
                                    <span className="block truncate text-xs text-muted-foreground">
                                      {doc.reference_number ?? doc.category?.display_name ?? ''}
                                    </span>
                                  </span>
                                </span>
                              </TableCell>
                              <TableCell>
                                {doc.category ? (
                                  <Badge variant={doc.category.is_confidential ? 'danger' : 'info'}>
                                    {doc.category.is_confidential && <Lock className="h-3 w-3" aria-hidden />}
                                    {doc.category.display_name}
                                  </Badge>
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </TableCell>
                              <TableCell className="text-muted-foreground">{doc.department?.name ?? '—'}</TableCell>
                              <TableCell>
                                <StatusChip status={doc.status} />
                              </TableCell>
                              <TableCell className="whitespace-nowrap text-muted-foreground">
                                {formatDateTime(doc.updated_at)}
                              </TableCell>
                              <TableCell className="text-right">
                                <Link
                                  href={`/documents/${doc.id}`}
                                  aria-label={`View ${doc.title}`}
                                  title="View document"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
                                >
                                  <Eye className="h-4 w-4" aria-hidden />
                                </Link>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                  <LinkPagination
                    page={page}
                    totalPages={totalPages}
                    total={total}
                    pageSize={PAGE_SIZE}
                    basePath="/documents"
                    params={pagerParams}
                    label="documents"
                  />
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Preview column */}
        <Card className="overflow-hidden xl:sticky xl:top-24">
          <CardHeader className="bg-primary-950">
            <CardTitle className="flex items-center justify-between text-white">
              Document Preview
              {selectedDoc && (
                <Link href={`/documents/${selectedDoc.id}`} aria-label="Open full document" className="rounded hover:text-white/80">
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 pt-4">
            {selectedDoc ? (
              <>
                <div className="rounded-xl border border-border bg-white p-5 dark:bg-surface">
                  <RcaLogo tone="fixedDark" />
                  <p className="mt-8 text-center text-xl font-bold leading-snug text-primary-950 dark:text-foreground">
                    {selectedDoc.title}
                  </p>
                  {selectedDoc.reference_number && (
                    <p className="mt-1 text-center text-sm text-muted-foreground">{selectedDoc.reference_number}</p>
                  )}
                  <div className="mt-8 flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
                    <span>{selectedDoc.category?.display_name ?? 'Uncategorised'}</span>
                    <StatusChip status={selectedDoc.status} />
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  {(() => {
                    const kind = fileKind(selectedVersion);
                    return (
                      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold ${kind.className}`}>
                        {kind.label}
                      </span>
                    );
                  })()}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {selectedVersion ? selectedVersion.file_name : 'No file uploaded yet'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {selectedVersion ? formatFileSize(selectedVersion.file_size_bytes) : 'Upload a version from the document page'}
                    </p>
                  </div>
                  <ButtonLink href={`/documents/${selectedDoc.id}`} variant="outline" size="sm" className="shrink-0">
                    <Download className="h-4 w-4" aria-hidden />
                    Open
                  </ButtonLink>
                </div>

                <div>
                  <p className="mb-2 text-sm font-semibold">Document Details</p>
                  <dl className="space-y-2 text-sm">
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 text-muted-foreground">Category:</dt>
                      <dd className="flex items-center gap-1.5 font-medium">
                        {selectedDoc.category?.is_confidential && <Lock className="h-3.5 w-3.5 text-destructive" aria-hidden />}
                        {selectedDoc.category?.display_name ?? '—'}
                      </dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 text-muted-foreground">Department:</dt>
                      <dd className="font-medium">{selectedDoc.department?.name ?? '—'}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="flex w-28 shrink-0 items-center gap-1.5 text-muted-foreground">
                        <User className="h-3.5 w-3.5" aria-hidden /> Uploaded By:
                      </dt>
                      <dd className="font-medium">
                        {selectedDoc.author_id ? (authorNames.get(selectedDoc.author_id) ?? '—') : '—'}
                      </dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 text-muted-foreground">Upload Date:</dt>
                      <dd className="font-medium">{formatDateTime(selectedDoc.created_at)}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 text-muted-foreground">Reference:</dt>
                      <dd className="font-medium">{selectedDoc.reference_number ?? '—'}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-28 shrink-0 text-muted-foreground">Status:</dt>
                      <dd>
                        <StatusChip status={selectedDoc.status} />
                      </dd>
                    </div>
                  </dl>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Select a document to preview it.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
