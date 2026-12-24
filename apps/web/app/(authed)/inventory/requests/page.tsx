import { notFound } from 'next/navigation';
import { ArrowLeft, ClipboardList } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { formatDateTime } from '@rca/shared';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { StockRequestForm, type StockRequestItemOption } from '../request-form';
import { StockRequestActions, type PendingIssueRow, type RequestLineRow } from '../stock-request-actions';

export const metadata = { title: 'Stock requests' };

interface RequestRow {
  id: string;
  reference: string;
  requester_id: string;
  recipient_id: string;
  department_id: string | null;
  purpose: string;
  needed_by: string | null;
  status: string;
  created_at: string;
  requester: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] | null;
  stock_request_items: {
    id: string;
    item_id: string;
    requested_quantity: number;
    approved_quantity: number;
    fulfilled_quantity: number;
    item: { name: string; unit: string } | { name: string; unit: string }[] | null;
  }[];
}

interface TransactionRow {
  id: string;
  stock_request_item_id: string | null;
  quantity: number;
  status: string;
  performed_by: string;
}

function first<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

const STATUS_LABEL: Record<string, string> = {
  pending_approval: 'Pending approval',
  approved: 'Approved',
  partially_approved: 'Partially approved',
  rejected: 'Rejected',
  partially_fulfilled: 'Partially fulfilled',
  fulfilled: 'Fulfilled',
  cancelled: 'Cancelled',
};

