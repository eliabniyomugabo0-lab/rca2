import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Download,
  ListChecks,
  Plus,
  ShieldCheck,
  UserPlus,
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
import { formatDate, formatRelativeTime, OPEN_TASK_STATUSES } from '@rca/shared';
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskPriority,
  type TaskStatus,
} from '@rca/types';
import { uuidSchema } from '@rca/validation';
import { TaskDirectory, type TaskListRow } from './task-directory';

export const metadata = { title: 'Tasks' };

const PAGE_SIZE = 8;
const TODAY = new Date().toISOString().slice(0, 10);

/**
 * Tasks & Activities — template layout, existing engine unchanged.
 *
 * Tiles and tabs are exact counts over the caller's visible tasks (task
 * visibility itself is RLS-enforced). Tabs map onto the existing filters:
 * Mine = created_by me, Assigned to Me = the assignee filter scoped to the
 * caller, Overdue = past-due-and-open, Completed = status completed.
 * My Activity merges the caller's latest created/assigned/completed tasks;
 * the mini calendar plots open tasks by due date in the current week.
 */
type TabKey = 'all' | 'mine' | 'assigned' | 'overdue' | 'completed';

function validDateParam(value: string | undefined): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    ? value
    : undefined;
}

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    page?: string;
    status?: string;
    priority?: string;
    departmentId?: string;
    assignee?: string;
    overdue?: string;
    tab?: string;
    from?: string;
    to?: string;
    new?: string;
  }>;
}) {
  const user = await requirePagePermission('task.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'task.view');
  const canCreate = hasPermission(user.profile, 'task.create');

  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const search = (params.q ?? '').trim();
  const tab: TabKey =
    params.tab === 'mine' || params.tab === 'assigned' || params.tab === 'overdue' || params.tab === 'completed'
      ? params.tab
      : 'all';

  const statuses = (params.status ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value): value is TaskStatus =>
      (TASK_STATUSES as readonly string[]).includes(value),
    );
  const priority =
    params.priority && (TASK_PRIORITIES as readonly string[]).includes(params.priority)
      ? (params.priority as TaskPriority)
      : undefined;
  const departmentId =
    params.departmentId && uuidSchema.safeParse(params.departmentId).success
      ? params.departmentId
      : undefined;
  const assigneeId =
    params.assignee && uuidSchema.safeParse(params.assignee).success
      ? params.assignee
      : tab === 'assigned'
        ? user.id
        : undefined;
  const overdueOnly = params.overdue === 'true' || tab === 'overdue';
  const createdByMe = tab === 'mine';
  const completedTab = tab === 'completed' && statuses.length === 0;
  const effectiveStatuses: TaskStatus[] = completedTab ? ['completed'] : statuses;
  const from = validDateParam(params.from);
  const to = validDateParam(params.to);
  const dialogRequested = params.new === '1';

  const buildHref = (overrides: { tab?: TabKey; page?: number; newEvent?: boolean }) => {
    const sp = new URLSearchParams();
    const nextTab = overrides.tab ?? tab;
    if (nextTab !== 'all') sp.set('tab', nextTab);
    if (search) sp.set('q', search);
    if (params.status) sp.set('status', params.status);
    if (priority) sp.set('priority', priority);
    if (departmentId) sp.set('departmentId', departmentId);
    if (params.assignee) sp.set('assignee', params.assignee);
    if (params.overdue) sp.set('overdue', params.overdue);
    if (from) sp.set('from', from);
    if (to) sp.set('to', to);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    if (overrides.newEvent) sp.set('new', '1');
    const qs = sp.toString();
    return qs ? `/tasks?${qs}` : '/tasks';
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <ListChecks className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Tasks &amp; Activities</h1>
          <p className="text-sm text-muted-foreground">Manage tasks, activities and track progress</p>
        </div>
      </div>
      {canCreate && (
        <ButtonLink href={buildHref({ newEvent: true })}>
          <Plus className="h-4 w-4" aria-hidden />
          Create New Task
        </ButtonLink>
      )}
    </div>
  );

  if (!canView) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          title="You do not have access to tasks"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const head = { count: 'exact' as const, head: true };
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();

  const [totalCount, completedCount, overdueCount, mineCount, assignedCount, tasksNewCount] =
    await Promise.all([
      supabase.from('tasks').select('id', { ...head, count: 'exact' }),
      supabase.from('tasks').select('id', { ...head, count: 'exact' }).eq('status', 'completed'),
      supabase
        .from('tasks')
        .select('id', { ...head, count: 'exact' })
        .lt('due_date', TODAY)
        .not('status', 'in', '(completed,cancelled)'),
      supabase.from('tasks').select('id', { ...head, count: 'exact' }).eq('created_by', user.id),
      supabase.from('task_assignments').select('task_id', { ...head, count: 'exact' }).eq('profile_id', user.id),
      supabase.from('tasks').select('id', { ...head, count: 'exact' }).gte('created_at', sevenDaysAgo),
    ]);
  const totalTasks = totalCount.count ?? 0;
  const completedTasksTotal = completedCount.count ?? 0;
  const overdueTotal = overdueCount.count ?? 0;
  const pendingOpenCount = totalTasks - completedTasksTotal;
  const pendingNotOverdue = Math.max(0, pendingOpenCount - overdueTotal);

  // Main list (existing filters + tab scope + created-date range).
  let tasks: TaskListRow[] = [];
  let total = 0;
  let loadError: string | null = null;
  let departments: { id: string; name: string }[] = [];
  let assignees: { id: string; first_name: string; last_name: string; position: string | null }[] = [];
  let assigneeName: string | null = null;

  const tabCounts: Record<TabKey, number> = {
    all: totalTasks,
    mine: mineCount.count ?? 0,
    assigned: assignedCount.count ?? 0,
    overdue: overdueTotal,
    completed: completedTasksTotal,
  };

  let assigneeTaskIds: string[] | null = null;
  if (assigneeId) {
    const [{ data: assignmentRows }, { data: assigneeProfile }] = await Promise.all([
      supabase.from('task_assignments').select('task_id').eq('profile_id', assigneeId),
      supabase
        .from('profiles')
        .select('first_name, last_name')
        .eq('id', assigneeId)
        .maybeSingle(),
    ]);
    assigneeTaskIds = (assignmentRows ?? []).map((row) => row.task_id);
    assigneeName = assigneeProfile
      ? `${assigneeProfile.first_name} ${assigneeProfile.last_name}`
      : null;
  }

  if (assigneeTaskIds === null || assigneeTaskIds.length > 0) {
    let query = supabase.from('tasks').select(
      `id, reference, title, status, priority, due_date, created_at,
       department:departments(id, name),
       assignees:task_assignments(profile_id, profile:profiles!task_assignments_profile_id_fkey(id, first_name, last_name))`,
      { count: 'exact' },
    );

    if (search) {
      const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
      query = query.or(`title.ilike.${pattern},reference.ilike.${pattern}`);
    }
    if (effectiveStatuses.length > 0) query = query.in('status', effectiveStatuses);
    if (priority) query = query.eq('priority', priority);
    if (departmentId) query = query.eq('department_id', departmentId);
    if (createdByMe) query = query.eq('created_by', user.id);
    if (assigneeTaskIds) query = query.in('id', assigneeTaskIds);
    if (overdueOnly) {
      query = query
        .lt('due_date', TODAY)
        .not('status', 'in', '(completed,cancelled)');
    }
    if (from) query = query.gte('created_at', `${from}T00:00:00.000Z`);
    if (to) query = query.lte('created_at', `${to}T23:59:59.999Z`);

    const { data, count, error } = await query
      .order('created_at', { ascending: false })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

    if (error) loadError = error.message;
    tasks = (data ?? []) as unknown as TaskListRow[];
    total = count ?? 0;
  }

  // Department options for the filter (all viewers) + create dialog pickers.
  const { data: deptOptionRows } = await supabase
    .from('departments')
    .select('id, name')
    .eq('is_active', true)
    .order('name', { ascending: true })
    .limit(500);
  departments = (deptOptionRows ?? []) as { id: string; name: string }[];
  const deptNameById = new Map(departments.map((d) => [d.id, d.name]));

  if (canCreate) {
    const { data: profileRows } = await supabase
      .from('profiles')
      .select('id, first_name, last_name, position')
      .eq('status', 'active')
      .order('last_name', { ascending: true })
      .limit(500);
    assignees = (profileRows ?? []) as typeof assignees;
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(
    search || statuses.length > 0 || priority || departmentId || assigneeId || overdueOnly || tab !== 'all' || from || to,
  );

  // --- Hub widgets data ---
  const [{ data: upcomingRows }, { data: deptTaskRows }, { data: myCreatedRows }, { data: myAssignedRows }, { data: myCompletedRows }, { data: weekTaskRows }] =
    await Promise.all([
      supabase
        .from('tasks')
        .select('id, title, due_date, status')
        .in('status', [...OPEN_TASK_STATUSES])
        .gte('due_date', TODAY)
        .order('due_date', { ascending: true, nullsFirst: false })
        .limit(3),
      supabase.from('tasks').select('department_id').limit(500),
      supabase
        .from('tasks')
        .select('id, title, created_at')
        .eq('created_by', user.id)
        .order('created_at', { ascending: false })
        .limit(3),
      supabase
        .from('task_assignments')
        .select('assigned_at, task:tasks!inner(id, title)')
        .eq('profile_id', user.id)
        .order('assigned_at', { ascending: false })
        .limit(3),
      supabase
        .from('tasks')
        .select('id, title, completed_at, updated_at')
        .eq('created_by', user.id)
        .eq('status', 'completed')
        .order('completed_at', { ascending: false, nullsFirst: false })
        .limit(3),
      supabase
        .from('tasks')
        .select('id, title, due_date, priority')
        .in('status', [...OPEN_TASK_STATUSES])
        .limit(200),
    ]);

  const upcomingDeadlines = (upcomingRows ?? []) as { id: string; title: string; due_date: string | null }[];

  const deptTaskCounts = new Map<string, number>();
  for (const row of (deptTaskRows ?? []) as { department_id: string | null }[]) {
    const label = row.department_id ? (deptNameById.get(row.department_id) ?? 'Unknown') : 'No department';
    deptTaskCounts.set(label, (deptTaskCounts.get(label) ?? 0) + 1);
  }
  const deptTaskEntries = [...deptTaskCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
  const deptTaskTotal = deptTaskEntries.reduce((sum, e) => sum + e.count, 0);

  interface ActivityItem { text: string; time: string; href: string; icon: typeof CheckCircle2; iconClass: string }
  const activityItems: ActivityItem[] = [
    ...((myCompletedRows ?? []) as { id: string; title: string; completed_at: string | null; updated_at: string }[]).map(
      (t) => ({
        text: `Completed: ${t.title}`,
        time: t.completed_at ?? t.updated_at,
        href: `/tasks/${t.id}`,
        icon: CheckCircle2,
        iconClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
      }),
    ),
    ...(((myAssignedRows ?? []) as unknown as { assigned_at: string; task: { id: string; title: string } | null }[]).flatMap(
      (row) =>
        row.task
          ? [
              {
                text: `Assigned: ${row.task.title}`,
                time: row.assigned_at,
                href: `/tasks/${row.task.id}`,
                icon: ClipboardCheck,
                iconClass: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
              },
            ]
          : [],
    )),
    ...((myCreatedRows ?? []) as { id: string; title: string; created_at: string }[]).map((t) => ({
      text: `Created: ${t.title}`,
      time: t.created_at,
      href: `/tasks/${t.id}`,
      icon: Clock3,
      iconClass: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
    })),
  ]
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, 3);

  const now = new Date();
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
  const weekKeys = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    return {
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      weekday: d.toLocaleDateString('en-GB', { weekday: 'short' }),
      dayNum: d.getDate(),
      date: d,
    };
  });
  const weekTasks = (weekTaskRows ?? []) as { id: string; title: string; due_date: string | null; priority: TaskPriority }[];
  const tasksDueOn = (key: string) => weekTasks.filter((t) => t.due_date === key);
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const stats = [
    {
      label: 'Total Tasks',
      value: totalTasks,
      sub: `${tasksNewCount.count ?? 0} this week`,
      icon: ListChecks,
      chip: null as string | null,
      chipClass: '',
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      label: 'Completed',
      value: completedTasksTotal,
      sub: 'Finished work',
      icon: CheckCircle2,
      chip: totalTasks === 0 ? null : `${Math.round((completedTasksTotal / totalTasks) * 100)}%`,
      chipClass: 'text-emerald-600 dark:text-emerald-400',
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      label: 'Pending',
      value: pendingNotOverdue + overdueTotal,
      sub: 'Open tasks',
      icon: Clock3,
      chip: null,
      chipClass: '',
      cardClass: 'bg-amber-50 dark:bg-amber-500/10',
      iconClass: 'bg-amber-500 text-white',
    },
    {
      label: 'Overdue',
      value: overdueTotal,
      sub: 'Past due date',
      icon: AlertCircle,
      chip: totalTasks === 0 ? null : `${Math.round((overdueTotal / totalTasks) * 100)}%`,
      chipClass: 'text-rose-600 dark:text-rose-400',
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
  ];

  const tabs: { key: TabKey; label: string; count: number }[] = [
    { key: 'all', label: 'All Tasks', count: tabCounts.all },
    { key: 'mine', label: 'My Tasks', count: tabCounts.mine },
    { key: 'assigned', label: 'Assigned to Me', count: tabCounts.assigned },
    { key: 'overdue', label: 'Overdue', count: tabCounts.overdue },
    { key: 'completed', label: 'Completed', count: tabCounts.completed },
  ];

  const RADIUS = 44;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  const statSegments = [
    { label: 'Completed', count: completedTasksTotal, color: '#2563eb' },
    { label: 'Pending', count: pendingNotOverdue, color: '#f59e0b' },
    { label: 'Overdue', count: overdueTotal, color: '#dc2626' },
  ].filter((s) => s.count > 0);
  let statConsumed = 0;
  const statDonut = statSegments.map((seg) => {
    const length = totalTasks === 0 ? 0 : (seg.count / totalTasks) * CIRCUMFERENCE;
    const out = {
      ...seg,
      dashArray: `${Math.max(0, length - 2)} ${Math.max(0, CIRCUMFERENCE - length + 2)}`,
      dashOffset: -statConsumed,
      pct: totalTasks === 0 ? 0 : Math.round((seg.count / totalTasks) * 100),
    };
    statConsumed += length;
    return out;
  });

  const deptDonut = (() => {
    const top = deptTaskEntries.slice(0, 3);
    const rest = deptTaskEntries.slice(3).reduce((sum, e) => sum + e.count, 0);
    const entries = rest > 0 ? [...top, { label: 'Others', count: rest }] : top;
    const colors = ['#2563eb', '#16a34a', '#f59e0b', '#9333ea'];
    let consumed = 0;
    return entries.map((entry, i) => {
      const length = deptTaskTotal === 0 ? 0 : (entry.count / deptTaskTotal) * CIRCUMFERENCE;
      const out = {
        ...entry,
        color: colors[i % colors.length] ?? '#2563eb',
        dashArray: `${Math.max(0, length - 2)} ${Math.max(0, CIRCUMFERENCE - length + 2)}`,
        dashOffset: -consumed,
        pct: deptTaskTotal === 0 ? 0 : Math.round((entry.count / deptTaskTotal) * 100),
      };
      consumed += length;
      return out;
    });
  })();

  const priorityChip = (priority: TaskPriority) => {
    const map: Record<TaskPriority, string> = {
      urgent: 'bg-red-600 text-white',
      high: 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
      medium: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
      low: 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300',
    };
    return map[priority];
  };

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

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        {/* Register column */}
        <div className="min-w-0 space-y-4">
          <nav aria-label="Task views" className="flex flex-wrap gap-2">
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

          <Card>
            <CardContent className="p-0">
              {loadError ? (
                <div className="p-6">
                  <EmptyState icon={<ListChecks className="h-8 w-8" />} title="Could not load tasks" description={loadError} />
                </div>
              ) : tasks.length === 0 && !dialogRequested ? (
                <div className="p-6">
                  <EmptyState
                    icon={<ListChecks className="h-8 w-8" />}
                    title={hasFilters ? 'No tasks match your filters' : 'No tasks yet'}
                    description={
                      hasFilters
                        ? 'Try clearing a filter or searching for something else.'
                        : 'Create the first task to start tracking work.'
                    }
                    action={
                      hasFilters ? (
                        <Link href="/tasks" className="rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted">
                          Clear filters
                        </Link>
                      ) : canCreate ? (
                        <ButtonLink href="/tasks?new=1">
                          <Plus className="h-4 w-4" aria-hidden /> New task
                        </ButtonLink>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <TaskDirectory
                  tasks={tasks}
                  page={page}
                  totalPages={totalPages}
                  total={total}
                  pageSize={PAGE_SIZE}
                  search={search}
                  status={params.status}
                  priority={priority}
                  overdue={overdueOnly}
                  departmentId={departmentId}
                  from={from}
                  to={to}
                  canCreate={canCreate}
                  departments={departments}
                  assignees={assignees}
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
                <Zap className="h-4 w-4 text-primary" aria-hidden />
                Quick Actions
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {canCreate && (
                <ButtonLink href={buildHref({ newEvent: true })} variant="outline" className="w-full justify-start">
                  <Plus className="h-4 w-4 text-primary" aria-hidden />
                  Create Task
                </ButtonLink>
              )}
              {canCreate && (
                <ButtonLink href={buildHref({ newEvent: true })} variant="outline" className="w-full justify-start">
                  <Users className="h-4 w-4 text-primary" aria-hidden />
                  Assign Task
                </ButtonLink>
              )}
              <ButtonLink href="/events" variant="outline" className="w-full justify-start">
                <CalendarDays className="h-4 w-4 text-primary" aria-hidden />
                View Calendar
              </ButtonLink>
              <ButtonLink href="/reports?module=tasks" variant="outline" className="w-full justify-start">
                <Download className="h-4 w-4 text-primary" aria-hidden />
                Export Tasks
              </ButtonLink>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
                Task Statistics
              </CardTitle>
            </CardHeader>
            <CardContent className="flex items-center gap-4">
              <div className="relative h-[104px] w-[104px] shrink-0">
                <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label="Tasks by outcome">
                  <circle cx="55" cy="55" r={RADIUS} fill="none" strokeWidth="15" className="stroke-secondary" />
                  {statDonut.map((seg) => (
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
                  <span className="text-xl font-bold leading-none tabular-nums">{totalTasks}</span>
                  <span className="text-[11px] text-muted-foreground">Total</span>
                </span>
              </div>
              <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
                {statDonut.length === 0 ? (
                  <li className="text-muted-foreground">No tasks yet.</li>
                ) : (
                  statDonut.map((seg) => (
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
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle>Upcoming Deadlines</CardTitle>
              <Link href={buildHref({ tab: 'all', page: 1 })} className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </CardHeader>
            <CardContent>
              {upcomingDeadlines.length === 0 ? (
                <p className="text-sm text-muted-foreground">No upcoming deadlines.</p>
              ) : (
                <ul className="space-y-3">
                  {upcomingDeadlines.map((task, idx) => {
                    const dueToday = task.due_date === TODAY;
                    const Icon = idx === 0 ? AlertCircle : Clock3;
                    return (
                      <li key={task.id} className="flex items-start gap-2.5">
                        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${dueToday ? 'text-destructive' : 'text-amber-500'}`} aria-hidden />
                        <span className="min-w-0">
                          <Link href={`/tasks/${task.id}`} className="block truncate text-sm font-medium hover:text-primary">
                            {task.title}
                          </Link>
                          <span className="block text-xs text-muted-foreground">
                            {task.due_date ? formatDate(task.due_date) : 'No due date'}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Bottom row */}
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-primary" aria-hidden />
              My Activity
            </CardTitle>
            <Link href={buildHref({ tab: 'mine', page: 1 })} className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {activityItems.length === 0 ? (
              <p className="text-sm text-muted-foreground">No recent activity of your own yet.</p>
            ) : (
              <ul className="space-y-3.5">
                {activityItems.map((item, idx) => (
                  <li key={idx} className="flex items-center gap-2.5">
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${item.iconClass}`}>
                      <item.icon className="h-4 w-4" aria-hidden />
                    </span>
                    <Link href={item.href} className="min-w-0 flex-1 truncate text-sm font-medium hover:text-primary">
                      {item.text}
                    </Link>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(item.time)}</span>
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
              Task by Department
            </CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <div className="relative h-[104px] w-[104px] shrink-0">
              <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label="Tasks by department">
                <circle cx="55" cy="55" r={RADIUS} fill="none" strokeWidth="15" className="stroke-secondary" />
                {deptDonut.map((seg) => (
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
                <span className="text-xl font-bold leading-none tabular-nums">{deptTaskTotal}</span>
                <span className="text-[11px] text-muted-foreground">Tasks</span>
              </span>
            </div>
            <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
              {deptDonut.length === 0 ? (
                <li className="text-muted-foreground">No tasks yet.</li>
              ) : (
                deptDonut.map((seg) => (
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
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-primary" aria-hidden />
              Task Calendar
            </CardTitle>
            <Link href="/events" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View Full Calendar <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-7 gap-1.5">
              {weekKeys.map((day) => {
                const due = tasksDueOn(day.key);
                return (
                  <div key={day.key} className={`min-h-20 rounded-lg border border-border p-1.5 ${day.key === todayKey ? 'ring-1 ring-primary' : ''}`}>
                    <p className="text-center text-[10px] font-semibold text-muted-foreground">
                      {day.weekday}
                      <span className="block text-xs text-foreground">{day.dayNum}</span>
                    </p>
                    <div className="mt-1 space-y-1">
                      {due.slice(0, 2).map((task) => (
                        <Link
                          key={task.id}
                          href={`/tasks/${task.id}`}
                          title={task.title}
                          className={`block truncate rounded px-1 py-0.5 text-[10px] font-medium ${priorityChip(task.priority)}`}
                        >
                          {task.title}
                        </Link>
                      ))}
                      {due.length > 2 && <p className="px-1 text-[10px] text-muted-foreground">+{due.length - 2} more</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
