import {
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  FileSignature,
  FileText,
  Hash,
  Inbox,
  Package,
  PenLine,
  Search,
  ShieldCheck,
  User,
  Users,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  INVENTORY_TRANSACTION_LABELS,
  formatDateTime,
  formatFullName,
} from '@rca/shared';
import type {
  DocumentApproval,
  DocumentSignature,
  DocumentStatus,
  DocumentStep,
  InventoryTransactionType,
} from '@rca/types';
import { humanize, STATUS_VARIANT } from '../documents/types';
import { ApprovalActions } from './approval-actions';

export const metadata = { title: 'Approvals & Signatures' };

/**
 * Approvals & Signatures inbox — template layout, real queues.
 *
 * One unified list fed by the queues that actually exist: document workflow
 * steps assigned to the caller, the caller's recorded document decisions,
 * the caller's signatures, and pending inventory-transaction approvals.
 * Tabs/counts are computed from those rows (no fabricated totals or deltas);
 * Approve/Reject/Sign call the same server actions as the detail pages.
 * Stock-request approvals live on /inventory/requests (their decision needs
 * per-item quantities) and join this inbox once migration 00010 is applied
 * to the hosted project.
 */
type TabKey = 'pending' | 'approved' | 'rejected' | 'signed';
const TABS: TabKey[] = ['pending', 'approved', 'rejected', 'signed'];
const TAB_LABELS: Record<TabKey, string> = {
  pending: 'Pending Approvals',
  approved: 'Approved',
  rejected: 'Rejected',
  signed: 'Signed',
};

type RangeKey = 'all' | '7' | '30' | '90';
const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: '7', label: 'Last 7 Days' },
  { value: '30', label: 'Last 30 Days' },
  { value: '90', label: 'Last 90 Days' },
];

const PAGE_SIZE = 5;

type StepRow = DocumentStep & {
  document: {
    id: string;
    title: string;
    reference_number: string | null;
    status: DocumentStatus;
    author_id: string | null;
    department: { name: string } | null;
  } | null;
};

type DecisionRow = DocumentApproval & {
  document: {
    id: string;
    title: string;
    reference_number: string | null;
    status: DocumentStatus;
    author_id: string | null;
    department: { name: string } | null;
  } | null;
};

type SignatureJoinRow = DocumentSignature & {
  document: { id: string; title: string; reference_number: string | null; status: DocumentStatus } | null;
};

interface TransactionRow {
  id: string;
  item_id: string;
  type: string;
  quantity: number;
  status: string;
  notes: string | null;
  created_at: string;
  performed: { first_name: string; last_name: string } | null;
  approver: { first_name: string; last_name: string } | null;
}

interface ApprovalItem {
  key: string;
  tab: TabKey;
  kind: 'document-step' | 'document-decision' | 'transaction' | 'signature';
  moduleLabel: string;
  refLabel: string;
  title: string;
  subtitle: string;
  requestedBy: string | null;
  departmentName: string | null;
  dateISO: string;
  statusLabel: string;
  href: string;
  documentId?: string;
  stepId?: string;
  stepKind?: string;
  transactionId?: string;
  notes?: string | null;
  docStatus?: DocumentStatus;
}

interface WorkflowStep {
  label: string;
  state: 'done' | 'current' | 'todo' | 'failed';
}

