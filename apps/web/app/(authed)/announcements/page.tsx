import {
  ArrowRight,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  Eye,
  Megaphone,
  Plus,
  Search,
  Users,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { LinkPagination } from '@/components/shared/link-pagination';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  ANNOUNCEMENT_AUDIENCE_LABELS,
  formatDateTime,
  formatFullName,
  formatRelativeTime,
  truncate,
} from '@rca/shared';
import type { AnnouncementAudience } from '@rca/types';
import { AnnouncementForm, DeleteAnnouncementButton } from './announcement-form';

export const metadata = { title: 'Announcements' };

/**
 * Announcements — template layout, real audience model.
 *
 * Announcements publish immediately (the DB trigger fans them out), so there
 * are no drafts/archived states, categories or priorities in the data model.
 * The template's tabs/statistics therefore map to the real audience split —
 * Everyone (audience = all) vs each targeted Department — with counts,
 * percentages and the donut/bars all computed from the visible rows.
 * Statistics use a bounded latest-500 read (the repo's documented pattern
 * for cross-row aggregates, D12); the table itself is properly paginated.
 */
const PAGE_SIZE = 6;
const STATS_LIMIT = 500;

type AudienceFilter = 'all' | 'everyone' | 'department';

interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  department_id: string | null;
  published_by: string;
  published_at: string;
  department: { name: string; code: string } | null;
  publisher: { first_name: string; last_name: string } | null;
}

interface StatsRow {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  department_id: string | null;
  published_at: string;
  department: { name: string } | null;
  publisher: { first_name: string; last_name: string } | null;
}

const SEGMENT_COLORS = ['#2563eb', '#16a34a', '#9333ea', '#f59e0b', '#f43f5e', '#0891b2'] as const;

