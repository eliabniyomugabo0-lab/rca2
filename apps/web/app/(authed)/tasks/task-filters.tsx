'use client';

import { X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from '@rca/shared';
import { TASK_PRIORITIES, TASK_STATUSES } from '@rca/types';

/**
 * Filter bar for the task list. Every change writes straight to the URL so
 * the server page can read the filters, and links stay shareable.
 */
export function TaskFilters({
  status,
  priority,
  overdue,
  departments,
  departmentId,
  from,
  to,
}: {
  /** Raw `?status=` value (comma separated). */
  status?: string;
  /** Raw `?priority=` value. */
  priority?: string;
  overdue: boolean;
  departments: { id: string; name: string }[];
  departmentId?: string;
  from?: string;
  to?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const navigate = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      router.push(`/tasks?${next.toString()}`);
    },
    [router, searchParams],
  );

  // The select shows a single status; the URL keeps csv support for deep links.
  const currentStatus = status?.split(',')[0] ?? '';
  const hasFilters = Boolean(currentStatus || priority || overdue || departmentId || from || to);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Filter by department"
        className="w-auto min-w-[10rem]"
        value={departmentId ?? ''}
        onChange={(event) => navigate({ departmentId: event.target.value || null, page: null })}
      >
        <option value="">All Departments</option>
        {departments.map((dept) => (
          <option key={dept.id} value={dept.id}>
            {dept.name}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Filter by status"
        className="w-auto min-w-[10rem]"
        value={currentStatus}
        onChange={(event) => navigate({ status: event.target.value || null, page: null })}
      >
        <option value="">All statuses</option>
        {TASK_STATUSES.map((value) => (
          <option key={value} value={value}>
            {TASK_STATUS_LABELS[value]}
          </option>
        ))}
      </Select>

      <Select
        aria-label="Filter by priority"
        className="w-auto min-w-[9rem]"
        value={priority ?? ''}
        onChange={(event) => navigate({ priority: event.target.value || null, page: null })}
      >
        <option value="">All priorities</option>
        {TASK_PRIORITIES.map((value) => (
          <option key={value} value={value}>
            {TASK_PRIORITY_LABELS[value]}
          </option>
        ))}
      </Select>

      <button
        type="button"
        onClick={() => navigate({ overdue: overdue ? null : 'true', page: null })}
        aria-pressed={overdue}
        className="focus-ring rounded"
      >
        <Badge variant={overdue ? 'danger' : 'outline'}>Overdue</Badge>
      </button>

      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        From
        <Input
          type="date"
          aria-label="Tasks created from date"
          className="w-36"
          defaultValue={from ?? ''}
          onChange={(event) => navigate({ from: event.target.value || null, page: null })}
        />
      </label>
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        To
        <Input
          type="date"
          aria-label="Tasks created to date"
          className="w-36"
          defaultValue={to ?? ''}
          onChange={(event) => navigate({ to: event.target.value || null, page: null })}
        />
      </label>

      {hasFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            navigate({
              status: null,
              priority: null,
              overdue: null,
              departmentId: null,
              from: null,
              to: null,
              page: null,
            })
          }
        >
          <X className="h-4 w-4" aria-hidden />
          Clear
        </Button>
      )}
    </div>
  );
}
