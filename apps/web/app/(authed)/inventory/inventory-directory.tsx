'use client';

import { ArrowLeftRight, Package, Plus } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { Pagination } from '@/components/shared/pagination';
import { SearchInput } from '@/components/shared/search-input';
import { ConditionBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/feedback';
import { Select } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  cn,
  formatDate,
  formatNumber,
  formatRelativeTime,
  INVENTORY_CONDITION_LABELS,
  isLowStock,
} from '@rca/shared';
import { INVENTORY_CONDITIONS, type InventoryCondition } from '@rca/types';
import { inventoryImageUrl } from '@/lib/inventory-image';
import { InventoryForm, type CategoryOption } from './item-form';
import {
  TransactionForm,
  type RecipientOption,
  type TransactionItemOption,
} from './transaction-form';

/** One row of the inventory list as shaped by the server page. */
export interface InventoryItemRow {
  id: string;
  name: string;
  code: string;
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
  category: { id: string; name: string } | null;
}

/**
 * Client half of the inventory list: owns search, filter chips, paging and
 * the create / movement dialogs, and re-issues navigations that the server
 * page reads back.
 */
export function InventoryDirectory({
  items,
  categories,
  transactionItems,
  recipients,
  page,
  totalPages,
  total,
  pageSize,
  search,
  categoryId,
  lowStock,
  conditions,
  canManage,
  canTransact,
}: {
  items: InventoryItemRow[];
  categories: CategoryOption[];
  transactionItems: TransactionItemOption[];
  recipients: RecipientOption[];
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  search: string;
  categoryId: string;
  lowStock: boolean;
  conditions: InventoryCondition[];
  canManage: boolean;
  canTransact: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<InventoryItemRow | null>(null);

  const navigate = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      router.push(`/inventory?${next.toString()}`);
    },
    [router, searchParams],
  );

  // Deep-linked dialogs: /inventory?new=1 and /inventory?move=1&itemId=…
  const createRequested = searchParams.get('new') === '1';
  const moveRequested = searchParams.get('move') === '1';
  const moveItemId = searchParams.get('itemId') ?? '';

  const closeCreate = useCallback(() => {
    setCreateOpen(false);
    if (createRequested) navigate({ new: null });
    else router.refresh();
  }, [createRequested, navigate, router]);

  const closeMove = useCallback(() => {
    navigate({ move: null, itemId: null });
  }, [navigate]);

  const toggleCondition = (value: InventoryCondition) => {
    const selected = new Set(conditions);
    if (selected.has(value)) selected.delete(value);
    else selected.add(value);
    // Keep a canonical order so the URL stays stable.
    const next = INVENTORY_CONDITIONS.filter((condition) => selected.has(condition));
    navigate({ condition: next.join(',') || null, page: null });
  };

  const hasFilters = Boolean(search || categoryId || lowStock || conditions.length > 0);

  const clearFilters = () =>
    navigate({ q: null, categoryId: null, lowStock: null, condition: null, page: null });

  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <SearchInput
            value={search}
            onChange={(value) => navigate({ q: value || null, page: null })}
            placeholder="Search name, code or location…"
            label="Search inventory"
          />
          <Select
            aria-label="Filter by category"
            value={categoryId}
            onChange={(event) => navigate({ categoryId: event.target.value || null, page: null })}
            className="h-9 w-auto min-w-[11rem]"
          >
            <option value="">All categories</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {INVENTORY_CONDITIONS.map((condition) => {
            const active = conditions.includes(condition);
            return (
              <button
                key={condition}
                type="button"
                onClick={() => toggleCondition(condition)}
                aria-pressed={active}
                className="focus-ring rounded"
              >
                <Badge variant={active ? 'default' : 'outline'}>
                  {INVENTORY_CONDITION_LABELS[condition]}
                </Badge>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => navigate({ lowStock: lowStock ? null : 'true', page: null })}
            aria-pressed={lowStock}
            className="focus-ring rounded"
          >
            <Badge variant={lowStock ? 'warning' : 'outline'}>Low stock</Badge>
          </button>
          {canTransact && (
            <Button size="sm" variant="outline" onClick={() => navigate({ move: '1', itemId: null })}>
              <ArrowLeftRight className="h-4 w-4" aria-hidden />
              Record movement
            </Button>
          )}
          {canManage && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              New item
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={<Package className="h-8 w-8" />}
            title={hasFilters ? 'No items match your filters' : 'No inventory items yet'}
            description={
              hasFilters
                ? 'Try a different search, category or condition.'
                : 'Add the first item to start tracking association stock.'
            }
            action={
              hasFilters ? (
                <Button variant="outline" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : canManage ? (
                <Button onClick={() => setCreateOpen(true)}>
                  <Plus className="h-4 w-4" aria-hidden />
                  New item
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Item</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Stock</TableHead>
              <TableHead className="text-right">Minimum</TableHead>
              <TableHead>Condition</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Updated</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              const low = isLowStock(item);
              return (
                <TableRow key={item.id}>
                  <TableCell className="font-mono text-xs">{item.code}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-3">
                      {inventoryImageUrl(item.image_path) ? (
                        <span className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg">
                          <Image src={inventoryImageUrl(item.image_path) as string} alt="" fill sizes="40px" className="object-cover" />
                        </span>
                      ) : (
                        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
                          <Package className="h-5 w-5" />
                        </span>
                      )}
                      <Link
                        href={`/inventory/${item.id}`}
                        className="font-medium hover:underline focus-ring rounded"
                      >
                        {item.name}
                      </Link>
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {item.category?.name ?? '—'}
                  </TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        'font-medium tabular-nums',
                        low && 'text-warning',
                      )}
                    >
                      {formatNumber(item.quantity)} {item.unit}
                    </span>
                    {low && (
                      <Badge variant="warning" className="ml-2">
                        Low stock
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatNumber(item.minimum_stock)}
                  </TableCell>
                  <TableCell>
                    <ConditionBadge condition={item.condition} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{item.location ?? '—'}</TableCell>
                  <TableCell
                    className="text-muted-foreground"
                    title={formatDate(item.updated_at)}
                  >
                    {formatRelativeTime(item.updated_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Link href={`/inventory/${item.id}`}>
                        <Button variant="ghost" size="sm">
                          View
                        </Button>
                      </Link>
                      {canManage && (
                        <Button variant="ghost" size="sm" onClick={() => setEditing(item)}>
                          Edit
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <div className="px-4">
        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          label="items"
          onPageChange={(next) => navigate({ page: String(next) })}
        />
      </div>

      <Dialog
        open={createOpen || createRequested}
        onClose={closeCreate}
        title="New inventory item"
        description="Opening quantity is recorded as the item's starting balance."
        className="sm:max-w-2xl"
      >
        <InventoryForm mode="create" categories={categories} onDone={closeCreate} />
      </Dialog>

      <Dialog
        open={moveRequested}
        onClose={closeMove}
        title="Record stock movement"
        description="Every quantity change is stored as a transaction for audit."
        className="sm:max-w-2xl"
      >
        <TransactionForm
          items={transactionItems}
          recipients={recipients}
          defaultItemId={moveItemId}
          onDone={closeMove}
        />
      </Dialog>

      <Dialog
        open={!!editing}
        onClose={() => setEditing(null)}
        title="Edit inventory item"
        description="Stock quantity changes only through recorded movements."
        className="sm:max-w-2xl"
      >
        {editing && (
          <InventoryForm
            mode="edit"
            item={editing}
            categories={categories}
            onDone={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        )}
      </Dialog>
    </>
  );
}
