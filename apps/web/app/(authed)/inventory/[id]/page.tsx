import { notFound } from 'next/navigation';
import { ArrowLeftRight, Package } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import {
  ConditionBadge,
  TransactionStatusBadge,
  TransactionTypeBadge,
} from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { hasPermission, requireUser } from '@/lib/auth';
import Image from 'next/image';
import { createClient } from '@/lib/supabase/server';
import { inventoryImageUrl } from '@/lib/inventory-image';
import {
  INVENTORY_CONDITION_LABELS,
  INVENTORY_TRANSACTION_LABELS,
  formatDateTime,
  formatNumber,
  truncate,
} from '@rca/shared';
import type { InventoryCondition } from '@rca/types';
import { TransactionApprovals, type PendingTransaction } from './transaction-approvals';

export const metadata = { title: 'Inventory item' };

/** Bounded history read — older movements remain available in reports. */
const HISTORY_LIMIT = 100;

interface ItemRow {
  id: string;
  code: string;
  name: string;
  category_id: string | null;
  quantity: number;
  unit: string;
  minimum_stock: number;
  condition: InventoryCondition;
  location: string | null;
  notes: string | null;
  image_path?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  category: { id: string; name: string; code: string } | null;
}

interface TransactionRow {
  id: string;
  type: string;
  quantity: number;
  condition_before: InventoryCondition | null;
  condition_after: InventoryCondition | null;
  status: string;
  reference: string | null;
  notes: string | null;
  created_at: string;
  performed: { first_name: string; last_name: string } | null;
  approver: { first_name: string; last_name: string } | null;
}