function workflowFor(item: ApprovalItem, realSteps: DocumentStep[]): WorkflowStep[] {
  if ((item.kind === 'document-step' || item.kind === 'document-decision') && realSteps.length > 0) {
    let seenCurrent = false;
    return realSteps.map((step) => {
      if (step.status === 'approved' || step.status === 'signed') {
        return { label: step.title, state: 'done' as const };
      }
      if (step.status === 'rejected' || step.status === 'changes_requested') {
        return { label: step.title, state: 'failed' as const };
      }
      if (step.status === 'pending' && !seenCurrent) {
        seenCurrent = true;
        return { label: step.title, state: 'current' as const };
      }
      return { label: step.title, state: 'todo' as const };
    });
  }
  if (item.kind === 'signature') {
    return [
      { label: 'Requested', state: 'done' },
      { label: 'Signed', state: 'done' },
      { label: 'Issued', state: item.docStatus === 'issued' ? 'done' : 'todo' },
    ];
  }
  if (item.kind === 'transaction') {
    if (item.tab === 'pending') {
      return [
        { label: 'Requested', state: 'done' },
        { label: 'Pending Approval', state: 'current' },
        { label: 'Decided', state: 'todo' },
      ];
    }
    return [
      { label: 'Requested', state: 'done' },
      { label: 'Pending Approval', state: 'done' },
      { label: item.tab === 'rejected' ? 'Rejected' : 'Approved', state: item.tab === 'rejected' ? 'failed' : 'done' },
    ];
  }
  return [
    { label: 'Requested', state: 'done' },
    { label: item.statusLabel, state: item.tab === 'rejected' ? 'failed' : 'done' },
  ];
}

