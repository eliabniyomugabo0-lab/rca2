import { Activity, AlertTriangle, CheckCircle2, Clock3, Send } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { formatDateTime, formatNumber } from '@rca/shared';
import { requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export const metadata = { title: 'Notification delivery monitor' };

interface DeliveryRow {
  id: string;
  notification_id: string;
  user_id: string;
  channel: string;
  status: string;
  attempts: number;
  last_error: string | null;
  next_retry_at: string | null;
  sent_at: string | null;
  created_at: string;
}

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'secondary' | 'outline'> = {
  delivered: 'success',
  sent: 'secondary',
  queued: 'warning',
  failed: 'danger',
  skipped: 'outline',
};

export default async function NotificationDeliveriesPage() {
  // Page-level guard: missing permission redirects gracefully instead of
  // throwing into the error boundary (previously a hard crash when the
  // notifications.* codes were not yet seeded on the hosted project).
  await requirePagePermission('notifications.monitor');
  const supabase = await createClient();
  const countFor = (status?: string) => {
    let query = supabase.from('notification_deliveries').select('id', { count: 'exact', head: true });
    if (status) query = query.eq('status', status);
    return query;
  };
  const [all, queued, failed, delivered, recent] = await Promise.all([
    countFor(),
    countFor('queued'),
    countFor('failed'),
    countFor('delivered'),
    supabase
      .from('notification_deliveries')
      .select('id, notification_id, user_id, channel, status, attempts, last_error, next_retry_at, sent_at, created_at')
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  const error = all.error ?? queued.error ?? failed.error ?? delivered.error ?? recent.error;
  const rows = (recent.data ?? []) as DeliveryRow[];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Notification delivery monitor"
        description="In-app delivery ledger and provider status. A queued or sent record is not proof of delivery."
        breadcrumb={[{ label: 'Settings', href: '/settings' }, { label: 'Notifications', href: '/settings/notifications' }, { label: 'Delivery monitor' }]}
      />
      {error ? (
        <Card><CardContent className="p-6"><EmptyState icon={<Activity className="h-8 w-8" />} title="Delivery ledger unavailable" description={error.message} /></CardContent></Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Total deliveries" value={all.count ?? 0} icon={Send} />
            <Metric label="Queued" value={queued.count ?? 0} icon={Clock3} />
            <Metric label="Delivered" value={delivered.count ?? 0} icon={CheckCircle2} />
            <Metric label="Failed" value={failed.count ?? 0} icon={AlertTriangle} />
          </div>
          <Card>
            <CardHeader><CardTitle className="text-base">Recent delivery records</CardTitle></CardHeader>
            <CardContent className="p-0">
              {rows.length === 0 ? (
                <p className="px-4 pb-4 text-sm text-muted-foreground">No delivery records yet.</p>
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead><tr><th>Created</th><th>Channel</th><th>Status</th><th>Recipient ID</th><th>Attempts</th><th>Last error</th></tr></thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id}>
                          <td className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(row.created_at)}</td>
                          <td>{row.channel}</td>
                          <td><Badge variant={STATUS_TONE[row.status] ?? 'outline'}>{row.status}</Badge></td>
                          <td className="font-mono text-xs">{row.user_id}</td>
                          <td className="tabular-nums">{formatNumber(row.attempts)}</td>
                          <td className="max-w-[24rem] truncate text-xs text-muted-foreground" title={row.last_error ?? undefined}>{row.last_error ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">The current deployment records in-app delivery only. External delivery, retries, and webhooks are not configured.</p>
        </>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: number;
  icon: typeof Send;
}) {
  return (
    <Card>
      <CardContent className="flex items-center justify-between gap-3 p-4">
        <div>
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{formatNumber(value)}</p>
        </div>
        <Icon className="h-5 w-5 text-primary" aria-hidden />
      </CardContent>
    </Card>
  );
}
