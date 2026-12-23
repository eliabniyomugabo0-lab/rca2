import {
  BarChart3,
  Briefcase,
  Building2,
  CalendarDays,
  Eye,
  Pencil,
  Plus,
  User,
  Users,
  XCircle,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { formatDate, formatFullName, getInitials } from '@rca/shared';
import Image from 'next/image';
import { DepartmentDirectory, type DepartmentListRow } from './department-directory';
import type { ProfileOption } from './department-form';

export const metadata = { title: 'Departments' };

const PAGE_SIZE = 20;
const SCAN_LIMIT = 500;

/**
 * Departments — template layout, real register data.
 *
 * Tiles and the statistics donut are exact counts; the by-staff bars and
 * department details panel read the same department_members aggregates the
 * register uses. Tabs filter by active/inactive, the sort selector can
 * order by name, member count or manager (member/manager sorts run over a
 * bounded read in JS, since PostgREST cannot order by a child count).
 * The register below keeps its existing search, paging and create dialog;
 * row clicks select a department for the details panel instead of leaving
 * the page, while View/Edit go to the department detail page.
 */
type TabKey = 'all' | 'active' | 'inactive';
type SortKey = 'name' | 'members' | 'manager';

const SELECT_FIELDS =
  '*, head:profiles!departments_head_id_fkey(id, first_name, last_name, avatar_url), department_members(count)';

const CODE_TONES = [
  'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300',
  'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
  'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300',
  'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
  'bg-cyan-100 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-300',
] as const;

function codeToneClass(code: string): string {
  let sum = 0;
  for (const ch of code) sum += ch.charCodeAt(0);
  return CODE_TONES[sum % CODE_TONES.length] ?? CODE_TONES[0];
}

function shortDeptLabel(name: string): string {
  return name.replace(/\s+Department$/, '');
}

export default async function DepartmentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    page?: string;
    tab?: string;
    sort?: string;
    selected?: string;
    new?: string;
  }>;
}) {
  const user = await requirePagePermission('department.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'department.view');
  const canManage = hasPermission(user.profile, 'department.manage');

  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const search = (params.q ?? '').trim();
  const tab: TabKey = params.tab === 'active' || params.tab === 'inactive' ? params.tab : 'all';
  const sort: SortKey = params.sort === 'members' || params.sort === 'manager' ? params.sort : 'name';
  const dialogRequested = params.new === '1';

  const buildHref = (overrides: { tab?: TabKey; sort?: SortKey; page?: number; selected?: string; newEvent?: boolean }) => {
    const sp = new URLSearchParams();
    const nextTab = overrides.tab ?? tab;
    if (nextTab !== 'all') sp.set('tab', nextTab);
    const nextSort = overrides.sort ?? sort;
    if (nextSort !== 'name') sp.set('sort', nextSort);
    if (search) sp.set('q', search);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    if (overrides.selected) sp.set('selected', overrides.selected);
    if (overrides.newEvent) sp.set('new', '1');
    const qs = sp.toString();
    return qs ? `/departments?${qs}` : '/departments';
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <Users className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Departments</h1>
          <p className="text-sm text-muted-foreground">Manage RCA departments and their information</p>
        </div>
      </div>
      {canManage && (
        <ButtonLink href={buildHref({ newEvent: true })}>
          <Plus className="h-4 w-4" aria-hidden />
          Add Department
        </ButtonLink>
      )}
    </div>
  );

  if (!canView) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          title="You do not have access to departments"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const supabase = await createClient();

  const head = { count: 'exact' as const, head: true };
  const [totalDeptCount, activeDeptCount, inactiveDeptCount, activeStaffCount, assignedStaffCount] =
    await Promise.all([
      supabase.from('departments').select('id', { ...head, count: 'exact' }),
      supabase.from('departments').select('id', { ...head, count: 'exact' }).eq('is_active', true),
      supabase.from('departments').select('id', { ...head, count: 'exact' }).eq('is_active', false),
      supabase.from('profiles').select('id', { ...head, count: 'exact' }).eq('status', 'active'),
      supabase
        .from('profiles')
        .select('id', { ...head, count: 'exact' })
        .eq('status', 'active')
        .not('department_id', 'is', null),
    ]);

  // Bounded read for the by-staff bars (all departments, member counts).
  const { data: allDeptRows } = await supabase
    .from('departments')
    .select(SELECT_FIELDS)
    .order('name', { ascending: true })
    .limit(SCAN_LIMIT);
  const allDepartments = (allDeptRows ?? []) as unknown as DepartmentListRow[];
  const memberCountOf = (d: DepartmentListRow) => d.department_members?.[0]?.count ?? 0;
  const barDepartments = [...allDepartments].sort((a, b) => memberCountOf(b) - memberCountOf(a)).slice(0, 8);
  const barMax = Math.max(1, ...barDepartments.map(memberCountOf));
  const niceMax = barMax <= 5 ? 5 : Math.ceil(barMax / 5) * 5;
  const BAR_COLORS = ['#2563eb', '#16a34a', '#9333ea', '#f59e0b', '#22c55e', '#3b82f6', '#14b8a6', '#facc15'];

  // Register read (existing behaviour, plus tab/sort).
  let loadError: string | null = null;
  let departments: DepartmentListRow[] = [];
  let total = 0;

  let query = supabase.from('departments').select(SELECT_FIELDS, { count: 'exact' });
  if (tab === 'active') query = query.eq('is_active', true);
  if (tab === 'inactive') query = query.eq('is_active', false);
  if (search) {
    const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
    query = query.or(
      `name.ilike.${pattern},code.ilike.${pattern},description.ilike.${pattern}`,
    );
  }

  if (sort === 'name') {
    const { data, count, error } = await query
      .order('name', { ascending: true })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
    if (error) loadError = error.message;
    total = count ?? 0;
    departments = (data ?? []) as unknown as DepartmentListRow[];
  } else {
    const { data, error } = await query.limit(SCAN_LIMIT);
    if (error) loadError = error.message;
    const sorted = ((data ?? []) as unknown as DepartmentListRow[]).sort((a, b) => {
      if (sort === 'members') return memberCountOf(b) - memberCountOf(a);
      const ha = a.head ? formatFullName(a.head.first_name, a.head.last_name) : '';
      const hb = b.head ? formatFullName(b.head.first_name, b.head.last_name) : '';
      return ha.localeCompare(hb);
    });
    total = sorted.length;
    departments = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  }

  // Head/member pickers are only needed by managers, and every role that
  // holds department.manage also holds staff.view (RLS on profiles).
  let profileOptions: ProfileOption[] = [];
  if (canManage) {
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, first_name, last_name, position')
      .eq('status', 'active')
      .order('last_name', { ascending: true })
      .limit(500);
    profileOptions = (profiles ?? []) as ProfileOption[];
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Selected department for the details panel (row click, else first row;
  // direct links to a department outside the current page still resolve).
  let selectedDept = departments.find((d) => d.id === params.selected) ?? departments[0] ?? null;
  if (!selectedDept && params.selected) {
    const { data } = await supabase
      .from('departments')
      .select(SELECT_FIELDS)
      .eq('id', params.selected)
      .maybeSingle();
    selectedDept = (data ?? null) as unknown as DepartmentListRow | null;
  }

  const { data: memberRows } = selectedDept
    ? await supabase
        .from('department_members')
        .select(
          `profile:profiles!department_members_profile_id_fkey(id, first_name, last_name, avatar_url)`,
        )
        .eq('department_id', selectedDept.id)
        .is('left_at', null)
        .order('is_primary', { ascending: false })
        .order('joined_at', { ascending: true })
        .limit(8)
    : { data: [] as unknown[] };
  const teamMembers = (
    (memberRows ?? []) as unknown as {
      profile: { id: string; first_name: string; last_name: string; avatar_url: string | null } | null;
    }[]
  ).flatMap((row) => (row.profile ? [row.profile] : []));

  const totalDepts = totalDeptCount.count ?? 0;
  const activeDepts = activeDeptCount.count ?? 0;
  const inactiveDepts = inactiveDeptCount.count ?? 0;
  const pct = (value: number) => (totalDepts === 0 ? 0 : Math.round((value / totalDepts) * 100));

  const stats = [
    { label: 'Total Departments', value: totalDepts, sub: `${inactiveDepts} inactive`, icon: Building2, chip: null as string | null, chipClass: '', cardClass: 'bg-blue-50 dark:bg-blue-500/10', iconClass: 'bg-blue-600 text-white' },
    { label: 'Total Staff', value: activeStaffCount.count ?? 0, sub: `${assignedStaffCount.count ?? 0} in departments`, icon: Users, chip: null, chipClass: '', cardClass: 'bg-emerald-50 dark:bg-emerald-500/10', iconClass: 'bg-emerald-600 text-white' },
    { label: 'Active Departments', value: activeDepts, sub: 'Currently operating', icon: Briefcase, chip: `${pct(activeDepts)}%`, chipClass: 'text-emerald-600 dark:text-emerald-400', cardClass: 'bg-violet-50 dark:bg-violet-500/10', iconClass: 'bg-violet-600 text-white' },
    { label: 'Inactive Departments', value: inactiveDepts, sub: 'Not currently operating', icon: XCircle, chip: `${pct(inactiveDepts)}%`, chipClass: 'text-amber-600 dark:text-amber-400', cardClass: 'bg-amber-50 dark:bg-amber-500/10', iconClass: 'bg-amber-500 text-white' },
  ];

  const tabs: { key: TabKey; label: string; count: number }[] = [
    { key: 'all', label: 'All Departments', count: totalDepts },
    { key: 'active', label: 'Active', count: activeDepts },
    { key: 'inactive', label: 'Inactive', count: inactiveDepts },
  ];

  const RADIUS = 44;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  const donutSegments = [
    { label: 'Active', count: activeDepts, color: '#2563eb' },
    { label: 'Inactive', count: inactiveDepts, color: '#dc2626' },
  ].filter((s) => s.count > 0);
  let consumed = 0;
  const donutWithOffsets = donutSegments.map((seg) => {
    const length = totalDepts === 0 ? 0 : (seg.count / totalDepts) * CIRCUMFERENCE;
    const out = {
      ...seg,
      dashArray: `${Math.max(0, length - 2)} ${Math.max(0, CIRCUMFERENCE - length + 2)}`,
      dashOffset: -consumed,
      pct: pct(seg.count),
    };
    consumed += length;
    return out;
  });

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
                <p className="truncate text-sm font-medium text-emerald-700 dark:text-emerald-400">{stat.label}</p>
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
            <nav aria-label="Department status filter" className="flex flex-wrap gap-2">
              {tabs.map((t) => (
                <Link
                  key={t.key}
                  href={buildHref({ tab: t.key, page: 1 })}
                  aria-current={tab === t.key ? 'page' : undefined}
                  className={
                    tab === t.key
                      ? 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground'
                      : 'rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted'
                  }
                >
                  {t.label} ({t.count})
                </Link>
              ))}
            </nav>
            <form method="get" action="/departments" className="ml-auto flex items-center gap-2">
              {tab !== 'all' ? <input type="hidden" name="tab" value={tab} /> : null}
              {search ? <input type="hidden" name="q" value={search} /> : null}
              <select name="sort" defaultValue={sort} aria-label="Sort departments" className="rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus-ring">
                <option value="name">By Name</option>
                <option value="manager">By Manager</option>
                <option value="members">By Staff Count</option>
              </select>
              <button type="submit" className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700">
                Apply
              </button>
            </form>
          </div>

          <Card>
            <CardContent className="p-0">
              {loadError ? (
                <div className="p-6">
                  <EmptyState icon={<Building2 className="h-8 w-8" />} title="Could not load departments" description={loadError} />
                </div>
              ) : departments.length === 0 && !dialogRequested ? (
                <div className="p-6">
                  <EmptyState
                    icon={<Building2 className="h-8 w-8" />}
                    title={search || tab !== 'all' ? 'No departments match' : 'No departments yet'}
                    description={
                      search || tab !== 'all'
                        ? 'Try a different search or filter.'
                        : 'Create the first department to start organising the association.'
                    }
                    action={
                      canManage ? (
                        <ButtonLink href="/departments?new=1">
                          <Plus className="h-4 w-4" aria-hidden /> New department
                        </ButtonLink>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <DepartmentDirectory
                  departments={departments}
                  page={page}
                  totalPages={totalPages}
                  total={total}
                  pageSize={PAGE_SIZE}
                  search={search}
                  canManage={canManage}
                  profileOptions={profileOptions}
                  selectedId={selectedDept?.id}
                />
              )}
            </CardContent>
          </Card>
        </div>

        {/* Details rail */}
        <div className="space-y-5">
          <Card className="overflow-hidden">
            <CardHeader className="bg-primary-950">
              <CardTitle className="text-white">Department Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
              {selectedDept ? (
                <>
                  <div className="flex items-start gap-3">
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                      <Users className="h-6 w-6" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold leading-snug">{selectedDept.name}</p>
                      <p className="mt-1.5 flex flex-wrap gap-1.5">
                        <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${codeToneClass(selectedDept.code)}`}>
                          {selectedDept.code}
                        </span>
                        <Badge variant={selectedDept.is_active ? 'success' : 'danger'}>
                          {selectedDept.is_active ? 'Active' : 'Inactive'}
                        </Badge>
                      </p>
                    </div>
                  </div>
                  {selectedDept.description && (
                    <p className="text-sm text-muted-foreground">{selectedDept.description}</p>
                  )}
                  <dl className="space-y-2.5 text-sm">
                    <div className="flex gap-3">
                      <dt className="flex w-32 shrink-0 items-center gap-1.5 text-muted-foreground">
                        <User className="h-4 w-4" aria-hidden /> Manager:
                      </dt>
                      <dd className="font-medium">
                        {selectedDept.head
                          ? formatFullName(selectedDept.head.first_name, selectedDept.head.last_name)
                          : '—'}
                      </dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="flex w-32 shrink-0 items-center gap-1.5 text-muted-foreground">
                        <Users className="h-4 w-4" aria-hidden /> Staff Count:
                      </dt>
                      <dd className="font-medium tabular-nums">{memberCountOf(selectedDept)}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="flex w-32 shrink-0 items-center gap-1.5 text-muted-foreground">
                        <CalendarDays className="h-4 w-4" aria-hidden /> Established:
                      </dt>
                      <dd className="font-medium">{formatDate(selectedDept.created_at)}</dd>
                    </div>
                  </dl>
                  {teamMembers.length > 0 && (
                    <div>
                      <p className="flex items-center gap-1.5 text-sm font-semibold">
                        <Users className="h-4 w-4 text-primary" aria-hidden />
                        Team Members
                      </p>
                      <div className="mt-2 flex items-center">
                        <span className="flex -space-x-2">
                          {teamMembers.slice(0, 5).map((member) =>
                            member.avatar_url?.includes('supabase.co') ? (
                              <span key={member.id} className="relative h-9 w-9 overflow-hidden rounded-full ring-2 ring-surface">
                                <Image src={member.avatar_url} alt="" fill sizes="36px" className="object-cover" />
                              </span>
                            ) : (
                              <span
                                key={member.id}
                                aria-hidden="true"
                                className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary ring-2 ring-surface"
                              >
                                {getInitials(member.first_name, member.last_name)}
                              </span>
                            ),
                          )}
                        </span>
                        <span className="ml-3 text-xs text-muted-foreground">
                          {memberCountOf(selectedDept)} member{memberCountOf(selectedDept) === 1 ? '' : 's'}
                        </span>
                      </div>
                      <p className="mt-1.5 truncate text-xs text-muted-foreground">
                        {teamMembers.map((m) => formatFullName(m.first_name, m.last_name)).join(', ')}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Select a department to see its details.</p>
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
              {selectedDept ? (
                <>
                  <ButtonLink href={`/departments/${selectedDept.id}`} variant="outline" className="w-full justify-start">
                    <Eye className="h-4 w-4 text-primary" aria-hidden />
                    View Department
                  </ButtonLink>
                  {canManage && (
                    <ButtonLink href={`/departments/${selectedDept.id}`} variant="outline" className="w-full justify-start">
                      <Pencil className="h-4 w-4 text-primary" aria-hidden />
                      Edit Department
                    </ButtonLink>
                  )}
                </>
              ) : null}
              <ButtonLink href="/staff" variant="outline" className="w-full justify-start">
                <Users className="h-4 w-4 text-primary" aria-hidden />
                Manage Staff
              </ButtonLink>
              <ButtonLink href="/reports?module=departments" variant="outline" className="w-full justify-start">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
                Generate Report
              </ButtonLink>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* By-staff bars + statistics donut */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              Departments by Staff
            </CardTitle>
          </CardHeader>
          <CardContent>
            {barDepartments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No departments yet.</p>
            ) : (
              <div className="flex gap-2">
                <div className="flex h-44 w-7 shrink-0 flex-col justify-between py-0.5 text-right text-[10px] tabular-nums text-muted-foreground">
                  {[1, 0.75, 0.5, 0.25, 0].map((f) => (
                    <span key={f}>{Math.round(niceMax * f)}</span>
                  ))}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="relative h-44 border-b border-border">
                    {[0, 0.25, 0.5, 0.75, 1].map((f) => (
                      <div
                        key={f}
                        aria-hidden="true"
                        className="absolute inset-x-0 border-t border-border/70"
                        style={{ bottom: `${f * 100}%` }}
                      />
                    ))}
                    <div className="absolute inset-0 flex items-end gap-4 px-2">
                      {barDepartments.map((dept, i) => {
                        const count = memberCountOf(dept);
                        return (
                          <div key={dept.id} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
                            <span className="text-sm font-bold tabular-nums">{count}</span>
                            <div
                              className="w-full max-w-16 rounded-t-lg"
                              style={{
                                height: `${Math.max(2, Math.round((count / niceMax) * 100))}%`,
                                backgroundColor: BAR_COLORS[i % BAR_COLORS.length],
                              }}
                              title={`${dept.name}: ${count} staff`}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex gap-4 px-2 pt-1.5">
                    {barDepartments.map((dept) => (
                      <span key={dept.id} className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground" title={dept.name}>
                        {shortDeptLabel(dept.name)}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
              Department Statistics
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <div className="relative h-[118px] w-[118px] shrink-0">
              <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label="Departments by status">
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
                <span className="text-2xl font-bold leading-none tabular-nums">{totalDepts}</span>
                <span className="text-xs text-muted-foreground">Departments</span>
              </span>
            </div>
            <ul className="min-w-0 flex-1 space-y-2 text-sm">
              {[
                { label: 'Active', count: activeDepts, color: '#2563eb' },
                { label: 'Inactive', count: inactiveDepts, color: '#dc2626' },
              ].map((row) => (
                <li key={row.label} className="flex items-center gap-2">
                  <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                  <span className="flex-1 truncate">
                    {row.label} {row.count} ({pct(row.count)}%)
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
