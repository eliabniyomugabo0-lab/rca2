import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  FileBarChart,
  FileText,
  Printer,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { OPEN_TASK_STATUSES, formatNumber, toAppError } from '@rca/shared';
import { REPORT_MODULES, type ReportModule } from '@rca/types';
import { reportQuerySchema } from '@rca/validation';
import { buildReport, type ReportTable } from './report-data';
import { PrintReportButton } from './print-button';

export const metadata = { title: 'Reports' };

/** Columns that read better in the primary (non-muted) style. */
const EMPHASISED_COLUMNS = new Set(['Name', 'Title', 'Item', 'Department']);

/**
 * Module names come from the `REPORT_MODULES` enum, which has no label map —
 * derive the heading instead of hardcoding a second copy of the vocabulary.
 * `stock_movements` → `Stock movements`.
 */
function moduleLabel(module: ReportModule): string {
  const words = module.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Figures + summary table for the selected module. */
function ReportBody({
  report,
  module,
  from,
  to,
}: {
  report: ReportTable;
  module: ReportModule;
  from?: string;
  to?: string;
}) {
  const { columns, rows, aggregates, truncated } = report;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {aggregates.map((figure) => (
          <div key={figure.label} className="rounded-lg border border-border bg-surface p-4 shadow-sm">
            <p className="text-sm text-muted-foreground">{figure.label}</p>
            <p className="mt-2 text-2xl font-semibold">{figure.value}</p>
          </div>
        ))}
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>{moduleLabel(module)}</CardTitle>
            <CardDescription>
              {from || to ? `${from ? `From ${from}` : 'All time'}${to ? ` to ${to}` : ''}` : 'All available records'}
            </CardDescription>
          </div>
          {truncated && <Badge variant="warning">First rows only</Badge>}
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<FileBarChart className="h-8 w-8" />}
                title="No records in this range"
                description="Widen the date range or pick another module."
              />
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    {columns.map((column) => (
                      <TableHead key={column}>{column}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row, index) => (
                    <TableRow key={`${module}-${index}`}>
                      {row.map((cell, cellIndex) => {
                        const column = columns[cellIndex] ?? '';
                        return (
                          <TableCell
                            key={column || String(cellIndex)}
                            className={EMPHASISED_COLUMNS.has(column) ? 'font-medium' : 'text-muted-foreground'}
                          >
                            {cell}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
                {truncated
                  ? `Showing the first ${rows.length} matching records; totals above cover the full range.`
                  : 'Totals are computed by the database over the full range.'}
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}

const HUB_SCAN_LIMIT = 500;
const SEGMENT_COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#9333ea', '#14b8a6'] as const;

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ module?: string; from?: string; to?: string; period?: string }>;
}) {
  const user = await requirePagePermission('report.view');
  const params = await searchParams;

  if (!hasPermission(user.profile, 'report.view')) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <BarChart3 className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Reports &amp; Analytics</h1>
            <p className="text-sm text-muted-foreground">View insights, generate reports and track performance</p>
          </div>
        </div>
        <EmptyState
          title="You do not have access to reports"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const from = (params.from ?? '').trim() || undefined;
  const to = (params.to ?? '').trim() || undefined;
  const period = params.period === '3' || params.period === '12' ? Number(params.period) : 6;

  const parsed = reportQuerySchema.safeParse({
    module: params.module ?? 'staff',
    format: 'json',
    from,
    to,
  });

  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'The selected date range is not valid.';
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <BarChart3 className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Reports &amp; Analytics</h1>
            <p className="text-sm text-muted-foreground">View insights, generate reports and track performance</p>
          </div>
        </div>
        <ErrorState title="Invalid report parameters" description={message} />
        <div className="flex justify-center">
          <Link href="/reports">
            <Button variant="outline" size="sm">
              Reset report
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  const module = parsed.data.module;
  const canExport = hasPermission(user.profile, 'report.export');
  const canViewActivity = hasPermission(user.profile, 'audit.view');

  let report: ReportTable | null = null;
  let loadError: string | null = null;
  const restricted = module === 'activity' && !canViewActivity;

  if (!restricted) {
    try {
      report = await buildReport({ module, from, to });
    } catch (error) {
      loadError = toAppError(error).message;
    }
  }

  const rangeParams = new URLSearchParams();
  if (from) rangeParams.set('from', from);
  if (to) rangeParams.set('to', to);

  const moduleHref = (value: ReportModule) => {
    const search = new URLSearchParams(rangeParams);
    search.set('module', value);
    return `/reports?${search.toString()}`;
  };

  const exportSearch = new URLSearchParams(rangeParams);
  exportSearch.set('module', module);
  exportSearch.set('format', 'csv');
  const exportHref = `/reports/export?${exportSearch.toString()}`;

  // --- Analytics hub (exact tile counts + bounded cumulative series) ---
  const supabase = await createClient();
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const thirtyDaysAgo = new Date(todayStart.getTime() - 30 * 24 * 60 * 60 * 1000);

  const [
    profilesTotalCount,
    profilesActiveCount,
    documentsTotalCount,
    eventsTotalCount,
    tasksTotalCount,
    vacanciesCount,
    completedTasksCount,
    pendingTasksCount,
    upcomingEventsCount,
    newDocumentsCount,
    { data: profileRows },
    { data: taskRows },
    { data: documentRows },
    { data: eventRows },
    { data: departmentRows },
  ] = await Promise.all([
    supabase.from('profiles').select('id', { count: 'exact', head: true }),
    supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('status', 'active'),
    supabase.from('documents').select('id', { count: 'exact', head: true }),
    supabase.from('events').select('id', { count: 'exact', head: true }),
    supabase.from('tasks').select('id', { count: 'exact', head: true }),
    supabase.from('vacancies').select('id', { count: 'exact', head: true }),
    supabase.from('tasks').select('id', { count: 'exact', head: true }).eq('status', 'completed'),
    supabase.from('tasks').select('id', { count: 'exact', head: true }).in('status', [...OPEN_TASK_STATUSES]),
    supabase.from('events').select('id', { count: 'exact', head: true }).gte('start_date', todayStart.toISOString()),
    supabase.from('documents').select('id', { count: 'exact', head: true }).gte('created_at', thirtyDaysAgo.toISOString()),
    supabase
      .from('profiles')
      .select('department_id, created_at')
      .order('created_at', { ascending: true })
      .limit(HUB_SCAN_LIMIT),
    supabase.from('tasks').select('created_at').order('created_at', { ascending: true }).limit(HUB_SCAN_LIMIT),
    supabase.from('documents').select('created_at').order('created_at', { ascending: true }).limit(HUB_SCAN_LIMIT),
    supabase.from('events').select('created_at').order('created_at', { ascending: true }).limit(HUB_SCAN_LIMIT),
    supabase.from('departments').select('id, name').order('name', { ascending: true }).limit(100),
  ]);

  const profiles = (profileRows ?? []) as { department_id: string | null; created_at: string }[];
  const departments = (departmentRows ?? []) as { id: string; name: string }[];
  const deptName = new Map(departments.map((d) => [d.id, d.name]));

  const deptStaffCounts = new Map<string, number>();
  for (const p of profiles) {
    const label = p.department_id ? (deptName.get(p.department_id) ?? 'Unknown department') : 'No department';
    deptStaffCounts.set(label, (deptStaffCounts.get(label) ?? 0) + 1);
  }
  const deptEntries = [...deptStaffCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
  const donutTotal = profiles.length;
  const donutSegments = (() => {
    const top = deptEntries.slice(0, 4);
    const rest = deptEntries.slice(4).reduce((sum, e) => sum + e.count, 0);
    const entries = rest > 0 ? [...top, { label: 'Others', count: rest }] : top;
    const RADIUS = 44;
    const C = 2 * Math.PI * RADIUS;
    let consumed = 0;
    return entries.map((entry, i) => {
      const length = donutTotal === 0 ? 0 : (entry.count / donutTotal) * C;
      const seg = {
        ...entry,
        color: SEGMENT_COLORS[i % SEGMENT_COLORS.length] ?? '#2563eb',
        dashArray: `${Math.max(0, length - 2)} ${Math.max(0, C - length + 2)}`,
        dashOffset: -consumed,
        pct: donutTotal === 0 ? 0 : Math.round((entry.count / donutTotal) * 100),
      };
      consumed += length;
      return seg;
    });
  })();

  const monthBuckets: { key: string; label: string; end: Date }[] = [];
  for (let i = period - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthBuckets.push({
      key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
      label: start.toLocaleString('en-GB', { month: 'short' }),
      end: new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999),
    });
  }
  const cumulative = (rows: { created_at: string }[] | null | undefined) =>
    monthBuckets.map((bucket) => (rows ?? []).filter((r) => new Date(r.created_at) <= bucket.end).length);
  const staffSeries = cumulative(profileRows as { created_at: string }[] | null);
  const taskSeries = cumulative(taskRows as { created_at: string }[] | null);
  const documentSeries = cumulative(documentRows as { created_at: string }[] | null);
  const eventSeries = cumulative(eventRows as { created_at: string }[] | null);
  const chartMax = Math.max(1, ...staffSeries, ...taskSeries, ...documentSeries, ...eventSeries);

  const CHART_W = 640;
  const CHART_H = 210;
  const PAD_L = 34;
  const PAD_R = 10;
  const PAD_T = 10;
  const PAD_B = 26;
  const xFor = (i: number) =>
    PAD_L + (monthBuckets.length <= 1 ? (CHART_W - PAD_L - PAD_R) / 2 : (i * (CHART_W - PAD_L - PAD_R)) / (monthBuckets.length - 1));
  const yFor = (value: number) => PAD_T + (1 - value / chartMax) * (CHART_H - PAD_T - PAD_B);
  const pointsFor = (series: number[]) => series.map((v, i) => `${xFor(i)},${yFor(v)}`).join(' ');

  const stats = [
    { label: 'Total Staff', value: profilesTotalCount.count ?? 0, icon: Users, cardClass: 'bg-blue-50 dark:bg-blue-500/10', iconClass: 'bg-blue-600 text-white' },
    { label: 'Active Staff', value: profilesActiveCount.count ?? 0, icon: CheckCircle2, cardClass: 'bg-emerald-50 dark:bg-emerald-500/10', iconClass: 'bg-emerald-600 text-white' },
    { label: 'Total Documents', value: documentsTotalCount.count ?? 0, icon: FileText, cardClass: 'bg-violet-50 dark:bg-violet-500/10', iconClass: 'bg-violet-600 text-white' },
    { label: 'Total Events', value: eventsTotalCount.count ?? 0, icon: CalendarDays, cardClass: 'bg-amber-50 dark:bg-amber-500/10', iconClass: 'bg-amber-500 text-white' },
  ];

  const activityRows = [
    { label: 'Completed Tasks', value: completedTasksCount.count ?? 0, icon: CheckCircle2, iconClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300' },
    { label: 'Pending Tasks', value: pendingTasksCount.count ?? 0, icon: Clock3, iconClass: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300' },
    { label: 'Upcoming Events', value: upcomingEventsCount.count ?? 0, icon: CalendarDays, iconClass: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' },
    { label: 'New Documents', value: newDocumentsCount.count ?? 0, icon: FileText, iconClass: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300' },
  ];

  const moduleBars = [
    { label: 'Staff', value: profilesTotalCount.count ?? 0, color: '#2563eb' },
    { label: 'Documents', value: documentsTotalCount.count ?? 0, color: '#16a34a' },
    { label: 'Tasks', value: tasksTotalCount.count ?? 0, color: '#f59e0b' },
    { label: 'Events', value: eventsTotalCount.count ?? 0, color: '#9333ea' },
    { label: 'Recruitment', value: vacanciesCount.count ?? 0, color: '#14b8a6' },
  ];
  const moduleBarMax = Math.max(1, ...moduleBars.map((b) => b.value));

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <BarChart3 className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Reports &amp; Analytics</h1>
            <p className="text-sm text-muted-foreground">View insights, generate reports and track performance</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form method="get" action="/reports" className="flex items-center gap-2">
            <input type="hidden" name="module" value={module} />
            {from ? <input type="hidden" name="from" value={from} /> : null}
            {to ? <input type="hidden" name="to" value={to} /> : null}
            <label className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
              <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden />
              <select name="period" defaultValue={period} aria-label="Chart period" className="bg-transparent outline-none">
                <option value={3}>Last 3 Months</option>
                <option value={6}>Last 6 Months</option>
                <option value={12}>Last 12 Months</option>
              </select>
            </label>
            <button type="submit" className="rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-muted">
              Apply
            </button>
          </form>
          {canExport && (
            <ButtonLink href={exportHref}>
              <Download className="h-4 w-4" aria-hidden />
              Export Report
              <ChevronDown className="h-4 w-4 opacity-70" aria-hidden />
            </ButtonLink>
          )}
        </div>
      </div>

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-4 p-5">
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${stat.iconClass}`}>
                <stat.icon className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium">{stat.label}</p>
                <p className="text-3xl font-bold leading-tight tabular-nums">{formatNumber(stat.value)}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Overview + department donut + activity */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_290px]">
        <Card id="system-overview" className="scroll-mt-24">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <BarChart3 className="h-5 w-5 text-primary" aria-hidden />
              System Overview
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="mb-2 flex flex-wrap gap-4 text-xs font-medium text-muted-foreground">
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-blue-600" /> Staff</span>
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> Tasks</span>
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Documents</span>
              <span className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-violet-600" /> Events</span>
            </div>
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="w-full" role="img" aria-label="System overview cumulative chart">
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
              <polyline fill="none" stroke="#2563eb" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor(staffSeries)} />
              <polyline fill="none" stroke="#16a34a" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor(taskSeries)} />
              <polyline fill="none" stroke="#f59e0b" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor(documentSeries)} />
              <polyline fill="none" stroke="#9333ea" strokeWidth="2.5" strokeLinejoin="round" points={pointsFor(eventSeries)} />
              {monthBuckets.map((bucket, i) => (
                <g key={bucket.key}>
                  <circle cx={xFor(i)} cy={yFor(staffSeries[i] ?? 0)} r="3.5" fill="#2563eb" />
                  <circle cx={xFor(i)} cy={yFor(taskSeries[i] ?? 0)} r="3.5" fill="#16a34a" />
                  <circle cx={xFor(i)} cy={yFor(documentSeries[i] ?? 0)} r="3.5" fill="#f59e0b" />
                  <circle cx={xFor(i)} cy={yFor(eventSeries[i] ?? 0)} r="3.5" fill="#9333ea" />
                  <text x={xFor(i)} y={CHART_H - 8} textAnchor="middle" fontSize="11" className="fill-muted-foreground">
                    {bucket.label}
                  </text>
                </g>
              ))}
            </svg>
            <p className="text-xs text-muted-foreground">
              Cumulative records registered by month-end · last {period} months, scoped to records you can see
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              Department Analytics
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <div className="relative h-[118px] w-[118px] shrink-0">
              <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label="Staff by department">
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
                <span className="text-2xl font-bold leading-none tabular-nums">{formatNumber(profilesTotalCount.count ?? 0)}</span>
                <span className="text-xs text-muted-foreground">Total Staff</span>
              </span>
            </div>
            <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
              {donutSegments.length === 0 ? (
                <li className="text-muted-foreground">No staff profiles yet.</li>
              ) : (
                donutSegments.map((seg) => (
                  <li key={seg.label} className="flex items-center gap-2">
                    <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: seg.color }} />
                    <span className="min-w-0 flex-1 truncate">{seg.label}</span>
                    <span className="shrink-0 font-medium tabular-nums">
                      {seg.count} ({seg.pct}%)
                    </span>
                  </li>
                ))
              )}
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-primary" aria-hidden />
              Activity Summary
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-4">
              {activityRows.map((row) => (
                <li key={row.label} className="flex items-center gap-3">
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${row.iconClass}`}>
                    <row.icon className="h-5 w-5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{row.label}</span>
                  <span className="text-xl font-bold tabular-nums">{formatNumber(row.value)}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      {/* Module bars + top departments + quick actions */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_290px]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              Reports by Module
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex h-44 items-end gap-4 px-2">
              {moduleBars.map((bar) => (
                <div key={bar.label} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
                  <span className="text-sm font-bold tabular-nums">{formatNumber(bar.value)}</span>
                  <div
                    className="w-full max-w-16 rounded-t-lg"
                    style={{ height: `${Math.max(3, Math.round((bar.value / moduleBarMax) * 100))}%`, backgroundColor: bar.color }}
                    title={`${bar.label}: ${formatNumber(bar.value)}`}
                  />
                  <span className="truncate text-xs text-muted-foreground">{bar.label}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Record counts per module (Recruitment = vacancies)</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-amber-500" aria-hidden />
              Top Departments
            </CardTitle>
          </CardHeader>
          <CardContent>
            {deptEntries.length === 0 ? (
              <p className="text-sm text-muted-foreground">No staff profiles yet.</p>
            ) : (
              <ol className="space-y-3">
                {deptEntries.slice(0, 5).map((entry, i) => {
                  const pct = donutTotal === 0 ? 0 : Math.round((entry.count / donutTotal) * 100);
                  return (
                    <li key={entry.label} className="flex items-center gap-3 text-sm">
                      <span className="w-4 shrink-0 font-semibold text-muted-foreground">{i + 1}</span>
                      <span className="w-32 shrink-0 truncate font-medium">{entry.label}</span>
                      <span className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary">
                        <span
                          className="block h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
                          }}
                        />
                      </span>
                      <span className="w-10 shrink-0 text-right font-medium tabular-nums">{pct}%</span>
                    </li>
                  );
                })}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-primary" aria-hidden />
              Quick Actions
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3">
              <Link
                href="#module-reports"
                className="flex flex-col items-center gap-2 rounded-2xl bg-blue-50 p-4 text-center text-sm font-semibold text-blue-800 transition-colors hover:bg-blue-100 dark:bg-blue-500/10 dark:text-blue-300 dark:hover:bg-blue-500/20"
              >
                <BarChart3 className="h-7 w-7" aria-hidden />
                Generate Report
              </Link>
              {canExport ? (
                <Link
                  href={exportHref}
                  className="flex flex-col items-center gap-2 rounded-2xl bg-emerald-50 p-4 text-center text-sm font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
                >
                  <Download className="h-7 w-7" aria-hidden />
                  Export Data
                </Link>
              ) : (
                <span className="flex flex-col items-center gap-2 rounded-2xl bg-emerald-50 p-4 text-center text-sm font-semibold text-emerald-800 opacity-60 dark:bg-emerald-500/10 dark:text-emerald-300">
                  <Download className="h-7 w-7" aria-hidden />
                  Export Data
                </span>
              )}
              <PrintReportButton className="flex flex-col items-center gap-2 rounded-2xl bg-violet-50 p-4 text-center text-sm font-semibold text-violet-800 transition-colors hover:bg-violet-100 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20">
                <Printer className="h-7 w-7" aria-hidden />
                Print Report
              </PrintReportButton>
              <Link
                href="#system-overview"
                className="flex flex-col items-center gap-2 rounded-2xl bg-amber-50 p-4 text-center text-sm font-semibold text-amber-800 transition-colors hover:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
              >
                <CalendarDays className="h-7 w-7" aria-hidden />
                View Analytics
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Module reports (existing engine, preserved) */}
      <div id="module-reports" className="scroll-mt-24 space-y-5">
        <div className="flex flex-wrap gap-2" aria-label="Report modules">
          {REPORT_MODULES.map((value) => (
            <Link key={value} href={moduleHref(value)} className="focus-ring rounded">
              <Badge variant={value === module ? 'default' : 'outline'}>{moduleLabel(value)}</Badge>
            </Link>
          ))}
        </div>

        <Card>
          <CardContent className="pt-5">
            <form method="get" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="module" value={module} />
              <input type="hidden" name="period" value={period} />
              <Field id="from" label="From">
                <Input id="from" type="date" name="from" defaultValue={from ?? ''} />
              </Field>
              <Field id="to" label="To">
                <Input id="to" type="date" name="to" defaultValue={to ?? ''} />
              </Field>
              <Button type="submit" variant="outline" size="sm">
                Apply range
              </Button>
              {(from || to) && (
                <Link href={`/reports?module=${module}`}>
                  <Button variant="ghost" size="sm">
                    Clear
                  </Button>
                </Link>
              )}
            </form>
          </CardContent>
        </Card>

        {restricted ? (
          <EmptyState
            title="The activity report requires the audit.view permission"
            description="Ask an administrator if you need access to the audit trail."
          />
        ) : loadError ? (
          <ErrorState title="Could not build the report" description={loadError} />
        ) : report ? (
          <ReportBody report={report} module={module} from={from} to={to} />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
          <p className="max-w-2xl text-sm text-muted-foreground">
            {canExport
              ? 'CSV export uses the same module and date range shown above, and only contains records you are already allowed to see.'
              : 'CSV export (report.export) is available to authorised users — ask an administrator if you need it.'}
          </p>
          {canExport && (
            <ButtonLink href={exportHref} variant="outline" size="sm">
              <Download className="h-4 w-4" aria-hidden />
              Download CSV
            </ButtonLink>
          )}
        </div>
      </div>
    </div>
  );
}
