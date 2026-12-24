import {
  AlertTriangle,
  ArrowRight,
  ArrowLeftRight,
  BarChart3,
  Bell,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Package,
  Plus,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/feedback';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  INVENTORY_TRANSACTION_LABELS,
  formatDateTime,
  formatFullName,
  formatNumber,
} from '@rca/shared';
import {
  INVENTORY_CONDITIONS,
  STOCK_DECREASING_TYPES,
  type InventoryCondition,
  type InventoryTransactionType,
} from '@rca/types';
import { inventoryImageUrl } from '@/lib/inventory-image';
import { ApprovalActions } from '../approvals/approval-actions';
import { InventoryDirectory, type InventoryItemRow } from './inventory-directory';
import type { CategoryOption } from './item-form';
import type { RecipientOption, TransactionItemOption } from './transaction-form';

export const metadata = { title: 'Inventory' };

const PAGE_SIZE = 20;
/**
 * PostgREST cannot compare two columns in one filter, so the low-stock set
 * is derived from a bounded read (the dashboard uses the same approach).
 */
const LOW_STOCK_SCAN_LIMIT = 500;
/** Upper bound for the pickers used by the movement dialog. */
const OPTION_SCAN_LIMIT = 500;
/** Bounded reads behind the hub aggregates (counts stay exact via head queries). */
const HUB_SCAN_LIMIT = 500;

/**
 * Inventory Management hub — template layout, real stock data.
 *
 * Tiles are exact counts. The Stock Overview chart reconstructs historical
 * quantities from approved transactions (quantity only ever changes via
 * transactions, by trigger invariant): quantity at a month-end = current
 * quantity minus the signed deltas recorded after that month-end. The
 * "Issued" line is cumulative issued units within the selected period.
 * Pending approvals are pending (non-issuance) transactions, decided with
 * the same approval action used on the Approvals page. The item register
 * below is unchanged, including its create/movement dialogs.
 */
interface HubItem {
  id: string;
  name: string;
  code: string;
  category_id: string | null;
  quantity: number;
  unit: string;
  minimum_stock: number;
  created_at: string;
  image_path?: string | null;
}

interface HubTransaction {
  id: string;
  item_id: string;
  type: string;
  quantity: number;
  status: string;
  created_at: string;
  performed: { first_name: string; last_name: string } | null;
}

const TX_SELECT = `id, item_id, type, quantity, status, created_at,
  performed:profiles!inventory_transactions_performed_by_fkey(first_name, last_name)`;

