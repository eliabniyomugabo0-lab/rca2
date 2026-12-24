import {
  ArrowRight,
  BarChart3,
  Briefcase,
  Check,
  CheckCircle2,
  Clock3,
  Megaphone,
  Plus,
  Search,
  UserCheck,
  Users,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { formatDate } from '@rca/shared';
import { uuidSchema } from '@rca/validation';
import { VacanciesDirectory, type VacancyRow } from './vacancies-directory';

export const metadata = { title: 'Vacancies' };

/**
 * Vacancies & Recruitment — template layout over the vacancy register.
 *
 * The system tracks vacancies only (there is no applications table), so
 * tiles, the workflow stepper and the statistics donut are computed from
 * vacancy statuses (open/filled/on_hold/closed) and dates — application
 * pipelines in the template (applied/shortlisted/hired counts) have no
 * data source here and are not fabricated. The register below keeps its
 * status pills, create dialog, status changer and delete confirmation.
 */
const TODAY = new Date().toISOString().slice(0, 10);

export default async function VacanciesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; departmentId?: string; new?: string }>;
}) {
  const user = await requirePagePermission('department.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'department.view');
  const canManage = hasPermission(user.profile, 'department.manage');

  const search = (params.q ?? '').trim();
  const departmentId =
    params.departmentId && uuidSchema.safeParse(params.departmentId).success
      ? params.departmentId
      : undefined;
  const statusParam = params.status ?? '';
  const activeTab = statusParam === 'open' ? 'active' : statusParam === 'closed' ? 'closed' : statusParam === '' ? 'all' : 'none';

  const buildHref = (overrides: { status?: string | null; newEvent?: boolean }) => {
    const sp = new URLSearchParams();
    const nextStatus = overrides.status !== undefined ? overrides.status : statusParam || null;
    if (nextStatus) sp.set('status', nextStatus);
    if (search) sp.set('q', search);
    if (departmentId) sp.set('departmentId', departmentId);
    if (overrides.newEvent) sp.set('new', '1');
    const qs = sp.toString();
    return qs ? `/vacancies?${qs}` : '/vacancies';
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <Users className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Vacancies &amp; Recruitment</h1>
          <p className="text-sm text-muted-foreground">Manage job vacancies, applications and recruitment process</p>
        </div>
      </div>
      {canManage && (
        <ButtonLink href={buildHref({ newEvent: true })}>
          <Plus className="h-4 w-4" aria-hidden />
          Post New Vacancy
        </ButtonLink>
      )}
    </div>
  );

  if (!canView) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          title="You do not have access to vacancies"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const head = { count: 'exact' as const, head: true };
  const monthStart = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
  const closingSoonBefore = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  const [totalCount, openCount, filledCount, onHoldCount, closedCount, closingSoonCount, postedThisMonthCount] =
    await Promise.all([
      supabase.from('vacancies').select('id', { ...head, count: 'exact' }),
      supabase.from('vacancies').select('id', { ...head, count: 'exact' }).eq('status', 'open'),
      supabase.from('vacancies').select('id', { ...head, count: 'exact' }).eq('status', 'filled'),
      supabase.from('vacancies').select('id', { ...head, count: 'exact' }).eq('status', 'on_hold'),
      supabase.from('vacancies').select('id', { ...head, count: 'exact' }).eq('status', 'closed'),
      supabase
        .from('vacancies')
        .select('id', { ...head, count: 'exact' })
        .eq('status', 'open')
        .gte('closing_date', TODAY)
        .lt('closing_date', closingSoonBefore),
      supabase.from('vacancies').select('id', { ...head, count: 'exact' }).gte('posted_date', monthStart),
    ]);

  const totalVacancies = totalCount.count ?? 0;
  const openVacancies = openCount.count ?? 0;
  const filledVacancies = filledCount.count ?? 0;
  const onHoldVacancies = onHoldCount.count ?? 0;
  const closedVacancies = closedCount.count ?? 0;
  const pct = (value: number) => (totalVacancies === 0 ? 0 : Math.round((value / totalVacancies) * 100));

  let query = supabase
    .from('vacancies')
    .select('*, department:departments(name)')
    .order('posted_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (params.status) query = query.eq('status', params.status);
  if (departmentId) query = query.eq('department_id', departmentId);
  if (search) {
    const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
    query = query.or(
      `title.ilike.${pattern},description.ilike.${pattern},qualifications.ilike.${pattern}`,
    );
  }

  const [{ data, error }, { data: departments }, { data: recentData }] = await Promise.all([
    query,
    supabase
      .from('departments')
      .select('id, name')
      .eq('is_active', true)
      .order('name', { ascending: true })
      .limit(500),
    supabase
      .from('vacancies')
      .select('*, department:departments(name)')
      .order('posted_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(3),
  ]);

  const vacancies = (data ?? []) as unknown as VacancyRow[];
  const recentVacancies = (recentData ?? []) as unknown as VacancyRow[];
  const latestPosted = recentVacancies[0]?.posted_date ?? null;

  const stats = [
    {
      label: 'Active Vacancies',
      value: openVacancies,
      sub: `${closingSoonCount.count ?? 0} closing within 14 days`,
      icon: Briefcase,
      chip: null as string | null,
      chipClass: '',
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      label: 'Total Vacancies',
      value: totalVacancies,
      sub: `${postedThisMonthCount.count ?? 0} posted this month`,
      icon: Users,
      chip: null,
      chipClass: '',
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      label: 'On Hold',
      value: onHoldVacancies,
      sub: 'Paused openings',
      icon: Clock3,
      chip: `${pct(onHoldVacancies)}%`,
      chipClass: 'text-amber-600 dark:text-amber-400',
      cardClass: 'bg-amber-50 dark:bg-amber-500/10',
      iconClass: 'bg-amber-500 text-white',
    },
    {
      label: 'Filled Vacancies',
      value: filledVacancies,
      sub: 'Positions filled',
      icon: UserCheck,
      chip: `${pct(filledVacancies)}%`,
      chipClass: 'text-emerald-600 dark:text-emerald-400',
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
  ];

  const tabs = [
    { key: 'active', label: 'Active Vacancies', count: openVacancies, href: buildHref({ status: 'open' }) },
    { key: 'closed', label: 'Closed Vacancies', count: closedVacancies, href: buildHref({ status: 'closed' }) },
    { key: 'all', label: 'All Vacancies', count: totalVacancies, href: buildHref({ status: null }) },
  ];

  const workflowSteps = [
    {
      label: 'Vacancy Posted',
      sub: latestPosted ? formatDate(latestPosted) : 'No vacancies yet',
      state: totalVacancies > 0 ? ('done' as const) : ('todo' as const),
    },
    {
      label: 'Open for Applications',
      sub: `${openVacancies} active`,
      state: openVacancies > 0 ? ('current' as const) : ('todo' as const),
    },
    {
      label: 'On Hold',
      sub: `${onHoldVacancies} paused`,
      state: onHoldVacancies > 0 ? ('done' as const) : ('todo' as const),
    },
    {
      label: 'Filled',
      sub: `${filledVacancies} filled`,
      state: filledVacancies > 0 ? ('done' as const) : ('todo' as const),
    },
    {
      label: 'Closed',
      sub: `${closedVacancies} closed`,
      state: closedVacancies > 0 ? ('done' as const) : ('todo' as const),
    },
  ];

  const RADIUS = 44;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  const donutSegments = [
    { label: 'Open', count: openVacancies, color: '#2563eb' },
    { label: 'Filled', count: filledVacancies, color: '#16a34a' },
    { label: 'On hold', count: onHoldVacancies, color: '#f59e0b' },
    { label: 'Closed', count: closedVacancies, color: '#dc2626' },
  ].filter((s) => s.count > 0);
  let consumed = 0;
  const donutWithOffsets = donutSegments.map((seg) => {
    const length = totalVacancies === 0 ? 0 : (seg.count / totalVacancies) * CIRCUMFERENCE;
    const out = {
      ...seg,
      dashArray: `${Math.max(0, length - 2)} ${Math.max(0, CIRCUMFERENCE - length + 2)}`,
      dashOffset: -consumed,
      pct: pct(seg.count),
    };
    consumed += length;
    return out;
  });

  const statusBadge = (status: VacancyRow['status']) =>
    status === 'open' ? (
      <Badge variant="success">Open</Badge>
    ) : status === 'filled' ? (
      <Badge variant="secondary">Filled</Badge>
    ) : status === 'on_hold' ? (
      <Badge variant="danger">On hold</Badge>
    ) : (
      <Badge variant="outline">Closed</Badge>
    );

  return (
    <div className="space-y-5">
      {header}

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-4 p-5">
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${stat.iconClass}`}>
                <stat.icon className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{stat.label}</p>
                <p className="text-3xl font-bold leading-tight tabular-nums">{stat.value}</p>
                <p className="truncate text-xs text-muted-foreground">{stat.sub}</p>
              </div>
              {stat.chip && <span className={`shrink-0 text-lg font-bold tabular-nums ${stat.chipClass}`}>{stat.chip}</span>}
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        {/* Register column */}
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label="Vacancy status" className="flex flex-wrap gap-2">
              {tabs.map((t) => (
                <Link
                  key={t.key}
                  href={t.href}
                  aria-current={activeTab === t.key ? 'page' : undefined}
                  className={
                    activeTab === t.key
                      ? 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground'
                      : 'rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted'
                  }
                >
                  {t.label} ({t.count})
                </Link>
              ))}
              <Link
                href="/reports"
                className="rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted"
              >
                Recruitment Reports
              </Link>
            </nav>
          </div>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <Megaphone className="h-4 w-4 text-primary" aria-hidden />
                Current Vacancies
              </h2>
              <form method="get" action="/vacancies" className="flex flex-wrap items-center gap-2">
                {statusParam ? <input type="hidden" name="status" value={statusParam} /> : null}
                <span className="text-xs font-medium text-muted-foreground">Filter by:</span>
                <select name="departmentId" defaultValue={departmentId ?? ''} aria-label="Filter by department" className="rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus-ring">
                  <option value="">All Departments</option>
                  {(departments ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                  <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <input
                    type="search"
                    name="q"
                    defaultValue={search}
                    placeholder="Search vacancies…"
                    aria-label="Search vacancies"
                    className="w-44 bg-transparent outline-none placeholder:text-muted-foreground"
                  />
                </label>
                <button type="submit" className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700">
                  Apply
                </button>
              </form>
            </div>
            <CardContent className="p-0">
              {error ? (
                <div className="p-6">
                  <EmptyState icon={<Briefcase className="h-8 w-8" />} title="Could not load vacancies" description={error.message} />
                </div>
              ) : (
                <VacanciesDirectory
                  vacancies={vacancies}
                  departments={departments ?? []}
                  status={params.status}
                  canManage={canManage}
                />
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right rail */}
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
                Recruitment Workflow
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="relative space-y-5">
                {workflowSteps.map((step, idx) => (
                  <li key={step.label} className="relative flex gap-3">
                    {idx < workflowSteps.length - 1 && (
                      <span aria-hidden className="absolute left-[15px] top-9 h-[calc(100%-24px)] w-px bg-border" />
                    )}
                    <span
                      className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        step.state === 'done'
                          ? 'bg-emerald-600 text-white'
                          : step.state === 'current'
                            ? 'bg-primary text-primary-foreground'
                            : 'border border-border bg-background text-muted-foreground'
                      }`}
                    >
                      {step.state === 'done' ? <Check className="h-4 w-4" aria-hidden /> : idx + 1}
                    </span>
                    <span className="min-w-0 pt-1">
                      <span className="block text-sm font-semibold">{step.label}</span>
                      <span className="block text-xs text-muted-foreground">{step.sub}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>

        </div>
      </div>

      {/* Recent vacancies + statistics */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_320px]">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-primary" aria-hidden />
              Recent Vacancies
            </CardTitle>
            <Link href={buildHref({ status: null })} className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {recentVacancies.length === 0 ? (
              <p className="text-sm text-muted-foreground">No vacancies yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {recentVacancies.map((vacancy) => (
                  <li key={vacancy.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                      <Briefcase className="h-5 w-5" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{vacancy.title}</span>
                      <span className="block text-xs text-muted-foreground">
                        {vacancy.department?.name ?? 'General'} • Posted {formatDate(vacancy.posted_date)}
                      </span>
                    </span>
                    {statusBadge(vacancy.status)}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              Recruitment Statistics
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <div className="relative h-[118px] w-[118px] shrink-0">
              <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label="Vacancies by status">
                <circle cx="55" cy="55" r={RADIUS} fill="none" strokeWidth="15" className="stroke-secondary" />
                {donutWithOffsets.map((seg) => (
                  <circle
                    key={seg.label}
                    cx="55"
                    cy="55"
                    r={RADIUS}
                    fill="none"
                    strokeWidth="15"
                    stroke={seg.color}
                    strokeDasharray={seg.dashArray}
                    strokeDashoffset={seg.dashOffset}
                  />
                ))}
              </svg>
              <span className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-2xl font-bold leading-none tabular-nums">{totalVacancies}</span>
                <span className="text-xs text-muted-foreground">Total</span>
              </span>
            </div>
            <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
              {donutWithOffsets.length === 0 ? (
                <li className="text-muted-foreground">No vacancies yet.</li>
              ) : (
                donutWithOffsets.map((seg) => (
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
              Quick Actions
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {canManage && (
              <ButtonLink href={buildHref({ newEvent: true })} className="w-full justify-start">
                <Plus className="h-4 w-4" aria-hidden />
                Post New Vacancy
              </ButtonLink>
            )}
            <ButtonLink href={buildHref({ status: null })} variant="outline" className="w-full justify-start">
              <Briefcase className="h-4 w-4 text-primary" aria-hidden />
              View All Vacancies
            </ButtonLink>
            <ButtonLink href="/reports" variant="outline" className="w-full justify-start">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              View Reports
            </ButtonLink>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
