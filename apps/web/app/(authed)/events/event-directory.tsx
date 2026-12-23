'use client';

import { Pencil, Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { Pagination } from '@/components/shared/pagination';
import { SearchInput } from '@/components/shared/search-input';
import { EventStatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EVENT_STATUS_LABELS, formatDateTime } from '@rca/shared';
import { EVENT_STATUSES, type EventStatus } from '@rca/types';
import { EventForm } from './event-form';

/** Row shape produced by the server page (event + embedded creator). */
export interface EventRow {
  id: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string | null;
  location: string | null;
  status: EventStatus;
  created_by: string;
  created_at: string;
  creator: { first_name: string; last_name: string } | null;
}

/**
 * Client half of the events list: owns search, status filtering, paging and
 * the create / edit dialogs, and re-issues navigations that the server page
 * reads.
 */
export function EventDirectory({
  events,
  page,
  totalPages,
  total,
  pageSize,
  search,
  status,
  canManage,
}: {
  events: EventRow[];
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  search: string;
  status?: EventStatus;
  canManage: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<EventRow | null>(null);

  const navigate = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      router.push(`/events?${next.toString()}`);
    },
    [router, searchParams],
  );

  // The create dialog is also reachable via /events?new=1 (deep link from the
  // page header and the empty state).
  const createRequested = searchParams.get('new') === '1' && canManage;

  const closeCreate = useCallback(() => {
    setCreateOpen(false);
    if (createRequested) navigate({ new: null });
  }, [createRequested, navigate]);

  const filterParams: Record<string, string> = {};
  if (search) filterParams.q = search;
  if (status) filterParams.status = status;

  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
        <SearchInput
          value={search}
          onChange={(value) => navigate({ q: value || null, page: null })}
          placeholder="Search title, location or description…"
          label="Search events"
        />

        <div className="flex flex-wrap items-center gap-2">
          {EVENT_STATUSES.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => navigate({ status: status === value ? null : value, page: null })}
              aria-pressed={status === value}
              className="focus-ring rounded"
            >
              <Badge variant={status === value ? 'default' : 'outline'}>
                {EVENT_STATUS_LABELS[value]}
              </Badge>
            </button>
          ))}
          {canManage && !createRequested && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              New event
            </Button>
          )}
        </div>
      </div>

      {events.length === 0 ? (
        <div className="p-6">
          <EmptyState
            icon={<Plus className="h-8 w-8" />}
            title={search || status ? 'No events match your filters' : 'No events yet'}
            description={
              search || status
                ? 'Try a different search term or clear the status filter.'
                : 'Create the first event to start publishing fixtures and gatherings.'
            }
            action={
              canManage ? (
                <Button onClick={() => setCreateOpen(true)}>
                  <Plus className="h-4 w-4" aria-hidden />
                  New event
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Status</TableHead>
                {canManage && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell>
                    <span className="block font-medium">{event.title}</span>
                    {event.description && (
                      <span className="block max-w-md truncate text-xs text-muted-foreground">
                        {event.description}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatDateTime(event.start_date)}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{event.location ?? '—'}</TableCell>
                  <TableCell>
                    <EventStatusBadge status={event.status} />
                  </TableCell>
                  {canManage && (
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => setEditing(event)}>
                        <Pencil className="h-4 w-4" aria-hidden />
                        Edit
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div className="px-4">
            <Pagination
              page={page}
              totalPages={totalPages}
              total={total}
              pageSize={pageSize}
              label="events"
              onPageChange={(next) => navigate({ page: String(next) })}
            />
          </div>
        </>
      )}

      <Dialog
        open={createOpen || createRequested}
        onClose={closeCreate}
        title="New event"
        description="Events become visible to everyone with the event.view permission."
        className="sm:max-w-xl"
      >
        <EventForm mode="create" onDone={closeCreate} onCancel={closeCreate} />
      </Dialog>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title="Edit event"
        description="Changes are published immediately to everyone who can see the event."
        className="sm:max-w-xl"
      >
        {editing && (
          <EventForm
            mode="edit"
            event={editing}
            onDone={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        )}
      </Dialog>
    </>
  );
}
