import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { LinkPagination } from '@/components/shared/link-pagination';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  AUDIT_ACTION_LABELS,
  formatDateTime,
  toAuditLogDTO,
  toProfileSummary,
} from '@rca/shared';
import type { AuditAction, AuditLog, AuditLogDTO, Profile } from '@rca/types';
import { AUDIT_ACTIONS } from '@rca/types';
import { isoDateSchema } from '@rca/validation';

export const metadata = { title: 'Audit log' };

const PAGE_SIZE = 25;

type BadgeVariant = 'default' | 'secondary' | 'success' | 'warning' | 'danger' | 'info' | 'outline';

/** Colour follows the semantics of the action, matching the status badges. */
const ACTION_VARIANT: Record<AuditAction, BadgeVariant> = {
  create: 'success',
  update: 'info',
  delete: 'danger',
  login: 'secondary',
  logout: 'secondary',
  login_failed: 'danger',
  password_reset: 'warning',
  permission_denied: 'warning',
  export: 'outline',
  approve: 'success',
  reject: 'danger',
};

type ActorSummary = Pick<
  Profile,
  'id' | 'first_name' | 'last_name' | 'email' | 'avatar_url' | 'position'
>;

/** An `audit_logs` row with the actor join flattened in. */
type AuditLogRow = AuditLog & { actor: ActorSummary | null };

/** Ignore anything that is not a real calendar date rather than failing the page. */
function validDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return isoDateSchema.safeParse(value).success ? value : undefined;
}

/**
 * Audit trail viewer (FR-08, spec §22).
 *
 * Read-only: the table has no insert/update/delete policies for application
 * users, so this screen can only ever observe what the triggers recorded.
 */
export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; action?: string; from?: string; to?: string }>;
}) {
  await requirePagePermission('audit.view');
  const params = await searchParams;

  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const action = AUDIT_ACTIONS.find((value) => value === params.action);
  const from = validDate(params.from);
  const to = validDate(params.to);

  const supabase = await createClient();

  let query = supabase
    .from('audit_logs')
    .select(
      `id, action, table_name, record_id, ip_address, created_at,
       actor:profiles!audit_logs_user_id_fkey(id, first_name, last_name, email, avatar_url, position)`,
      { count: 'exact' },
    );

  if (action) query = query.eq('action', action);
  if (from) query = query.gte('created_at', from);
  // `to` is an inclusive calendar date — cover the whole day.
  if (to) query = query.lte('created_at', `${to}T23:59:59.999Z`);

  const { data, count, error } = await query
    .order('created_at', { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

  const rows = ((data ?? []) as unknown as AuditLogRow[]).map((row) =>
    toAuditLogDTO(row, row.actor ? toProfileSummary(row.actor) : null),
  );
  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const filterParams: Record<string, string> = {};
  if (action) filterParams.action = action;
  if (from) filterParams.from = from;
  if (to) filterParams.to = to;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit log"
        description="Who changed what, and when. Entries are written by database triggers and cannot be edited."
        breadcrumb={[{ label: 'Settings', href: '/settings' }, { label: 'Audit log' }]}
      />

      <Card>
        <CardContent className="pt-5">
          {/* Plain GET form — filtering needs no client JavaScript. */}
          <form method="get" className="flex flex-wrap items-end gap-3">
            <Field id="action" label="Action">
              <Select id="action" name="action" defaultValue={action ?? ''}>
                <option value="">All actions</option>
                {AUDIT_ACTIONS.map((value) => (
                  <option key={value} value={value}>
                    {AUDIT_ACTION_LABELS[value]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="from" label="From">
              <Input id="from" type="date" name="from" defaultValue={from ?? ''} />
            </Field>
            <Field id="to" label="To">
              <Input id="to" type="date" name="to" defaultValue={to ?? ''} />
            </Field>
            <Button type="submit" variant="outline" size="sm">
              Apply
            </Button>
            <Link href="/settings/audit">
              <Button variant="ghost" size="sm">
                Clear
              </Button>
            </Link>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {error ? (
            <div className="p-6">
              <EmptyState
                icon={<ShieldCheck className="h-8 w-8" />}
                title="Could not load the audit log"
                description={error.message}
              />
            </div>
          ) : rows.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<ShieldCheck className="h-8 w-8" />}
                title="No audit entries match"
                description={
                  action || from || to
                    ? 'Try widening the date range or clearing the action filter.'
                    : 'Nothing has been recorded yet.'
                }
              />
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Actor</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Table</TableHead>
                    <TableHead>Record</TableHead>
                    <TableHead>IP address</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((entry: AuditLogDTO) => (
                    <TableRow key={entry.id}>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {formatDateTime(entry.createdAt)}
                      </TableCell>
                      <TableCell className="font-medium">
                        {entry.actor ? entry.actor.fullName : '—'}
                      </TableCell>
                      <TableCell>
                        <Badge variant={ACTION_VARIANT[entry.action]}>
                          {AUDIT_ACTION_LABELS[entry.action]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{entry.tableName ?? '—'}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {entry.recordId ? (
                          <span title={entry.recordId}>{entry.recordId.slice(0, 8)}…</span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {entry.ipAddress ?? '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <LinkPagination
                page={page}
                totalPages={totalPages}
                total={total}
                pageSize={PAGE_SIZE}
                basePath="/settings/audit"
                params={filterParams}
                label="entries"
              />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
