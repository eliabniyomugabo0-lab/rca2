'use client';

import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDate } from '@rca/shared';
import type { Vacancy, VacancyStatus } from '@rca/types';
import { VacancyForm } from './vacancy-form';
import { deleteVacancyAction, setVacancyStatusAction } from './actions';

export type VacancyRow = Vacancy & { department: { name: string } | null };

const STATUS_FILTERS: { value: VacancyStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'filled', label: 'Filled' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'closed', label: 'Closed' },
];

const humanize = (value: string) =>
  value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const statusVariant = (status: VacancyStatus): 'success' | 'secondary' | 'outline' | 'danger' =>
  status === 'open' ? 'success' : status === 'filled' ? 'secondary' : status === 'closed' ? 'outline' : 'danger';

const TYPE_CHIP: Record<Vacancy['employment_type'], string> = {
  full_time: 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300',
  part_time: 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300',
  contract: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  seasonal: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
  intern: 'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300',
  volunteer: 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
};

export function VacanciesDirectory({
  vacancies,
  departments = [],
  status,
  canManage,
}: {
  vacancies: VacancyRow[];
  departments?: { id: string; name: string }[];
  status?: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const navigate = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      router.push(`/vacancies?${next.toString()}`);
    },
    [router, searchParams],
  );

  const createRequested = searchParams.get('new') === '1';

  const changeStatus = async (id: string, next: VacancyStatus) => {
    setBusyId(id);
    setError(null);
    const result = await setVacancyStatusAction(id, { status: next });
    setBusyId(null);
    if (!result.ok) {
      setError(result.error?.message ?? 'Could not update the vacancy.');
      return;
    }
    router.refresh();
  };

  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
          {STATUS_FILTERS.map((filter) => (
            <button
              key={filter.value || 'all'}
              type="button"
              onClick={() => navigate({ status: filter.value || null })}
              aria-pressed={(status ?? '') === filter.value}
              className="focus-ring rounded"
            >
              <Badge variant={(status ?? '') === filter.value ? 'default' : 'outline'}>
                {filter.label}
              </Badge>
            </button>
          ))}
        </div>
        {canManage && (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            New vacancy
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="mx-4 mt-3 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {vacancies.length === 0 ? (
        <p className="p-6 text-sm text-muted-foreground">
          No vacancies {status ? `with status “${humanize(status)}”` : 'yet'}.
          {canManage ? ' Post the first opening to start recruiting.' : ''}
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Position Title</TableHead>
              <TableHead>Department</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Posted On</TableHead>
              <TableHead>Deadline</TableHead>
              <TableHead>Status</TableHead>
              {canManage && <TableHead className="text-right">Actions</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {vacancies.map((vacancy, index) => (
              <TableRow key={vacancy.id}>
                <TableCell className="text-muted-foreground">{index + 1}</TableCell>
                <TableCell>
                  <span className="block font-medium">{vacancy.title}</span>
                  {vacancy.qualifications && (
                    <span className="block max-w-[16rem] truncate text-xs text-muted-foreground">
                      {vacancy.qualifications}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {vacancy.department?.name ?? '—'}
                </TableCell>
                <TableCell>
                  <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${TYPE_CHIP[vacancy.employment_type]}`}>
                    {humanize(vacancy.employment_type)}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground">
                  {formatDate(vacancy.posted_date)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground">
                  {vacancy.closing_date ? formatDate(vacancy.closing_date) : 'Open until filled'}
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant(vacancy.status)}>{humanize(vacancy.status)}</Badge>
                </TableCell>
                {canManage && (
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Select
                        aria-label={`Status for ${vacancy.title}`}
                        className="h-8 w-auto"
                        value={vacancy.status}
                        disabled={busyId === vacancy.id}
                        onChange={(e) => void changeStatus(vacancy.id, e.target.value as VacancyStatus)}
                      >
                        <option value="open">Open</option>
                        <option value="filled">Filled</option>
                        <option value="on_hold">On hold</option>
                        <option value="closed">Closed</option>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeletingId(vacancy.id)}
                        aria-label={`Delete ${vacancy.title}`}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" aria-hidden />
                      </Button>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog
        open={createOpen || createRequested}
        onClose={() => {
          setCreateOpen(false);
          if (createRequested) navigate({ new: null });
        }}
        title="New vacancy"
        description="Post an opening linked to a department. Staff accounts are created separately once someone is appointed."
        className="sm:max-w-2xl"
      >
        <VacancyForm
          departments={departments}
          onDone={() => {
            setCreateOpen(false);
            if (createRequested) navigate({ new: null });
            else router.refresh();
          }}
          onCancel={() => setCreateOpen(false)}
        />
      </Dialog>

      <ConfirmDialog
        open={deletingId !== null}
        onClose={() => setDeletingId(null)}
        onConfirm={async () => {
          if (!deletingId) return;
          const result = await deleteVacancyAction(deletingId);
          if (result.ok) {
            setDeletingId(null);
            router.refresh();
          } else {
            setError(result.error?.message ?? 'Could not delete the vacancy.');
            setDeletingId(null);
          }
        }}
        title="Delete vacancy?"
        message="This permanently removes the vacancy posting. Appointed staff profiles are not affected."
        confirmLabel="Delete"
        destructive
      />
    </>
  );
}