export default async function StockRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string }>;
}) {
  const user = await requirePagePermission('inventory.view');
  const params = await searchParams;
  const canRequest = hasPermission(user.profile, 'inventory.request.create');
  const canApprove = hasPermission(user.profile, 'inventory.approve');
  const canIssue = hasPermission(user.profile, 'inventory.transaction');
  const showForm = params.new === '1' && canRequest;
  const supabase = await createClient();

  const [requestResult, itemResult, txResult] = await Promise.all([
    supabase
      .from('stock_requests')
      .select(`
        id, reference, requester_id, recipient_id, department_id, purpose, needed_by, status, created_at,
        requester:profiles!stock_requests_requester_id_fkey(first_name, last_name),
        stock_request_items(id, item_id, requested_quantity, approved_quantity, fulfilled_quantity,
          item:inventory_items(name, unit))
      `)
      .order('created_at', { ascending: false })
      .limit(100),
    canRequest
      ? supabase.from('inventory_items').select('id, name, code, unit, quantity').eq('is_active', true).order('name').limit(500)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('inventory_transactions')
      .select('id, stock_request_item_id, quantity, status, performed_by')
      .eq('type', 'issuance')
      .eq('status', 'pending')
      .not('stock_request_item_id', 'is', null)
      .limit(500),
  ]);

  const requestError = requestResult.error?.message ?? itemResult.error?.message ?? txResult.error?.message;
  // Pre-migration-00010 databases have no stock_requests tables/columns yet:
  // PostgREST answers PGRST205 / "column … does not exist". Show an actionable
  // setup state instead of leaking the raw schema error to staff.
  const schemaMissing = [requestResult.error, txResult.error].some(
    (e) => e && (e.code === 'PGRST205' || /stock_requests|stock_request_item_id|schema cache/i.test(e.message)),
  );
  const requests = (requestResult.data ?? []) as unknown as RequestRow[];
  const items = (itemResult.data ?? []) as unknown as StockRequestItemOption[];
  const transactions = (txResult.data ?? []) as unknown as TransactionRow[];
  const pendingByLine = new Map<string, PendingIssueRow[]>();
  for (const transaction of transactions) {
    if (!transaction.stock_request_item_id) continue;
    const pending = pendingByLine.get(transaction.stock_request_item_id) ?? [];
    pending.push({
      id: transaction.id,
      requestItemId: transaction.stock_request_item_id,
      quantity: transaction.quantity,
      performedBy: transaction.performed_by,
    });
    pendingByLine.set(transaction.stock_request_item_id, pending);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Stock requests"
        description="Request inventory, review approved quantities, prepare issues, and confirm receipts."
        breadcrumb={[{ label: 'Inventory', href: '/inventory' }, { label: 'Stock requests' }]}
        actions={canRequest && !schemaMissing ? <Link href="/inventory/requests?new=1"><Button>New stock request</Button></Link> : undefined}
      />

      {showForm && !schemaMissing && (
        <Card>
          <CardHeader><CardTitle>New request</CardTitle></CardHeader>
          <CardContent><StockRequestForm items={items} /></CardContent>
        </Card>
      )}

      {schemaMissing ? (
        <Card><CardContent className="p-8"><EmptyState icon={<ClipboardList className="h-8 w-8" />} title="Stock requests aren't available yet" description="The inventory workflow tables (migration 00010) haven't been applied to this database yet. Apply the pending migrations in order — 00008, 00010, 00011, 00012, 00013 — via the Supabase SQL Editor or `supabase db push`, then refresh this page." /></CardContent></Card>
      ) : requestError ? (
        <p role="alert" className="rounded-md border border-destructive-border bg-destructive-bg p-3 text-sm text-destructive">Could not load stock requests. {requestError}</p>
      ) : requests.length === 0 ? (
        <Card><CardContent className="p-8"><EmptyState icon={<ClipboardList className="h-8 w-8" />} title="No stock requests" description="Submitted requests will appear here with their approval and issue history." /></CardContent></Card>
      ) : (
        <div className="space-y-3">
          {requests.map((request) => {
            const requester = first(request.requester);
            const lines: RequestLineRow[] = request.stock_request_items.map((line) => {
              const item = first(line.item);
              return {
                id: line.id,
                itemId: line.item_id,
                itemName: item?.name ?? 'Unknown item',
                unit: item?.unit ?? 'unit',
                requested: line.requested_quantity,
                approved: line.approved_quantity,
                fulfilled: line.fulfilled_quantity,
              };
            });
            const pendingIssues = lines.flatMap((line) => pendingByLine.get(line.id) ?? []);
            return (
              <Card key={request.id}>
                <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 pb-3">
                  <div className="min-w-0 space-y-1">
                    <CardTitle className="text-base">{request.reference}</CardTitle>
                    <p className="text-sm text-muted-foreground">
                      {requester ? `${requester.first_name} ${requester.last_name}` : 'Requester'}
                      {' · '}{formatDateTime(request.created_at)}
                      {request.needed_by ? ` · needed by ${request.needed_by}` : ''}
                    </p>
                  </div>
                  <Badge variant={request.status === 'rejected' || request.status === 'cancelled' ? 'danger' : request.status === 'fulfilled' ? 'success' : request.status === 'pending_approval' ? 'warning' : 'secondary'}>
                    {STATUS_LABEL[request.status] ?? request.status}
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-sm">{request.purpose}</p>
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead><tr><th>Item</th><th>Requested</th><th>Approved</th><th>Fulfilled</th></tr></thead>
                      <tbody>
                        {lines.map((line) => (
                          <tr key={line.id}>
                            <td>{line.itemName}</td>
                            <td className="tabular-nums">{line.requested} {line.unit}</td>
                            <td className="tabular-nums">{line.approved} {line.unit}</td>
                            <td className="tabular-nums">{line.fulfilled} {line.unit}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <StockRequestActions
                    requestId={request.id}
                    status={request.status}
                    requesterId={request.requester_id}
                    recipientId={request.recipient_id}
                    currentUserId={user.id}
                    canApprove={canApprove}
                    canIssue={canIssue}
                    lines={lines}
                    pendingIssues={pendingIssues}
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Link href="/inventory" className="inline-flex items-center gap-2 text-sm text-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Back to inventory
      </Link>
    </div>
  );
}