export default async function InventoryItemPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await requireUser();

  if (!hasPermission(user.profile, 'inventory.view')) {
    return (
      <div className="space-y-6">
        <PageHeader title="Inventory item" breadcrumb={[{ label: 'Inventory', href: '/inventory' }]} />
        <EmptyState title="You do not have access to the inventory" />
      </div>
    );
  }

  const supabase = await createClient();

  const { data: item } = await supabase
    .from('inventory_items')
    .select('*, category:inventory_categories(id, name, code)')
    .eq('id', id)
    .maybeSingle<ItemRow>();

  if (!item) notFound();

  const { data: transactionRows } = await supabase
    .from('inventory_transactions')
    .select(
      `id, type, quantity, condition_before, condition_after, status, reference, notes, created_at,
       performed:profiles!inventory_transactions_performed_by_fkey(first_name, last_name),
       approver:profiles!inventory_transactions_approved_by_fkey(first_name, last_name)`,
    )
    .eq('item_id', id)
    .order('created_at', { ascending: false })
    .limit(HISTORY_LIMIT);

  const transactions = (transactionRows ?? []) as unknown as TransactionRow[];

  const canApprove = hasPermission(user.profile, 'inventory.approve');
  const canTransact = hasPermission(user.profile, 'inventory.transaction');
  const canManage = hasPermission(user.profile, 'inventory.manage');

  const pending: PendingTransaction[] = transactions
    .filter((row) => row.status === 'pending' && row.type !== 'issuance')
    .map((row) => ({ id: row.id, type: row.type, quantity: row.quantity, notes: row.notes }));

  const lowStock = item.minimum_stock > 0 && item.quantity <= item.minimum_stock;

  const facts: Array<{ label: string; value: React.ReactNode }> = [
    { label: 'Code', value: <span className="font-mono text-xs">{item.code}</span> },
    {
      label: 'Category',
      value: item.category ? item.category.name : 'Uncategorised',
    },
    {
      label: 'Quantity',
      value: (
        <span className={lowStock ? 'font-semibold text-warning' : 'font-semibold'}>
          {formatNumber(item.quantity)} {item.unit}
          {lowStock && (
            <Badge variant="warning" className="ml-2">
              Low stock
            </Badge>
          )}
        </span>
      ),
    },
    {
      label: 'Minimum stock',
      value: item.minimum_stock > 0 ? `${formatNumber(item.minimum_stock)} ${item.unit}` : '—',
    },
    { label: 'Condition', value: <ConditionBadge condition={item.condition} /> },
    { label: 'Location', value: item.location || '—' },
    { label: 'Status', value: item.is_active ? 'Active' : 'Archived' },
    { label: 'Last updated', value: formatDateTime(item.updated_at) },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={item.name}
        description={`${item.code} · ${INVENTORY_CONDITION_LABELS[item.condition]} condition`}
        breadcrumb={[{ label: 'Inventory', href: '/inventory' }, { label: item.name }]}
        actions={
          <>
            {canTransact && (
              <Link href={`/inventory?move=1&itemId=${item.id}`}>
                <Button variant="outline">
                  <ArrowLeftRight className="h-4 w-4" aria-hidden />
                  Record movement
                </Button>
              </Link>
            )}
            {canManage && (
              <Link href="/inventory?new=1">
                <Button>New item</Button>
              </Link>
            )}
          </>
        }
      />

      {lowStock && (
        <div
          role="status"
          className="rounded-lg border border-warning-border bg-warning-bg px-4 py-3 text-sm text-warning"
        >
          This item is at or below its minimum stock level
          {item.minimum_stock > 0
            ? ` (${formatNumber(item.quantity)} of ${formatNumber(item.minimum_stock)} ${item.unit}).`
            : '.'}{' '}
          Record an addition to replenish it.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Item facts */}
        <Card>
          <CardHeader>
            <CardTitle>Item details</CardTitle>
          </CardHeader>
          <CardContent>
            {inventoryImageUrl(item.image_path) && (
              <div className="relative mb-4 aspect-[16/9] overflow-hidden rounded-xl">
                <Image
                  src={inventoryImageUrl(item.image_path) as string}
                  alt={item.name}
                  fill
                  sizes="(min-width: 1024px) 33vw, 100vw"
                  className="object-cover"
                />
              </div>
            )}
            <dl className="space-y-3 text-sm">
              {facts.map((fact) => (
                <div key={fact.label} className="flex items-start justify-between gap-3">
                  <dt className="text-muted-foreground">{fact.label}</dt>
                  <dd className="text-right font-medium">{fact.value}</dd>
                </div>
              ))}
            </dl>
            {item.notes && (
              <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
                {item.notes}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Transaction history */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Movement history</CardTitle>
              <CardDescription>
                Stock only changes through a transaction — every row is auditable
              </CardDescription>
            </div>
            <Link
              href="/reports?module=stock_movements"
              className="text-sm text-primary hover:underline"
            >
              Full report
            </Link>
          </CardHeader>
          <CardContent>
            {canApprove && pending.length > 0 && (
              <div className="mb-4">
                <TransactionApprovals transactions={pending} />
              </div>
            )}

            {transactions.length === 0 ? (
              <EmptyState
                icon={<Package className="h-8 w-8" />}
                title="No movements recorded yet"
                description="Additions, issuances and adjustments will appear here."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Qty</TableHead>
                    <TableHead>Condition</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>By</TableHead>
                    <TableHead>Reference</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transactions.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {formatDateTime(row.created_at)}
                      </TableCell>
                      <TableCell>
                        <TransactionTypeBadge type={row.type as never} />
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {formatNumber(row.quantity)}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {row.condition_before || row.condition_after ? (
                          <>
                            {row.condition_before
                              ? INVENTORY_CONDITION_LABELS[row.condition_before]
                              : '—'}
                            {row.condition_after && (
                              <>
                                {' → '}
                                {INVENTORY_CONDITION_LABELS[row.condition_after]}
                              </>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell>
                        <TransactionStatusBadge status={row.status as never} />
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {row.performed
                          ? `${row.performed.first_name} ${row.performed.last_name}`
                          : '—'}
                        {row.approver && (
                          <span className="block text-xs">
                            approved by {row.approver.first_name} {row.approver.last_name}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[14ch] truncate text-xs text-muted-foreground">
                        <span title={row.notes ?? row.reference ?? undefined}>
                          {row.reference || (row.notes ? truncate(row.notes, 40) : '—')}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
