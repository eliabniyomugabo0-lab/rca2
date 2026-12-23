'use client';

import { Eye, Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState, useTransition } from 'react';
import Image from 'next/image';
import { Pagination } from '@/components/shared/pagination';
import { SearchInput } from '@/components/shared/search-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { TableSkeleton } from '@/components/ui/feedback';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getInitials } from '@rca/shared';
import { DepartmentForm, type ProfileOption } from './department-form';

const CODE_TONES = [
  'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300',
  'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
  'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300',
  'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
  'bg-cyan-100 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-300',
] as const;

function codeTone(code: string): number {
  let sum = 0;
  for (const ch of code) sum += ch.charCodeAt(0);
  return sum % CODE_TONES.length;
}

/** Row shape produced by the server page (head join + child count embedded). */
export interface DepartmentListRow {
  id: string;
  name: string;
  code: string;
  description: string | null;
  head_id: string | null;
  is_active: boolean;
  created_at: string;
  head: { id: string; first_name: string; last_name: string; avatar_url?: string | null } | null;
  department_members: { count: number }[];
}

/**
 * Client half of the department directory: owns search, paging and the
 * create dialog, and re-issues navigations that the server page reads.
 */
export function DepartmentDirectory({
  departments,
  page,
  totalPages,
  total,
  pageSize,
  search,
  canManage,
  profileOptions,
  selectedId,
}: {
  departments: DepartmentListRow[];
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  search: string;
  canManage: boolean;
  profileOptions: ProfileOption[];
  selectedId?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [pendingList, setPendingList] = useState(false);

  const navigate = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      // Only list-affecting changes earn the skeleton; dialog deep links
      // re-render the very same data.
      setPendingList(['q', 'page'].some((key) => key in updates));
      startTransition(() => {
        router.push(`/departments?${next.toString()}`);
      });
    },
    [router, searchParams, startTransition],
  );

  // The create dialog is also reachable via /departments?new=1 (deep link).
  const createRequested = searchParams.get('new') === '1';

  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
        <SearchInput
          value={search}
          onChange={(value) => navigate({ q: value || null, page: null })}
          placeholder="Search name or code…"
          label="Search departments"
        />

        {canManage && (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            New department
          </Button>
        )}
      </div>

      {pendingList && isPending ? (
        <TableSkeleton rows={5} columns={6} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Department</TableHead>
              <TableHead>Code</TableHead>
              <TableHead>Manager</TableHead>
              <TableHead>Staff Count</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {departments.map((department, index) => {
              const memberCount = department.department_members?.[0]?.count ?? 0;
              const isSelected = selectedId === department.id;
              return (
                <TableRow key={department.id} className={isSelected ? 'bg-primary/5' : undefined}>
                  <TableCell className="text-muted-foreground">{(page - 1) * pageSize + index + 1}</TableCell>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => navigate({ selected: department.id })}
                      aria-current={isSelected ? 'true' : undefined}
                      className="focus-ring block max-w-full truncate rounded text-left font-medium hover:text-primary"
                    >
                      {department.name}
                    </button>
                  </TableCell>
                  <TableCell>
                    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${CODE_TONES[codeTone(department.code)]}`}>
                      {department.code}
                    </span>
                  </TableCell>
                  <TableCell>
                    {department.head ? (
                      <span className="flex items-center gap-2">
                        {department.head.avatar_url?.includes('supabase.co') ? (
                          <span className="relative h-8 w-8 shrink-0 overflow-hidden rounded-full">
                            <Image src={department.head.avatar_url} alt="" fill sizes="32px" className="object-cover" />
                          </span>
                        ) : (
                          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                            {getInitials(department.head.first_name, department.head.last_name)}
                          </span>
                        )}
                        <span className="truncate">
                          {department.head.first_name} {department.head.last_name}
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="tabular-nums">{memberCount}</TableCell>
                  <TableCell>
                    <Badge variant={department.is_active ? 'success' : 'danger'}>
                      {department.is_active ? 'Active' : 'Inactive'}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <span className="flex justify-end gap-1.5">
                      <Link
                        href={`/departments/${department.id}`}
                        aria-label={`View ${department.name}`}
                        title="View department"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
                      >
                        <Eye className="h-4 w-4" aria-hidden />
                      </Link>
                      <Link
                        href={`/departments/${department.id}`}
                        aria-label={`Edit ${department.name}`}
                        title="Edit department"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                      </Link>
                    </span>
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
          label="departments"
          onPageChange={(next) => navigate({ page: String(next) })}
        />
      </div>

      <Dialog
        open={createOpen || createRequested}
        onClose={() => {
          setCreateOpen(false);
          if (createRequested) navigate({ new: null });
        }}
        title="New department"
        description="Departments group staff and scope the tasks they own."
        className="sm:max-w-xl"
      >
        <DepartmentForm
          mode="create"
          profileOptions={profileOptions}
          onDone={() => {
            setCreateOpen(false);
            if (createRequested) navigate({ new: null });
            else router.refresh();
          }}
          onCancel={() => {
            setCreateOpen(false);
            if (createRequested) navigate({ new: null });
          }}
        />
      </Dialog>
    </>
  );
}
