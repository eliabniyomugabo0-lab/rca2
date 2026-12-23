'use client';

import { Eye, Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState, useTransition } from 'react';
import { Pagination } from '@/components/shared/pagination';
import { SearchInput } from '@/components/shared/search-input';
import { OverdueBadge, TaskPriorityBadge, TaskStatusBadge } from '@/components/shared/status-badge';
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
import { formatDate, formatFullName, isOverdue } from '@rca/shared';
import type { TaskPriority, TaskStatus } from '@rca/types';
import { TaskFilters } from './task-filters';
import { TaskForm } from './task-form';

/** Row shape produced by the server page (department + assignees embedded). */
export interface TaskListRow {
  id: string;
  reference: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  created_at: string;
  department: { id: string; name: string } | null;
  assignees: {
    profile_id: string;
    profile: { id: string; first_name: string; last_name: string } | null;
  }[];
}

/**
 * Client half of the task list: owns search, filters, paging and the create
 * dialog, and re-issues navigations that the server page reads.
 */
export function TaskDirectory({
  tasks,
  page,
  totalPages,
  total,
  pageSize,
  search,
  status,
  priority,
  overdue,
  departmentId,
  from,
  to,
  canCreate,
  departments,
  assignees,
}: {
  tasks: TaskListRow[];
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  search: string;
  status?: string;
  priority?: string;
  overdue: boolean;
  departmentId?: string;
  from?: string;
  to?: string;
  canCreate: boolean;
  departments: { id: string; name: string }[];
  assignees: { id: string; first_name: string; last_name: string; position: string | null }[];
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
      setPendingList(
        ['q', 'page', 'status', 'priority', 'overdue', 'departmentId', 'from', 'to'].some((key) => key in updates),
      );
      startTransition(() => {
        router.push(`/tasks?${next.toString()}`);
      });
    },
    [router, searchParams, startTransition],
  );

  // The create dialog is also reachable via /tasks?new=1 (deep link).
  const createRequested = searchParams.get('new') === '1';

  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center lg:justify-between">
        <SearchInput
          value={search}
          onChange={(value) => navigate({ q: value || null, page: null })}
          placeholder="Search title or reference…"
          label="Search tasks"
        />

        <div className="flex flex-wrap items-center gap-2">
          <TaskFilters
            status={status}
            priority={priority}
            overdue={overdue}
            departments={departments}
            departmentId={departmentId}
            from={from}
            to={to}
          />
          {canCreate && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              New task
            </Button>
          )}
        </div>
      </div>

      {pendingList && isPending ? (
        <TableSkeleton rows={6} columns={7} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Task Title</TableHead>
              <TableHead>Department</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Due Date</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Assigned To</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tasks.map((task, index) => {
              const overdueMarker = isOverdue(task.status, task.due_date);
              const assigneeNames = task.assignees
                .map((row) =>
                  row.profile ? formatFullName(row.profile.first_name, row.profile.last_name) : '',
                )
                .filter(Boolean);
              return (
                <TableRow key={task.id}>
                  <TableCell className="text-muted-foreground">{(page - 1) * pageSize + index + 1}</TableCell>
                  <TableCell>
                    <Link
                      href={`/tasks/${task.id}`}
                      className="font-medium text-primary hover:underline focus-ring rounded"
                    >
                      {task.title}
                    </Link>
                    <span className="block font-mono text-xs text-muted-foreground">{task.reference}</span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{task.department?.name ?? '—'}</TableCell>
                  <TableCell>
                    <TaskPriorityBadge priority={task.priority} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={
                          overdueMarker ? 'font-medium text-destructive' : 'text-muted-foreground'
                        }
                      >
                        {task.due_date ? formatDate(task.due_date) : '—'}
                      </span>
                      <OverdueBadge overdue={overdueMarker} />
                    </span>
                  </TableCell>
                  <TableCell>
                    <TaskStatusBadge status={task.status} />
                  </TableCell>
                  <TableCell className="max-w-[12rem] truncate text-muted-foreground">
                    {assigneeNames.length > 0
                      ? assigneeNames.length > 1
                        ? `${assigneeNames[0]} +${assigneeNames.length - 1} more`
                        : assigneeNames[0]
                      : '—'}
                  </TableCell>
                  <TableCell>
                    <span className="flex justify-end gap-1.5">
                      <Link
                        href={`/tasks/${task.id}`}
                        aria-label={`View ${task.title}`}
                        title="View task"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
                      >
                        <Eye className="h-4 w-4" aria-hidden />
                      </Link>
                      <Link
                        href={`/tasks/${task.id}`}
                        aria-label={`Edit ${task.title}`}
                        title="Edit task"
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
          label="tasks"
          onPageChange={(next) => navigate({ page: String(next) })}
        />
      </div>

      <Dialog
        open={createOpen || createRequested}
        onClose={() => {
          setCreateOpen(false);
          if (createRequested) navigate({ new: null });
        }}
        title="New task"
        description="Describe the work, pick who owns it and when it is due."
        className="sm:max-w-2xl"
      >
        <TaskForm
          departments={departments}
          assignees={assignees}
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