const DOCUMENT_JOIN =
  'document:documents(id, title, reference_number, status, author_id, department:departments(name))';

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; range?: string; page?: string; selected?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;

  const canApprove = hasPermission(user.profile, 'documents.approve');
  const canSign = hasPermission(user.profile, 'documents.sign');
  const canDocuments = canApprove || canSign;
  const canInventoryApprove = hasPermission(user.profile, 'inventory.approve');
  const canCreateDocument = hasPermission(user.profile, 'documents.create');

  const tab: TabKey = TABS.find((value) => value === params.tab) ?? 'pending';
  const range: RangeKey = RANGE_OPTIONS.some((o) => o.value === params.range)
    ? (params.range as RangeKey)
    : 'all';
  const query = (params.q ?? '').trim();
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);

  const buildHref = (overrides: { tab?: TabKey; range?: RangeKey; q?: string; page?: number; selected?: string }) => {
    const sp = new URLSearchParams();
    const nextTab = overrides.tab ?? tab;
    if (nextTab !== 'pending') sp.set('tab', nextTab);
    const nextRange = overrides.range ?? range;
    if (nextRange !== 'all') sp.set('range', nextRange);
    const nextQ = overrides.q ?? query;
    if (nextQ) sp.set('q', nextQ);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    const nextSelected = overrides.selected;
    if (nextSelected) sp.set('selected', nextSelected);
    const qs = sp.toString();
    return qs ? `/approvals?${qs}` : '/approvals';
  };

  if (!canDocuments && !canInventoryApprove) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <ShieldCheck className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Approvals &amp; Signatures</h1>
            <p className="text-sm text-muted-foreground">Manage approval requests and digital signatures</p>
          </div>
        </div>
        <EmptyState
          title="Nothing is assigned to you"
          description="Approval and signing steps appear here once an administrator grants you that authority for a document category."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const items: ApprovalItem[] = [];
  const authorIds = new Set<string>();

  // --- Document workflow steps assigned to the caller (pending) ---
  let pendingSteps: StepRow[] = [];
  if (canDocuments) {
    const [{ data: stepRows }, { data: headDepts }] = await Promise.all([
      supabase
        .from('document_steps')
        .select(`*, ${DOCUMENT_JOIN}`)
        .eq('status', 'pending')
        .order('seq', { ascending: true })
        .limit(300),
      supabase.from('departments').select('id').eq('head_id', user.id),
    ]);
    const headed = new Set(((headDepts ?? []) as { id: string }[]).map((d) => d.id));
    pendingSteps = ((stepRows ?? []) as unknown as StepRow[]).filter((step) => {
      if (step.assignee_kind === 'user') return step.assignee_ref === user.id;
      if (step.assignee_kind === 'role') return step.assignee_ref === user.profile.role;
      return step.assignee_ref === user.profile.department_id || headed.has(step.assignee_ref);
    });
    for (const step of pendingSteps) {
      if (step.document?.author_id) authorIds.add(step.document.author_id);
    }
  }

  // --- Caller's recorded document decisions (approved / rejected) ---
  let decisionRows: DecisionRow[] = [];
  if (canDocuments) {
    const { data } = await supabase
      .from('document_approvals')
      .select(`*, ${DOCUMENT_JOIN}`)
      .eq('actor_id', user.id)
      .order('acted_at', { ascending: false })
      .limit(200);
    decisionRows = (data ?? []) as unknown as DecisionRow[];
    for (const row of decisionRows) {
      if (row.document?.author_id) authorIds.add(row.document.author_id);
    }
  }

  // --- Caller's signatures ---
  let signatureRows: SignatureJoinRow[] = [];
  if (canSign) {
    const { data } = await supabase
      .from('document_signatures')
      .select('*, document:documents(id, title, reference_number, status)')
      .eq('signer_id', user.id)
      .eq('status', 'valid')
      .order('signed_at', { ascending: false })
      .limit(200);
    signatureRows = (data ?? []) as unknown as SignatureJoinRow[];
  }

  // --- Inventory transaction approvals ---
  let pendingTransactions: TransactionRow[] = [];
  let approvedTransactions: TransactionRow[] = [];
  let rejectedTransactions: TransactionRow[] = [];
  const itemLookup = new Map<string, { name: string; code: string; unit: string }>();
  if (canInventoryApprove) {
    const txSelect = `id, item_id, type, quantity, status, notes, created_at,
      performed:profiles!inventory_transactions_performed_by_fkey(first_name, last_name),
      approver:profiles!inventory_transactions_approved_by_fkey(first_name, last_name)`;
    const [pendingTx, approvedTx, rejectedTx] = await Promise.all([
      supabase
        .from('inventory_transactions')
        .select(txSelect)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(200),
      supabase
        .from('inventory_transactions')
        .select(txSelect)
        .eq('status', 'approved')
        .eq('approved_by', user.id)
        .order('created_at', { ascending: false })
        .limit(200),
      supabase
        .from('inventory_transactions')
        .select(txSelect)
        .eq('status', 'rejected')
        .order('created_at', { ascending: false })
        .limit(200),
    ]);
    pendingTransactions = ((pendingTx.data ?? []) as unknown as TransactionRow[]).filter(
      (row) => row.type !== 'issuance',
    );
    approvedTransactions = (approvedTx.data ?? []) as unknown as TransactionRow[];
    rejectedTransactions = (rejectedTx.data ?? []) as unknown as TransactionRow[];

    const itemIds = [
      ...new Set([...pendingTransactions, ...approvedTransactions, ...rejectedTransactions].map((r) => r.item_id)),
    ];
    if (itemIds.length > 0) {
      const { data: itemRows } = await supabase
        .from('inventory_items')
        .select('id, name, code, unit')
        .in('id', itemIds);
      for (const row of (itemRows ?? []) as { id: string; name: string; code: string; unit: string }[]) {
        itemLookup.set(row.id, row);
      }
    }
  }

  // Author display names for document items.
  const authorNames = new Map<string, string>();
  if (authorIds.size > 0) {
    const { data: authorRows } = await supabase
      .from('profiles')
      .select('id, first_name, last_name')
      .in('id', [...authorIds]);
    for (const row of (authorRows ?? []) as { id: string; first_name: string; last_name: string }[]) {
      authorNames.set(row.id, formatFullName(row.first_name, row.last_name));
    }
  }
  const authorName = (id: string | null | undefined) => (id ? (authorNames.get(id) ?? null) : null);

  for (const step of pendingSteps) {
    items.push({
      key: `document-step:${step.id}`,
      tab: 'pending',
      kind: 'document-step',
      moduleLabel: 'Documents',
      refLabel: step.document?.reference_number ?? 'Document',
      title: step.document?.title ?? 'Document',
      subtitle: `${step.title} · ${humanize(step.kind)}`,
      requestedBy: authorName(step.document?.author_id),
      departmentName: step.document?.department?.name ?? null,
      dateISO: step.created_at,
      statusLabel: step.kind === 'sign' ? 'Awaiting signature' : 'Pending Approval',
      href: `/documents/${step.document_id}`,
      documentId: step.document_id,
      stepId: step.id,
      stepKind: step.kind,
      docStatus: step.document?.status,
    });
  }

  for (const row of decisionRows) {
    if (row.decision === 'review') continue;
    const approved = row.decision === 'approve';
    items.push({
      key: `document-decision:${row.id}`,
      tab: approved ? 'approved' : 'rejected',
      kind: 'document-decision',
      moduleLabel: 'Documents',
      refLabel: row.document?.reference_number ?? 'Document',
      title: row.document?.title ?? 'Document',
      subtitle: approved ? 'Approved by you' : row.decision === 'reject' ? 'Rejected by you' : 'Changes requested by you',
      requestedBy: authorName(row.document?.author_id),
      departmentName: row.document?.department?.name ?? null,
      dateISO: row.acted_at,
      statusLabel: approved ? 'Approved' : row.decision === 'reject' ? 'Rejected' : 'Changes requested',
      href: `/documents/${row.document_id}`,
      documentId: row.document_id,
      notes: row.notes,
      docStatus: row.document?.status,
    });
  }

  for (const row of signatureRows) {
    items.push({
      key: `signature:${row.id}`,
      tab: 'signed',
      kind: 'signature',
      moduleLabel: 'Documents',
      refLabel: row.document?.reference_number ?? 'Document',
      title: row.document?.title ?? 'Document',
      subtitle: `Signed · ${humanize(row.method)}`,
      requestedBy: row.signer_name,
      departmentName: null,
      dateISO: row.signed_at,
      statusLabel: 'Signed',
      href: `/documents/${row.document_id}`,
      documentId: row.document_id,
      docStatus: row.document?.status,
    });
  }

  const txItem = (row: TransactionRow, tabKey: TabKey, statusLabel: string): ApprovalItem => {
    const item = itemLookup.get(row.item_id);
    const typeLabel = INVENTORY_TRANSACTION_LABELS[row.type as InventoryTransactionType] ?? row.type;
    return {
      key: `transaction:${row.id}`,
      tab: tabKey,
      kind: 'transaction',
      moduleLabel: 'Inventory',
      refLabel: item?.code ?? typeLabel,
      title: `${typeLabel} · ${row.quantity} unit${row.quantity === 1 ? '' : 's'}`,
      subtitle: item ? `${item.name} (${item.code})` : typeLabel,
      requestedBy: row.performed ? formatFullName(row.performed.first_name, row.performed.last_name) : null,
      departmentName: null,
      dateISO: row.created_at,
      statusLabel,
      href: `/inventory/${row.item_id}`,
      transactionId: row.id,
      notes: row.notes,
    };
  };
  for (const row of pendingTransactions) items.push(txItem(row, 'pending', 'Pending Approval'));
  for (const row of approvedTransactions) items.push(txItem(row, 'approved', 'Approved'));
  for (const row of rejectedTransactions) items.push(txItem(row, 'rejected', 'Rejected'));

  // Date-range filter applies before tab counts and search.
  const rangeCutoff =
    range === 'all' ? null : new Date(Date.now() - Number(range) * 24 * 60 * 60 * 1000).toISOString();
  const inRange = rangeCutoff ? items.filter((i) => i.dateISO >= rangeCutoff) : items;

  const counts: Record<TabKey, number> = { pending: 0, approved: 0, rejected: 0, signed: 0 };
  for (const item of inRange) counts[item.tab] += 1;

  const searched = query
    ? inRange.filter((i) =>
        `${i.title} ${i.subtitle} ${i.refLabel} ${i.requestedBy ?? ''}`.toLowerCase().includes(query.toLowerCase()),
      )
    : inRange;

  const tabItems = searched
    .filter((i) => i.tab === tab)
    .sort((a, b) => b.dateISO.localeCompare(a.dateISO));
  const totalPages = Math.max(1, Math.ceil(tabItems.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = tabItems.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const selectedItem =
    pageItems.find((i) => i.key === params.selected) ?? pageItems[0] ?? null;

  // Real workflow steps + latest approval note for a selected document.
  let realSteps: DocumentStep[] = [];
  let latestNote: string | null = null;
  if (selectedItem?.documentId) {
    const [{ data: stepData }, { data: approvalData }] = await Promise.all([
      supabase
        .from('document_steps')
        .select('*')
        .eq('document_id', selectedItem.documentId)
        .order('seq', { ascending: true }),
      supabase
        .from('document_approvals')
        .select('notes')
        .eq('document_id', selectedItem.documentId)
        .order('acted_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    realSteps = (stepData ?? []) as DocumentStep[];
    latestNote = (approvalData as { notes: string | null } | null)?.notes ?? null;
  }

  const stats: { label: string; value: number; sub: string; icon: typeof FileText; cardClass: string; iconClass: string }[] = [
    {
      label: 'Pending Approvals',
      value: counts.pending,
      sub: 'Needs your action',
      icon: FileText,
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      label: 'Approved',
      value: counts.approved,
      sub: 'Decisions completed',
      icon: CheckCircle2,
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      label: 'Rejected',
      value: counts.rejected,
      sub: 'Returned requests',
      icon: XCircle,
      cardClass: 'bg-rose-50 dark:bg-rose-500/10',
      iconClass: 'bg-rose-600 text-white',
    },
    {
      label: 'Signed Documents',
      value: counts.signed,
      sub: 'Your signatures',
      icon: FileSignature,
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
  ];

  const emptyText: Record<TabKey, string> = {
    pending: 'Nothing is waiting for your approval.',
    approved: 'No approvals recorded yet.',
    rejected: 'No rejected requests yet.',
    signed: 'You have not signed any documents yet.',
  };

  const statusBadge = (item: ApprovalItem) => {
    if (item.tab === 'pending') return <Badge variant="warning">{item.statusLabel}</Badge>;
    if (item.tab === 'rejected') return <Badge variant="danger">{item.statusLabel}</Badge>;
    return <Badge variant="success">{item.statusLabel}</Badge>;
  };

  const itemIcon = (item: ApprovalItem) =>
    item.kind === 'transaction'
      ? { Icon: Package, tile: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' }
      : item.kind === 'signature'
        ? { Icon: PenLine, tile: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300' }
        : { Icon: FileText, tile: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300' };

  const workflow = selectedItem ? workflowFor(selectedItem, realSteps) : [];
  const comments = selectedItem?.notes ?? latestNote;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <ShieldCheck className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Approvals &amp; Signatures</h1>
            <p className="text-sm text-muted-foreground">Manage approval requests and digital signatures</p>
          </div>
        </div>
        {canCreateDocument && (
          <ButtonLink href="/documents/new">
            New Document
          </ButtonLink>
        )}
      </div>

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-4 p-5">
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${stat.iconClass}`}>
                <stat.icon className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-3xl font-bold leading-none">{stat.value}</p>
                <p className="mt-1.5 truncate text-sm font-medium">{stat.label}</p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Clock3 className="h-3 w-3" aria-hidden />
                  {stat.sub}
                </p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* List column */}
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label="Approval queues" className="flex flex-wrap gap-2">
              {TABS.map((t) => (
                <Link
                  key={t}
                  href={buildHref({ tab: t, page: 1 })}
                  aria-current={t === tab ? 'page' : undefined}
                  className={
                    t === tab
                      ? 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground'
                      : 'rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted'
                  }
                >
                  {TAB_LABELS[t]} ({counts[t]})
                </Link>
              ))}
            </nav>
            <form method="get" action="/approvals" className="ml-auto flex flex-wrap items-center gap-2">
              <input type="hidden" name="tab" value={tab} />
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
              <label className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
                <input
                  type="search"
                  name="q"
                  defaultValue={query}
                  placeholder="Search…"
                  aria-label="Search approvals"
                  className="w-36 bg-transparent outline-none placeholder:text-muted-foreground"
                />
              </label>
              <button
                type="submit"
                className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700"
              >
                Apply
              </button>
            </form>
          </div>

          {pageItems.length === 0 ? (
            <Card>
              <CardContent className="p-6">
                <EmptyState
                  icon={<Inbox className="h-8 w-8" />}
                  title={query ? 'No matches for your search' : emptyText[tab]}
                  description={query ? 'Try a different search term or date range.' : undefined}
                />
              </CardContent>
            </Card>
          ) : (
            <ul className="space-y-3">
              {pageItems.map((item) => {
                const { Icon, tile } = itemIcon(item);
                const isSelected = selectedItem?.key === item.key;
                return (
                  <li
                    key={item.key}
                    className={`rounded-2xl border bg-surface p-4 shadow-sm transition-colors ${
                      isSelected ? 'border-primary ring-1 ring-primary' : 'border-border'
                    }`}
                  >
                    <div className="flex flex-wrap items-start gap-3">
                      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tile}`}>
                        <Icon className="h-5 w-5" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <Link href={buildHref({ selected: item.key })} className="focus-ring rounded">
                          <span className="block truncate font-semibold">{item.title}</span>
                        </Link>
                        <p className="truncate text-sm text-muted-foreground">{item.subtitle}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Building2 className="h-3 w-3" aria-hidden />
                            {item.moduleLabel}
                          </span>
                          {item.requestedBy && (
                            <span>
                              • {item.kind === 'signature' ? 'Signed by' : item.kind === 'transaction' ? 'Performed by' : 'Requested by'}:{' '}
                              {item.requestedBy}
                            </span>
                          )}
                          <span className="flex items-center gap-1">
                            <Hash className="h-3 w-3" aria-hidden />
                            {item.refLabel}
                          </span>
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                          {formatDateTime(item.dateISO)}
                        </span>
                        <span className="flex flex-wrap justify-end gap-2">
                          <ButtonLink href={item.href} variant="outline" size="sm">
                            <Eye className="h-4 w-4" aria-hidden />
                            View
                          </ButtonLink>
                          {item.tab === 'pending' && item.stepId && (
                            <ApprovalActions
                              target={{ kind: 'document-step', stepId: item.stepId, stepKind: item.stepKind ?? '' }}
                            />
                          )}
                          {item.tab === 'pending' && item.transactionId && (
                            <ApprovalActions target={{ kind: 'transaction', transactionId: item.transactionId }} />
                          )}
                        </span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
            <p>
              Showing {tabItems.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}–
              {Math.min(safePage * PAGE_SIZE, tabItems.length)} of {tabItems.length} approvals
            </p>
            <div className="flex items-center gap-1.5">
              {safePage > 1 ? (
                <Link href={buildHref({ page: safePage - 1 })} aria-label="Previous page" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </Link>
              ) : (
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-border opacity-40" aria-hidden>
                  <ChevronLeft className="h-4 w-4" />
                </span>
              )}
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                <Link
                  key={p}
                  href={buildHref({ page: p })}
                  aria-current={p === safePage ? 'page' : undefined}
                  className={
                    p === safePage
                      ? 'flex h-8 w-8 items-center justify-center rounded-lg bg-primary font-semibold text-primary-foreground'
                      : 'flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted'
                  }
                >
                  {p}
                </Link>
              ))}
              {safePage < totalPages ? (
                <Link href={buildHref({ page: safePage + 1 })} aria-label="Next page" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </Link>
              ) : (
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-border opacity-40" aria-hidden>
                  <ChevronRight className="h-4 w-4" />
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Details column */}
        <Card className="xl:sticky xl:top-24">
          <CardHeader className="rounded-t-2xl bg-primary-950">
            <CardTitle className="text-white">Request Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 pt-5">
            {selectedItem ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    {(() => {
                      const { Icon, tile } = itemIcon(selectedItem);
                      return (
                        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tile}`}>
                          <Icon className="h-5 w-5" aria-hidden />
                        </span>
                      );
                    })()}
                    <div className="min-w-0">
                      <p className="font-semibold">{selectedItem.title}</p>
                      <p className="text-sm text-muted-foreground">{selectedItem.subtitle}</p>
                    </div>
                  </div>
                  {statusBadge(selectedItem)}
                </div>

                <dl className="space-y-2.5 text-sm">
                  <div className="flex gap-3">
                    <dt className="w-28 shrink-0 text-muted-foreground">Module:</dt>
                    <dd className="flex items-center gap-1.5 font-medium">
                      <Building2 className="h-4 w-4 text-primary" aria-hidden />
                      {selectedItem.moduleLabel}
                    </dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="w-28 shrink-0 text-muted-foreground">
                      {selectedItem.kind === 'signature' ? 'Signed By:' : selectedItem.kind === 'transaction' ? 'Performed By:' : 'Requested By:'}
                    </dt>
                    <dd className="flex items-center gap-1.5 font-medium">
                      <User className="h-4 w-4 text-primary" aria-hidden />
                      {selectedItem.requestedBy ?? '—'}
                    </dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="w-28 shrink-0 text-muted-foreground">Department:</dt>
                    <dd className="flex items-center gap-1.5 font-medium">
                      <Users className="h-4 w-4 text-primary" aria-hidden />
                      {selectedItem.departmentName ?? '—'}
                    </dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="w-28 shrink-0 text-muted-foreground">Request Date:</dt>
                    <dd className="flex items-center gap-1.5 font-medium">
                      <CalendarDays className="h-4 w-4 text-primary" aria-hidden />
                      {formatDateTime(selectedItem.dateISO)}
                    </dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="w-28 shrink-0 text-muted-foreground">Reference:</dt>
                    <dd className="flex items-center gap-1.5 font-medium">
                      <Hash className="h-4 w-4 text-primary" aria-hidden />
                      {selectedItem.refLabel}
                      {selectedItem.docStatus && (
                        <Badge variant={STATUS_VARIANT[selectedItem.docStatus]}>{humanize(selectedItem.docStatus)}</Badge>
                      )}
                    </dd>
                  </div>
                </dl>

                <div className="rounded-xl bg-secondary/60 p-4">
                  <p className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
                    <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
                    Approval Workflow
                  </p>
                  <ol className="flex flex-wrap items-start gap-y-3">
                    {workflow.map((step, idx) => (
                      <li key={`${step.label}-${idx}`} className="flex items-start">
                        <span className="flex w-16 flex-col items-center gap-1 text-center">
                          <span
                            className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
                              step.state === 'done'
                                ? 'bg-primary text-primary-foreground'
                                : step.state === 'current'
                                  ? 'bg-warning text-white'
                                  : step.state === 'failed'
                                    ? 'bg-destructive text-white'
                                    : 'bg-muted text-muted-foreground'
                            }`}
                          >
                            {step.state === 'done' ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : idx + 1}
                          </span>
                          <span className="text-[11px] leading-tight text-muted-foreground">{step.label}</span>
                        </span>
                        {idx < workflow.length - 1 && (
                          <span aria-hidden className="mx-0.5 mt-3.5 h-px w-4 bg-border" />
                        )}
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="rounded-xl border border-border p-4">
                  <p className="flex items-center gap-1.5 text-sm font-semibold">
                    <PenLine className="h-4 w-4 text-primary" aria-hidden />
                    Approval Comments (if any)
                  </p>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    {comments ?? 'No comments recorded for this request.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedItem.tab === 'pending' && selectedItem.stepId && (
                    <ApprovalActions
                      panel
                      target={{ kind: 'document-step', stepId: selectedItem.stepId, stepKind: selectedItem.stepKind ?? '' }}
                    />
                  )}
                  {selectedItem.tab === 'pending' && selectedItem.transactionId && (
                    <ApprovalActions panel target={{ kind: 'transaction', transactionId: selectedItem.transactionId }} />
                  )}
                  <ButtonLink href={selectedItem.href} variant="outline">
                    <Eye className="h-4 w-4" aria-hidden />
                    View Full Details
                  </ButtonLink>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Select a request to see its details.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