export default async function AnnouncementsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; new?: string; audience?: string; q?: string }>;
}) {
  const user = await requirePagePermission('event.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'event.view');
  const canCreate = hasPermission(user.profile, 'announcement.create');
  const canStaff = hasPermission(user.profile, 'staff.view');

  const audience: AudienceFilter =
    params.audience === 'everyone' || params.audience === 'department' ? params.audience : 'all';
  const query = (params.q ?? '').trim();
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const createRequested = canCreate && params.new === '1';

  const buildHref = (overrides: { audience?: AudienceFilter; q?: string; page?: number }) => {
    const sp = new URLSearchParams();
    const nextAudience = overrides.audience ?? audience;
    if (nextAudience !== 'all') sp.set('audience', nextAudience);
    const nextQ = overrides.q ?? query;
    if (nextQ) sp.set('q', nextQ);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    const qs = sp.toString();
    return qs ? `/announcements?${qs}` : '/announcements';
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <Megaphone className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Announcements</h1>
          <p className="text-sm text-muted-foreground">Manage and share important announcements with RCA community</p>
        </div>
      </div>
      {canCreate && !createRequested && (
        <ButtonLink href="/announcements?new=1">
          <Plus className="h-4 w-4" aria-hidden />
          New Announcement
        </ButtonLink>
      )}
    </div>
  );

  if (!canView) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          title="You do not have access to announcements"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const supabase = await createClient();

  // Department choices are only needed when the create form is on screen.
  let departments: { id: string; name: string }[] = [];
  if (canCreate) {
    const { data } = await supabase
      .from('departments')
      .select('id, name')
      .eq('is_active', true)
      .order('name');
    departments = (data ?? []) as { id: string; name: string }[];
  }

  // Bounded statistics read over the visible announcements (latest 500).
  const { data: statsData } = await supabase
    .from('announcements')
    .select(
      `id, title, body, audience, department_id, published_at,
       department:departments!announcements_department_id_fkey(name),
       publisher:profiles!announcements_published_by_fkey(first_name, last_name)`,
    )
    .order('published_at', { ascending: false })
    .limit(STATS_LIMIT);
  const statsRows = (statsData ?? []) as unknown as StatsRow[];

  const totalVisible = statsRows.length;
  const everyoneCount = statsRows.filter((r) => r.audience === 'all').length;
  const departmentCount = totalVisible - everyoneCount;
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const thisMonthCount = statsRows.filter((r) => r.published_at >= monthStart).length;
  const monthLabel = new Date().toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  const recent = statsRows[0] ?? null;

  const deptCounts = new Map<string, number>();
  for (const row of statsRows) {
    if (row.audience === 'department') {
      const label = row.department?.name ?? 'Department';
      deptCounts.set(label, (deptCounts.get(label) ?? 0) + 1);
    }
  }
  const breakdown = [
    { label: 'Everyone', count: everyoneCount },
    ...[...deptCounts.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count),
  ].filter((entry) => entry.count > 0);
  const maxSegment = Math.max(1, ...breakdown.map((b) => b.count));

  let activeStaffCount: number | null = null;
  if (canStaff) {
    const { count } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'active');
    activeStaffCount = count ?? 0;
  }

  // Filtered, paginated table read.
  let tableQuery = supabase
    .from('announcements')
    .select(
      `id, title, body, audience, department_id, published_by, published_at,
       department:departments!announcements_department_id_fkey(name, code),
       publisher:profiles!announcements_published_by_fkey(first_name, last_name)`,
      { count: 'exact' },
    )
    .order('published_at', { ascending: false });

  if (audience === 'everyone') tableQuery = tableQuery.eq('audience', 'all');
  if (audience === 'department') tableQuery = tableQuery.eq('audience', 'department');
  if (query) {
    const pattern = `%${query.replace(/[%_,().]/g, ' ')}%`;
    tableQuery = tableQuery.or(`title.ilike.${pattern},body.ilike.${pattern}`);
  }

  const { data, count, error } = await tableQuery.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  const loadError = error?.message ?? null;
  const announcements = (data ?? []) as unknown as AnnouncementRow[];
  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const pct = (value: number) => (totalVisible === 0 ? 0 : Math.round((value / totalVisible) * 100));

  const stats = [
    {
      label: 'Total Announcements',
      value: String(totalVisible),
      sub: `${departmentCount} department notice${departmentCount === 1 ? '' : 's'}`,
      icon: Megaphone,
      chip: null as string | null,
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      label: 'To Everyone',
      value: String(everyoneCount),
      sub: 'All-staff notices',
      icon: Eye,
      chip: totalVisible > 0 ? `${pct(everyoneCount)}%` : null,
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      label: 'This Month',
      value: String(thisMonthCount),
      sub: monthLabel,
      icon: CalendarDays,
      chip: null,
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
    {
      label: 'Active Staff',
      value: activeStaffCount === null ? '—' : String(activeStaffCount),
      sub: activeStaffCount === null ? 'Audience list restricted' : 'Reachable audience',
      icon: Users,
      chip: null,
      cardClass: 'bg-amber-50 dark:bg-amber-500/10',
      iconClass: 'bg-amber-600 text-white',
    },
  ];

  const tabs: { key: AudienceFilter; label: string; count: number }[] = [
    { key: 'all', label: 'All Announcements', count: totalVisible },
    { key: 'everyone', label: 'Everyone', count: everyoneCount },
    { key: 'department', label: 'Departments', count: departmentCount },
  ];

  // Donut geometry (SVG circles with dash segments).
  const RADIUS = 48;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  let consumed = 0;
  const segments = breakdown.map((entry, i) => {
    const length = totalVisible === 0 ? 0 : (entry.count / totalVisible) * CIRCUMFERENCE;
    const segment = {
      ...entry,
      color: SEGMENT_COLORS[i % SEGMENT_COLORS.length] ?? '#2563eb',
      dashArray: `${Math.max(0, length - 2)} ${Math.max(0, CIRCUMFERENCE - length + 2)}`,
      dashOffset: -consumed,
    };
    consumed += length;
    return segment;
  });

  const pagerParams: Record<string, string> = {};
  if (audience !== 'all') pagerParams.audience = audience;
  if (query) pagerParams.q = query;

  return (
    <div className="space-y-5">
      {header}

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-4 p-5">
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${stat.iconClass}`}>
                <stat.icon className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{stat.label}</p>
                <p className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-3xl font-bold leading-none">{stat.value}</span>
                  {stat.chip && (
                    <span className="rounded-full bg-emerald-600/15 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      {stat.chip}
                    </span>
                  )}
                </p>
                <p className="mt-1 truncate text-xs text-muted-foreground">{stat.sub}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {createRequested && (
        <Card>
          <CardContent>
            <AnnouncementForm departments={departments} />
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        {/* Table column */}
        <div className="min-w-0 space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label="Audience filter" className="flex flex-wrap gap-2">
              {tabs.map((t) => (
                <Link
                  key={t.key}
                  href={buildHref({ audience: t.key, page: 1 })}
                  aria-current={t.key === audience ? 'page' : undefined}
                  className={
                    t.key === audience
                      ? 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground'
                      : 'rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted'
                  }
                >
                  {t.label} ({t.count})
                </Link>
              ))}
            </nav>
            <form method="get" action="/announcements" className="ml-auto flex items-center gap-2">
              {audience !== 'all' && <input type="hidden" name="audience" value={audience} />}
              <label className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
                <input
                  type="search"
                  name="q"
                  defaultValue={query}
                  placeholder="Search announcements…"
                  aria-label="Search announcements"
                  className="w-48 bg-transparent outline-none placeholder:text-muted-foreground"
                />
              </label>
              <button
                type="submit"
                className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700"
              >
                Search
              </button>
            </form>
          </div>

          <Card>
            <CardContent className="p-0">
              {loadError ? (
                <div className="p-6">
                  <EmptyState icon={<Megaphone className="h-8 w-8" />} title="Could not load announcements" description={loadError} />
                </div>
              ) : announcements.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    icon={<Megaphone className="h-8 w-8" />}
                    title={query || audience !== 'all' ? 'No announcements match' : 'No announcements yet'}
                    description={
                      query || audience !== 'all'
                        ? 'Try a different search or audience filter.'
                        : 'Publish the first message to keep everyone informed.'
                    }
                    action={
                      canCreate && !query && audience === 'all' ? (
                        <ButtonLink href="/announcements?new=1">
                          <Plus className="h-4 w-4" aria-hidden /> New announcement
                        </ButtonLink>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">#</TableHead>
                          <TableHead>Title</TableHead>
                          <TableHead>Audience</TableHead>
                          <TableHead>Published By</TableHead>
                          <TableHead>Published On</TableHead>
                          <TableHead>Status</TableHead>
                          {canCreate && <TableHead className="text-right">Actions</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {announcements.map((row, idx) => (
                          <TableRow key={row.id}>
                            <TableCell className="text-muted-foreground">{(page - 1) * PAGE_SIZE + idx + 1}</TableCell>
                            <TableCell>
                              <span className="flex items-center gap-3">
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                                  {row.audience === 'all' ? (
                                    <Megaphone className="h-4 w-4" aria-hidden />
                                  ) : (
                                    <Building2 className="h-4 w-4" aria-hidden />
                                  )}
                                </span>
                                <span className="min-w-0">
                                  <span className="block truncate font-medium">{row.title}</span>
                                  <span className="block max-w-md truncate text-xs text-muted-foreground">{truncate(row.body, 110)}</span>
                                </span>
                              </span>
                            </TableCell>
                            <TableCell>
                              <Badge variant={row.audience === 'all' ? 'info' : 'secondary'}>
                                {row.audience === 'all'
                                  ? ANNOUNCEMENT_AUDIENCE_LABELS[row.audience]
                                  : (row.department?.name ?? ANNOUNCEMENT_AUDIENCE_LABELS[row.audience])}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              {row.publisher ? formatFullName(row.publisher.first_name, row.publisher.last_name) : '—'}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(row.published_at)}</TableCell>
                            <TableCell>
                              <Badge variant="success">Published</Badge>
                            </TableCell>
                            {canCreate && (
                              <TableCell className="text-right">
                                {row.published_by === user.id && <DeleteAnnouncementButton id={row.id} />}
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <LinkPagination
                    page={page}
                    totalPages={totalPages}
                    total={total}
                    pageSize={PAGE_SIZE}
                    basePath="/announcements"
                    params={pagerParams}
                    label="announcements"
                  />
                </>
              )}
            </CardContent>
          </Card>

          {/* Recent + by-audience bars */}
          <div className="grid gap-5 md:grid-cols-2">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <CardTitle className="flex items-center gap-2">
                  <Megaphone className="h-4 w-4 text-primary" aria-hidden />
                  Recent Announcements
                </CardTitle>
                <Link href="/announcements" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                  View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </CardHeader>
              <CardContent>
                {recent ? (
                  <div className="flex items-start gap-3 rounded-xl bg-muted/60 p-4">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                      <Megaphone className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{recent.title}</p>
                      <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{truncate(recent.body, 160)}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{formatRelativeTime(recent.published_at)}</p>
                    </div>
                    <Badge variant={recent.audience === 'all' ? 'info' : 'secondary'} className="shrink-0">
                      {recent.audience === 'all'
                        ? ANNOUNCEMENT_AUDIENCE_LABELS[recent.audience]
                        : (recent.department?.name ?? ANNOUNCEMENT_AUDIENCE_LABELS[recent.audience])}
                    </Badge>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">No announcements yet.</p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <CardTitle className="flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-primary" aria-hidden />
                  By Audience
                </CardTitle>
                <Link href="/reports" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                  View Report <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </CardHeader>
              <CardContent>
                {breakdown.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No announcements to break down yet.</p>
                ) : (
                  <ul className="space-y-2.5">
                    {breakdown.slice(0, 5).map((entry, i) => (
                      <li key={entry.label} className="flex items-center gap-3 text-sm">
                        <span className="w-36 shrink-0 truncate font-medium">{entry.label}</span>
                        <span className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${Math.round((entry.count / maxSegment) * 100)}%`,
                              backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
                            }}
                          />
                        </span>
                        <span className="w-6 shrink-0 text-right font-medium">{entry.count}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </div>

        {/* Right rail */}
        <aside className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
                Announcement Statistics
              </CardTitle>
            </CardHeader>
            <CardContent>
              {totalVisible === 0 ? (
                <p className="text-sm text-muted-foreground">No announcements to chart yet.</p>
              ) : (
                <div className="flex items-center gap-4">
                  <div className="relative h-[118px] w-[118px] shrink-0">
                    <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" role="img" aria-label={`Announcement audience breakdown, ${totalVisible} total`}>
                      <circle cx="60" cy="60" r={RADIUS} fill="none" strokeWidth="16" className="stroke-secondary" />
                      {segments.map((seg) => (
                        <circle
                          key={seg.label}
                          cx="60"
                          cy="60"
                          r={RADIUS}
                          fill="none"
                          strokeWidth="16"
                          stroke={seg.color}
                          strokeDasharray={seg.dashArray}
                          strokeDashoffset={seg.dashOffset}
                        />
                      ))}
                    </svg>
                    <span className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-2xl font-bold leading-none">{totalVisible}</span>
                      <span className="text-xs text-muted-foreground">Total</span>
                    </span>
                  </div>
                  <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
                    {segments.map((seg) => (
                      <li key={seg.label} className="flex items-center gap-2">
                        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: seg.color }} />
                        <span className="min-w-0 flex-1 truncate">{seg.label}</span>
                        <span className="shrink-0 font-medium">
                          {seg.count} ({pct(seg.count)}%)
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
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
            <CardContent className="space-y-2">
              {canCreate && (
                <ButtonLink href="/announcements?new=1" className="w-full justify-start">
                  <Plus className="h-4 w-4" aria-hidden />
                  Create New Announcement
                </ButtonLink>
              )}
              <ButtonLink href="/announcements" variant="outline" className="w-full justify-start">
                <Megaphone className="h-4 w-4" aria-hidden />
                View All Announcements
              </ButtonLink>
              <ButtonLink href="/reports" variant="outline" className="w-full justify-start">
                <BarChart3 className="h-4 w-4" aria-hidden />
                Reports &amp; Analytics
              </ButtonLink>
              <ButtonLink href="/notifications" variant="outline" className="w-full justify-start">
                <Bell className="h-4 w-4" aria-hidden />
                Notifications
              </ButtonLink>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