function signedQuantity(type: string, quantity: number): number {
  return (STOCK_DECREASING_TYPES as readonly string[]).includes(type) ? -quantity : quantity;
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    page?: string;
    categoryId?: string;
    lowStock?: string;
    condition?: string;
    new?: string;
    move?: string;
    itemId?: string;
    months?: string;
  }>;
}) {
  const user = await requirePagePermission('inventory.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'inventory.view');
  const canManage = hasPermission(user.profile, 'inventory.manage');
  const canTransact = hasPermission(user.profile, 'inventory.transaction');
  const canApprove = hasPermission(user.profile, 'inventory.approve');
  const canRequest = hasPermission(user.profile, 'inventory.request.create');

  const months = params.months === '3' || params.months === '12' ? Number(params.months) : 6;

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <Package className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Inventory Management</h1>
          <p className="text-sm text-muted-foreground">Track and manage all RCA equipment and supplies</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {canTransact && (
          <ButtonLink href={`/inventory?move=1${params.q ? `&q=${encodeURIComponent(params.q)}` : ''}`} variant="outline">
            <ArrowLeftRight className="h-4 w-4" aria-hidden />
            Record movement
          </ButtonLink>
        )}
        {canRequest ? (
          <ButtonLink href="/inventory/requests?new=1">
            <Plus className="h-4 w-4" aria-hidden />
            New Stock Request
          </ButtonLink>
        ) : canManage ? (
          <ButtonLink href="/inventory?new=1">
            <Plus className="h-4 w-4" aria-hidden />
            New Item
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );

  if (!canView) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState title="You do not have access to the inventory" description="Contact an administrator if you believe this is incorrect." />
      </div>
    );
  }

  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const search = (params.q ?? '').trim();
  const categoryId = (params.categoryId ?? '').trim();
  const lowStock = params.lowStock === 'true';
  const conditions = (params.condition ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value): value is InventoryCondition =>
      (INVENTORY_CONDITIONS as readonly string[]).includes(value),
    );
  const dialogRequested = params.new === '1' || params.move === '1';

  const supabase = await createClient();

  // Month buckets for the chart (oldest → current month).
  const now = new Date();
  const monthBuckets: { key: string; label: string; end: Date }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthBuckets.push({
      key: monthKey(start),
      label: start.toLocaleString('en-GB', { month: 'short' }),
      end: new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999),
    });
  }
  const windowStart = monthBuckets[0]?.end ? new Date(monthBuckets[0].end.getFullYear(), monthBuckets[0].end.getMonth() - months + 1, 1) : now;

  const [totalItemsCount, inStockCount, pendingTxCount, { data: itemRows }, { data: categoryRows }, { data: chartTxRows }, { data: recentTxRows }, { data: pendingTxRow }] =
    await Promise.all([
      supabase.from('inventory_items').select('id', { count: 'exact', head: true }).eq('is_active', true),
      supabase
        .from('inventory_items')
        .select('id', { count: 'exact', head: true })
        .eq('is_active', true)
        .gt('quantity', 0),
      supabase
        .from('inventory_transactions')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
        .neq('type', 'issuance'),
      supabase
        .from('inventory_items')
        // `*` keeps this read working before migration 00012 adds image_path.
        .select('*')
        .eq('is_active', true)
        .order('name', { ascending: true })
        .limit(HUB_SCAN_LIMIT),
      supabase.from('inventory_categories').select('id, name, code').order('name', { ascending: true }),
      supabase
        .from('inventory_transactions')
        .select('item_id, type, quantity, created_at')
        .eq('status', 'approved')
        .gte('created_at', windowStart.toISOString())
        .order('created_at', { ascending: true })
        .limit(HUB_SCAN_LIMIT),
      supabase.from('inventory_transactions').select(TX_SELECT).order('created_at', { ascending: false }).limit(5),
      supabase
        .from('inventory_transactions')
        .select(TX_SELECT)
        .eq('status', 'pending')
        .neq('type', 'issuance')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  const hubItems = (itemRows ?? []) as HubItem[];
  const categories = (categoryRows ?? []) as { id: string; name: string; code: string }[];
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const chartTxs = (chartTxRows ?? []) as { item_id: string; type: string; quantity: number; created_at: string }[];
  const recentTxs = (recentTxRows ?? []) as unknown as HubTransaction[];
  const pendingTx = (pendingTxRow ?? null) as HubTransaction | null;

  const lowStockItems = hubItems
    .filter((item) => item.minimum_stock > 0 && item.quantity <= item.minimum_stock)
    .sort((a, b) => a.quantity / a.minimum_stock - b.quantity / b.minimum_stock);
  const lowStockCount = lowStockItems.length;

  // Names for items referenced by transactions but outside the active set.
  const itemName = new Map(hubItems.map((i) => [i.id, i.name]));
  const missingItemIds = [
    ...new Set(
      [...recentTxs, ...(pendingTx ? [pendingTx] : [])]
        .map((t) => t.item_id)
        .filter((id) => !itemName.has(id)),
    ),
  ];
  if (missingItemIds.length > 0) {
    const { data: missingRows } = await supabase
      .from('inventory_items')
      .select('id, name')
      .in('id', missingItemIds);
    for (const row of (missingRows ?? []) as { id: string; name: string }[]) itemName.set(row.id, row.name);
  }

  // Chart series per month-end.
  const series = monthBuckets.map((bucket) => {
    let registered = 0;
    let inStockTypes = 0;
    for (const item of hubItems) {
      if (new Date(item.created_at) <= bucket.end) {
        registered += 1;
        let qtyAt = item.quantity;
        for (const tx of chartTxs) {
          if (tx.item_id === item.id && new Date(tx.created_at) > bucket.end) {
            qtyAt -= signedQuantity(tx.type, tx.quantity);
          }
        }
        if (qtyAt > 0) inStockTypes += 1;
      }
    }
    const issued = chartTxs
      .filter((tx) => tx.type === 'issuance' && new Date(tx.created_at) <= bucket.end)
      .reduce((sum, tx) => sum + tx.quantity, 0);
    return { ...bucket, registered, inStockTypes, issued };
  });
  const chartMax = Math.max(1, ...series.flatMap((s) => [s.registered, s.inStockTypes, s.issued]));
  const lastSeries = series[series.length - 1];
  const lastSeriesYear = lastSeries ? new Date(lastSeries.end).getFullYear() : '';

  const categoryCounts = new Map<string, number>();
  for (const item of hubItems) {
    const label = item.category_id ? (categoryName.get(item.category_id) ?? 'Uncategorised') : 'Uncategorised';
    categoryCounts.set(label, (categoryCounts.get(label) ?? 0) + 1);
  }
  const categoryEntries = [...categoryCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
  const totalForDonut = Math.max(1, hubItems.length);
  const donutSegments = (() => {
    const top = categoryEntries.slice(0, 3);
    const rest = categoryEntries.slice(3).reduce((sum, e) => sum + e.count, 0);
    const entries = rest > 0 ? [...top, { label: 'Other', count: rest }] : top;
    const colors = ['#2563eb', '#16a34a', '#f59e0b', '#9333ea'];
    const RADIUS = 44;
    const C = 2 * Math.PI * RADIUS;
    let consumed = 0;
    return entries.map((entry, i) => {
      const length = (entry.count / totalForDonut) * C;
      const seg = {
        ...entry,
        color: colors[i % colors.length] ?? '#2563eb',
        dashArray: `${Math.max(0, length - 2)} ${Math.max(0, C - length + 2)}`,
        dashOffset: -consumed,
      };
      consumed += length;
      return seg;
    });
  })();

  const lastTxAt = recentTxs[0]?.created_at ?? null;

  const stats = [
    {
      label: 'Total Items',
      value: formatNumber(totalItemsCount.count ?? 0),
      sub: 'Active catalogue items',
      icon: Package,
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      label: 'In Stock',
      value: formatNumber(inStockCount.count ?? 0),
      sub: 'Item types with stock',
      icon: CheckCircle2,
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      label: 'Low Stock',
      value: formatNumber(lowStockCount),
      sub: 'At or below minimum',
      icon: AlertTriangle,
      cardClass: 'bg-amber-50 dark:bg-amber-500/10',
      iconClass: 'bg-amber-500 text-white',
    },
    {
      label: 'Pending Approvals',
      value: canApprove ? formatNumber(pendingTxCount.count ?? 0) : '—',
      sub: canApprove ? 'Awaiting your decision' : 'Approvers only',
      icon: ClipboardList,
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
  ];

  const CHART_W = 640;
  const CHART_H = 210;
  const PAD_L = 34;
  const PAD_R = 10;
  const PAD_T = 10;
  const PAD_B = 26;
  const xFor = (i: number) =>
    PAD_L + (series.length <= 1 ? (CHART_W - PAD_L - PAD_R) / 2 : (i * (CHART_W - PAD_L - PAD_R)) / (series.length - 1));
  const yFor = (value: number) => PAD_T + (1 - value / chartMax) * (CHART_H - PAD_T - PAD_B);
  const pointsFor = (key: 'registered' | 'inStockTypes' | 'issued') =>
    series.map((s, i) => `${xFor(i)},${yFor(s[key])}`).join(' ');

  return (
    <div className="space-y-5">
      {header}

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-3.5 p-4">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${stat.iconClass}`}>
                <stat.icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{stat.label}</p>
                <p className="text-2xl font-bold leading-tight tabular-nums">{stat.value}</p>
                <p className="truncate text-xs text-muted-foreground">{stat.sub}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px_290px]">
        {/* Chart column */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
            <CardTitle className="flex items-center gap-2 text-lg">
              <BarChart3 className="h-5 w-5 text-primary" aria-hidden />
              Stock Overview
            </CardTitle>
            <form method="get" action="/inventory" className="flex items-center gap-2">
              {params.q ? <input type="hidden" name="q" value={params.q} /> : null}
              {categoryId ? <input type="hidden" name="categoryId" value={categoryId} /> : null}
              <select name="months" defaultValue={months} aria-label="Chart period" className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus-ring">
                <option value={3}>Last 3 Months</option>
                <option value={6}>Last 6 Months</option>
                <option value={12}>Last 12 Months</option>
              </select>
              <button type="submit" className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary-700">
                Apply
              </button>
            </form>
          </CardHeader>
          <CardContent>
            <div className="mb-2 flex flex-wrap gap-4 text-xs font-medium text-muted-foreground">
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-blue-600" /> Items registered</span>
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> In stock</span>
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Issued (period cumulative)</span>
            </div>
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="w-full" role="img" aria-label="Stock overview chart for the selected period">
              {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                const y = PAD_T + f * (CHART_H - PAD_T - PAD_B);
                const value = Math.round(chartMax * (1 - f));
                return (
                  <g key={f}>
                    <line x1={PAD_L} x2={CHART_W - PAD_R} y1={y} y2={y} className="stroke-border" strokeWidth="1" />
                    <text x={PAD_L - 6} y={y + 4} textAnchor="end" fontSize="11" className="fill-muted-foreground">
                      {formatNumber(value)}
                    </text>
                  </g>
                );
              })}
              <polyline fill="none" stroke="#2563eb" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor('registered')} />
              <polyline fill="none" stroke="#16a34a" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor('inStockTypes')} />
              <polyline fill="none" stroke="#f59e0b" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor('issued')} />
              {series.map((s, i) => (
                <g key={s.key}>
                  <circle cx={xFor(i)} cy={yFor(s.registered)} r="3.5" fill="#2563eb" />
                  <circle cx={xFor(i)} cy={yFor(s.inStockTypes)} r="3.5" fill="#16a34a" />
                  <circle cx={xFor(i)} cy={yFor(s.issued)} r="3.5" fill="#f59e0b" />
                  <text x={xFor(i)} y={CHART_H - 8} textAnchor="middle" fontSize="11" className="fill-muted-foreground">
                    {s.label}
                  </text>
                </g>
              ))}
            </svg>
            <p className="text-xs text-muted-foreground">
              {series[0]?.label} {series[0] ? new Date(series[0].end).getFullYear() : ''} –{' '}
              {series[series.length - 1]?.label} {lastSeriesYear} · reconstructed from approved transactions
            </p>
          </CardContent>
        </Card>

        {/* Categories */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Package className="h-4 w-4 text-primary" aria-hidden />
              Inventory Categories
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {categoryEntries.length === 0 ? (
              <p className="text-sm text-muted-foreground">No items yet.</p>
            ) : (
              categoryEntries.slice(0, 5).map((entry, i) => {
                const cat = categories.find((c) => categoryName.get(c.id) === entry.label);
                const tones = [
                  'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
                  'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
                  'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
                  'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
                  'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
                ];
                return (
                  <Link
                    key={entry.label}
                    href={cat ? `/inventory?categoryId=${cat.id}` : '/inventory'}
                    className="flex items-center gap-3 rounded-xl border border-border px-3 py-2.5 transition-colors hover:bg-muted/60"
                  >
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${tones[i % tones.length]}`}>
                      {entry.label.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.label}</span>
                    <span className="font-bold tabular-nums">{entry.count}</span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                  </Link>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Quick actions */}
        <Card>
          <CardHeader className="bg-primary-700">
            <CardTitle className="flex items-center gap-2 text-white">
              <Zap className="h-4 w-4" aria-hidden />
              Quick Actions
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 pt-4">
            {canRequest && (
              <ButtonLink href="/inventory/requests?new=1" variant="outline" className="w-full justify-start">
                <ClipboardList className="h-4 w-4 text-primary" aria-hidden />
                Stock Request
              </ButtonLink>
            )}
            {canTransact && (
              <>
                <ButtonLink href="/inventory?move=1" variant="outline" className="w-full justify-start">
                  <ArrowRight className="h-4 w-4 text-primary" aria-hidden />
                  Receive Stock
                </ButtonLink>
                <ButtonLink href="/inventory/requests" variant="outline" className="w-full justify-start">
                  <Package className="h-4 w-4 text-primary" aria-hidden />
                  Issue Equipment
                </ButtonLink>
              </>
            )}
            <ButtonLink href="/inventory?lowStock=true" variant="outline" className="w-full justify-start">
              <AlertTriangle className="h-4 w-4 text-primary" aria-hidden />
              Reorder Alerts
            </ButtonLink>
            <ButtonLink href="/reports?module=stock_movements" variant="outline" className="w-full justify-start">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              View Reports
            </ButtonLink>
            {canApprove && (
              <ButtonLink href="/approvals?tab=pending" variant="outline" className="w-full justify-start">
                <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
                Pending Approvals
              </ButtonLink>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Transactions / alerts row */}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2 text-lg">
              <ArrowLeftRight className="h-5 w-5 text-primary" aria-hidden />
              Recent Transactions
            </CardTitle>
            <Link href="/reports?module=stock_movements" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent className="p-0">
            {recentTxs.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">No stock movements recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="px-4 py-2.5 font-semibold">Date</th>
                      <th className="px-4 py-2.5 font-semibold">Type</th>
                      <th className="px-4 py-2.5 font-semibold">Item</th>
                      <th className="px-4 py-2.5 font-semibold">Quantity</th>
                      <th className="px-4 py-2.5 font-semibold">By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentTxs.map((tx) => {
                      const signed = signedQuantity(tx.type, tx.quantity);
                      const typeLabel = INVENTORY_TRANSACTION_LABELS[tx.type as InventoryTransactionType] ?? tx.type;
                      return (
                        <tr key={tx.id} className="border-b border-border last:border-0">
                          <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">{formatDateTime(tx.created_at)}</td>
                          <td className="px-4 py-2.5">
                            <Badge variant={tx.status === 'rejected' ? 'danger' : signed < 0 ? 'info' : 'success'}>
                              {typeLabel}
                              {tx.status === 'pending' ? ' · Pending' : ''}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 font-medium">{itemName.get(tx.item_id) ?? '—'}</td>
                          <td className={`px-4 py-2.5 font-semibold tabular-nums ${signed < 0 ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400'}`}>
                            {signed > 0 ? `+${formatNumber(signed)}` : formatNumber(signed)}
                          </td>
                          <td className="px-4 py-2.5 text-muted-foreground">
                            {tx.performed ? formatFullName(tx.performed.first_name, tx.performed.last_name) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-destructive" aria-hidden />
                Stock Alerts
              </CardTitle>
              <Link href="/inventory?lowStock=true" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </CardHeader>
            <CardContent>
              {lowStockItems.length === 0 ? (
                <p className="text-sm text-muted-foreground">No items at or below minimum stock.</p>
              ) : (
                <ul className="space-y-2.5">
                  {lowStockItems.slice(0, 4).map((item) => {
                    const critical = item.quantity === 0 || item.quantity / item.minimum_stock <= 0.5;
                    return (
                      <li key={item.id} className="flex items-center gap-2.5">
                        {inventoryImageUrl(item.image_path) ? (
                          <span className="relative h-9 w-9 shrink-0 overflow-hidden rounded-lg">
                            <Image src={inventoryImageUrl(item.image_path) as string} alt="" fill sizes="36px" className="object-cover" />
                          </span>
                        ) : (
                          <AlertTriangle className={`h-4 w-4 shrink-0 ${critical ? 'text-destructive' : 'text-amber-500'}`} aria-hidden />
                        )}
                        <Link href={`/inventory/${item.id}`} className="min-w-0 flex-1 truncate font-medium hover:text-primary">
                          {item.name} – Only {formatNumber(item.quantity)} left
                        </Link>
                        <Badge variant={critical ? 'danger' : 'warning'}>{critical ? 'Critical' : 'Low'}</Badge>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
                Stock Summary
              </CardTitle>
            </CardHeader>
            <CardContent className="flex items-center gap-4">
              <div className="relative h-[104px] w-[104px] shrink-0">
                <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label="Items by category">
                  <circle cx="55" cy="55" r="44" fill="none" strokeWidth="15" className="stroke-secondary" />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.label}
                      cx="55"
                      cy="55"
                      r="44"
                      fill="none"
                      strokeWidth="15"
                      stroke={seg.color}
                      strokeDasharray={seg.dashArray}
                      strokeDashoffset={seg.dashOffset}
                    />
                  ))}
                </svg>
                <span className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-xl font-bold leading-none tabular-nums">{formatNumber(totalItemsCount.count ?? 0)}</span>
                  <span className="text-[11px] text-muted-foreground">Total Items</span>
                </span>
              </div>
              <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
                {donutSegments.map((seg) => (
                  <li key={seg.label} className="flex items-center gap-2">
                    <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: seg.color }} />
                    <span className="min-w-0 flex-1 truncate">{seg.label}</span>
                    <span className="shrink-0 font-medium tabular-nums">
                      {seg.count} ({hubItems.length === 0 ? 0 : Math.round((seg.count / hubItems.length) * 100)}%)
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Pending approvals / reorder / status row */}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_300px]">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
              Pending Approvals
            </CardTitle>
            <Link href="/approvals?tab=pending" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {!canApprove ? (
              <p className="text-sm text-muted-foreground">You do not have inventory approval permission.</p>
            ) : pendingTx ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                  <Package className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">
                    {(INVENTORY_TRANSACTION_LABELS[pendingTx.type as InventoryTransactionType] ?? pendingTx.type)} ·{' '}
                    {itemName.get(pendingTx.item_id) ?? 'Item'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatNumber(pendingTx.quantity)} units · {formatDateTime(pendingTx.created_at)}
                  </p>
                </div>
                <Badge variant="warning">Pending</Badge>
                <ApprovalActions target={{ kind: 'transaction', transactionId: pendingTx.id }} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No transactions are waiting for your approval.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <ArrowLeftRight className="h-4 w-4 text-primary" aria-hidden />
              Reorder Alerts
            </CardTitle>
            <Link href="/inventory?lowStock=true" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {lowStockCount === 0
                ? 'Every item is above its minimum stock level.'
                : `${lowStockCount} item${lowStockCount === 1 ? '' : 's'} ${lowStockCount === 1 ? 'is' : 'are'} at or below minimum stock level. Review and reorder to avoid stock out.`}
            </p>
            <ButtonLink href="/inventory?lowStock=true" size="sm" className="mt-3">
              View Details
            </ButtonLink>
          </CardContent>
        </Card>

        <Card className={lowStockCount === 0 ? 'border-success-border bg-success-bg' : 'border-warning-border bg-warning-bg'}>
          <CardContent className="flex items-start gap-3 p-5">
            {lowStockCount === 0 ? (
              <CheckCircle2 className="h-8 w-8 shrink-0 text-success" aria-hidden />
            ) : (
              <AlertTriangle className="h-8 w-8 shrink-0 text-warning" aria-hidden />
            )}
            <div>
              <p className={`font-semibold ${lowStockCount === 0 ? 'text-success' : 'text-warning'}`}>
                {lowStockCount === 0 ? 'Inventory System is up to date!' : 'Inventory needs attention'}
              </p>
              <p className="text-sm text-muted-foreground">
                {lowStockCount === 0
                  ? 'All stock levels are healthy.'
                  : `${lowStockCount} item${lowStockCount === 1 ? '' : 's'} at or below minimum level.`}
                {lastTxAt ? ` Last updated ${formatDateTime(lastTxAt)}.` : ''}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Register (existing directory, preserved) */}
      <Card>
        <CardContent className="p-0">
          <Suspense fallback={<TableSkeleton rows={8} columns={9} />}>
            <InventoryList
              page={page}
              search={search}
              categoryId={categoryId}
              lowStock={lowStock}
              conditions={conditions}
              canManage={canManage}
              canTransact={canTransact}
              dialogRequested={dialogRequested}
            />
          </Suspense>
        </CardContent>
      </Card>
    </div>
  );
}

async function InventoryList({
  page,
  search,
  categoryId,
  lowStock,
  conditions,
  canManage,
  canTransact,
  dialogRequested,
}: {
  page: number;
  search: string;
  categoryId: string;
  lowStock: boolean;
  conditions: InventoryCondition[];
  canManage: boolean;
  canTransact: boolean;
  dialogRequested: boolean;
}) {
  const supabase = await createClient();

  let loadError: string | null = null;
  let items: InventoryItemRow[] = [];
  let total = 0;

  const { data: categoryRows, error: categoryError } = await supabase
    .from('inventory_categories')
    .select('id, name, code')
    .order('name', { ascending: true });

  if (categoryError) loadError = categoryError.message;

  const categories: CategoryOption[] = (
    (categoryRows ?? []) as unknown as { id: string; name: string; code: string }[]
  ).map(({ id, name }) => ({ id, name }));

  let query = supabase
    .from('inventory_items')
    .select('*, category:inventory_categories(id, name)', { count: 'exact' })
    .eq('is_active', true);

  if (search) {
    const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
    query = query.or(
      `name.ilike.${pattern},code.ilike.${pattern},location.ilike.${pattern}`,
    );
  }
  if (categoryId) query = query.eq('category_id', categoryId);
  if (conditions.length > 0) query = query.in('condition', conditions);

  if (!loadError) {
    if (lowStock) {
      const { data, error } = await query
        .gt('minimum_stock', 0)
        .order('name', { ascending: true })
        .limit(LOW_STOCK_SCAN_LIMIT);

      if (error) loadError = error.message;
      const lowItems = ((data ?? []) as unknown as InventoryItemRow[]).filter(
        (item) => item.quantity <= item.minimum_stock,
      );
      total = lowItems.length;
      items = lowItems.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    } else {
      const { data, count, error } = await query
        .order('name', { ascending: true })
        .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

      if (error) loadError = error.message;
      items = (data ?? []) as unknown as InventoryItemRow[];
      total = count ?? 0;
    }
  }

  let transactionItems: TransactionItemOption[] = [];
  let recipients: RecipientOption[] = [];

  if (!loadError && canTransact && dialogRequested) {
    const [itemResult, recipientResult] = await Promise.all([
      supabase
        .from('inventory_items')
        .select('id, name, code, quantity, unit, condition')
        .eq('is_active', true)
        .order('name', { ascending: true })
        .limit(OPTION_SCAN_LIMIT),
      supabase
        .from('profiles')
        .select('id, first_name, last_name')
        .eq('status', 'active')
        .order('first_name', { ascending: true })
        .limit(OPTION_SCAN_LIMIT),
    ]);

    if (itemResult.error) loadError = itemResult.error.message;
    transactionItems = (itemResult.data ?? []) as unknown as TransactionItemOption[];
    recipients = (recipientResult.data ?? []) as unknown as RecipientOption[];
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  if (loadError) {
    return (
      <div className="p-6">
        <ErrorState title="Could not load the inventory" description={loadError} />
      </div>
    );
  }

  const hasFilters =
    Boolean(search) || Boolean(categoryId) || lowStock || conditions.length > 0;

  if (items.length === 0 && !dialogRequested) {
    return (
      <div className="p-6">
        <EmptyState
          icon={<Package className="h-8 w-8" />}
          title={hasFilters ? 'No items match your search' : 'No inventory items yet'}
          description={
            hasFilters
              ? 'Try a different name, code or category.'
              : 'Add the first item to start tracking association stock.'
          }
          action={
            canManage ? (
              <ButtonLink href="/inventory?new=1">
                <Plus className="h-4 w-4" aria-hidden />
                New item
              </ButtonLink>
            ) : undefined
          }
        />
      </div>
    );
  }

  return (
    <InventoryDirectory
      items={items}
      categories={categories}
      transactionItems={transactionItems}
      recipients={recipients}
      page={page}
      totalPages={totalPages}
      total={total}
      pageSize={PAGE_SIZE}
      search={search}
      categoryId={categoryId}
      lowStock={lowStock}
      conditions={conditions}
      canManage={canManage}
      canTransact={canTransact}
    />
  );
}
