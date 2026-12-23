import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bell,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileText,
  Landmark,
  ListChecks,
  MapPin,
  MessagesSquare,
  Package,
  Send,
  ShieldCheck,
  UserPlus,
  Users,
  Wrench,
  Zap,
} from 'lucide-react';
import { TaskPriorityBadge } from '@/components/shared/status-badge';
import { RcaLogo } from '@/components/shared/rca-logo';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { getSessionUser, hasPermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  formatDate,
  formatRelativeTime,
  getInitials,
  isOverdue,
  OPEN_TASK_STATUSES,
  ORGANISATION_LOCATION,
  ORGANISATION_NAME,
  ORGANISATION_TAGLINE,
  toNotificationDTO,
} from '@rca/shared';
import type { Notification, NotificationDTO, NotificationType, Profile, Task } from '@rca/types';
import { humanize, STATUS_VARIANT } from '../documents/types';

export const metadata = { title: 'Dashboard' };

/**
 * Dashboard — template layout (hero, gradient tiles, daily System Overview,
 * mixed bottom row) over the existing live aggregates. Sections the
 * template does not show (upcoming events, department distribution, top
 * tasks, latest news, quick actions, status strip) are preserved below.
 * The chat panel mirrors the RCA Connect placeholder: channels preview the
 * real departments, messaging itself is Phase C6 (see /connect).
 */

const TODAY = new Date().toISOString().slice(0, 10);
const THIRTY_DAYS_AGO = new Date(Date.now() - 30 * 86400000).toISOString();
const SEVEN_DAYS_AGO = new Date(Date.now() - 7 * 86400000).toISOString();

const DONUT_COLORS = ['#2563EB', '#16A34A', '#F59E0B', '#9333EA', '#0D9488', '#64748B'];

const ACTIVITY_STYLE: Record<string, { icon: typeof ListChecks; tile: string }> = {
  completed: { icon: CheckCircle2, tile: 'bg-cricket-600' },
  submitted: { icon: ClipboardCheck, tile: 'bg-amber-500' },
  in_progress: { icon: Wrench, tile: 'bg-blue-600' },
  assigned: { icon: UserPlus, tile: 'bg-purple-600' },
};

function visualFor(type: NotificationType) {
  if (type.startsWith('task_')) return { icon: ClipboardCheck, color: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' };
  if (type.startsWith('inventory_')) return { icon: Package, color: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' };
  if (type === 'announcement') return { icon: MessagesSquare, color: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300' };
  if (type === 'maintenance_update') return { icon: Wrench, color: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300' };
  return { icon: Bell, color: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' };
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>;
}) {
  const params = await searchParams;
  const chartDays = params.days === '14' || params.days === '30' ? Number(params.days) : 8;
  const supabase = await createClient();

  const sessionUser = await getSessionUser();
  if (!sessionUser) redirect('/login');
  const user = { id: sessionUser.id };
  const profile = sessionUser.profile;

  const head = { count: 'exact' as const, head: true };

  const [
    staffCount,
    departmentCount,
    openTaskCount,
    inventoryTotalResult,
    overdueTaskCount,
    openMaintenanceCount,
    upcomingEventCount,
    completedTasksResult,
    recentTasksResult,
    myTasksResult,
    documentsTotalResult,
    unreadNotificationsResult,
  ] = await Promise.all([
    supabase.from('profiles').select('id', { ...head, count: 'exact' }).eq('status', 'active'),
    supabase.from('departments').select('id', { ...head, count: 'exact' }).eq('is_active', true),
    supabase
      .from('tasks')
      .select('id', { ...head, count: 'exact' })
      .in('status', [...OPEN_TASK_STATUSES]),
    supabase.from('inventory_items').select('id', { ...head, count: 'exact' }).eq('is_active', true),
    supabase
      .from('tasks')
      .select('id', { ...head, count: 'exact' })
      .lt('due_date', TODAY)
      .not('status', 'in', '(completed,cancelled)'),
    supabase
      .from('maintenance_requests')
      .select('id', { ...head, count: 'exact' })
      .in('status', ['reported', 'assigned', 'in_progress', 'on_hold']),
    supabase
      .from('events')
      .select('id', { ...head, count: 'exact' })
      .in('status', ['published', 'ongoing'])
      .gte('start_date', new Date().toISOString()),
    supabase.from('tasks').select('id', { ...head, count: 'exact' }).eq('status', 'completed'),
    supabase
      .from('tasks')
      .select(
        `id, reference, title, status, priority, due_date, created_at,
         creator:profiles!tasks_created_by_fkey(first_name, last_name, avatar_url)`,
      )
      .order('created_at', { ascending: false })
      .limit(6),
    supabase
      .from('task_assignments')
      .select(
        `task:tasks!inner(id, reference, title, status, priority, due_date, created_at)`,
      )
      .eq('profile_id', user.id)
      .order('assigned_at', { ascending: false })
      .limit(5),
    supabase.from('documents').select('id', { ...head, count: 'exact' }),
    supabase
      .from('notifications')
      .select('id', { ...head, count: 'exact' })
      .eq('user_id', user.id)
      .is('read_at', null),
  ]);

  // This-month additions for the gradient tile subtexts.
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const [staffThisMonth, documentsThisMonth] = await Promise.all([
    supabase
      .from('profiles')
      .select('id', { ...head, count: 'exact' })
      .eq('status', 'active')
      .gte('created_at', monthStart),
    supabase
      .from('documents')
      .select('id', { ...head, count: 'exact' })
      .gte('created_at', monthStart),
  ]);
  const lowStockResult = await supabase
    .from('inventory_items')
    .select('id, quantity, minimum_stock')
    .eq('is_active', true)
    .gt('minimum_stock', 0)
    .limit(500);
  const lowStockCount = lowStockResult.data
    ? lowStockResult.data.filter((item) => item.quantity <= item.minimum_stock).length
    : 0;

  const [facilitiesResult, upcomingEventsResult, departmentsResult, deptMembersResult, newsResult] =
    await Promise.all([
      supabase.from('facilities').select('status'),
      supabase
        .from('events')
        .select('id, title, start_date, end_date, location, status')
        .in('status', ['published', 'ongoing'])
        .gte('start_date', TODAY)
        .order('start_date', { ascending: true })
        .limit(3),
      supabase.from('departments').select('id, name').eq('is_active', true).order('name', { ascending: true }),
      supabase.from('profiles').select('department_id').eq('status', 'active').not('department_id', 'is', null),
      supabase
        .from('announcements')
        .select('id, title, body, published_at, created_at')
        .order('published_at', { ascending: false })
        .limit(1),
    ]);

  // --- Daily System Overview series (documents / tasks / notifications) ---
  const chartStart = new Date();
  chartStart.setDate(chartStart.getDate() - (chartDays - 1));
  chartStart.setHours(0, 0, 0, 0);
  const chartStartIso = chartStart.toISOString();
  const [dailyDocs, dailyTasks, dailyNotifs] = await Promise.all([
    supabase.from('documents').select('created_at').gte('created_at', chartStartIso).limit(500),
    supabase.from('tasks').select('created_at').gte('created_at', chartStartIso).limit(500),
    supabase
      .from('notifications')
      .select('created_at')
      .eq('user_id', user.id)
      .gte('created_at', chartStartIso)
      .limit(500),
  ]);
  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayBuckets = Array.from({ length: chartDays }, (_, i) => {
    const d = new Date(chartStart.getFullYear(), chartStart.getMonth(), chartStart.getDate() + i);
    return { key: dayKey(d), date: d };
  });
  const countByDay = (rows: { created_at: string }[] | null | undefined) =>
    dayBuckets.map((bucket) => (rows ?? []).filter((r) => dayKey(new Date(r.created_at)) === bucket.key).length);
  const docsByDay = countByDay(dailyDocs.data);
  const tasksByDay = countByDay(dailyTasks.data);
  const notifsByDay = countByDay(dailyNotifs.data);
  const dailyMax = Math.max(1, ...docsByDay, ...tasksByDay, ...notifsByDay);
  const dailyLabelStep = Math.max(1, Math.ceil(chartDays / 8));
  const DW = 640;
  const DH = 210;
  const xForDay = (i: number) => 36 + (chartDays <= 1 ? (DW - 46) / 2 : (i * (DW - 46)) / (chartDays - 1));
  const yForDay = (v: number) => 150 - (v / dailyMax) * 128;
  const pointsForDay = (values: number[]) => values.map((v, i) => `${xForDay(i).toFixed(1)},${yForDay(v).toFixed(1)}`).join(' ');

  // --- Pending approvals assigned to me (document steps) ---
  const [{ data: stepRows }, { data: headedDeptRows }] = await Promise.all([
    supabase.from('document_steps').select('assignee_kind, assignee_ref').eq('status', 'pending').limit(300),
    supabase.from('departments').select('id').eq('head_id', user.id),
  ]);
  const headedDeptIds = new Set(((headedDeptRows ?? []) as { id: string }[]).map((d) => d.id));
  const pendingApprovalsCount = ((stepRows ?? []) as { assignee_kind: string; assignee_ref: string }[]).filter(
    (step) =>
      step.assignee_kind === 'user'
        ? step.assignee_ref === user.id
        : step.assignee_kind === 'role'
          ? step.assignee_ref === profile.role
          : step.assignee_ref === profile.department_id || headedDeptIds.has(step.assignee_ref),
  ).length;

  // --- Recent documents + notifications for the bottom row ---
  const { data: recentDocRows } = await supabase
    .from('documents')
    .select('id, title, reference_number, status, current_version_id, updated_at, created_at, category:document_categories(display_name)')
    .order('updated_at', { ascending: false })
    .limit(3);
  const recentDocs = (recentDocRows ?? []) as unknown as {
    id: string;
    title: string;
    reference_number: string | null;
    status: keyof typeof STATUS_VARIANT;
    current_version_id: string | null;
    updated_at: string;
    created_at: string;
    category: { display_name: string } | null;
  }[];
  const versionIds = recentDocs.map((d) => d.current_version_id).filter(Boolean) as string[];
  const { data: versionRows } = versionIds.length
    ? await supabase.from('document_versions').select('id, file_name, mime_type').in('id', versionIds)
    : { data: [] as { id: string; file_name: string; mime_type: string }[] };
  const versionMap = new Map(((versionRows ?? []) as { id: string; file_name: string; mime_type: string }[]).map((v) => [v.id, v]));

  const { data: recentNotifRows } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(4);
  const recentNotifs: NotificationDTO[] = ((recentNotifRows ?? []) as unknown as Notification[]).map(toNotificationDTO);
  const unreadNotifications = unreadNotificationsResult.count ?? 0;

  const facilityRows = facilitiesResult.data ?? [];
  const operationalFacilities = facilityRows.filter((f) => f.status === 'operational').length;
  const facilitiesPct =
    facilityRows.length > 0 ? Math.round((operationalFacilities / facilityRows.length) * 100) : null;

  const deptNameById = new Map((departmentsResult.data ?? []).map((d) => [d.id, d.name] as const));
  const deptCounts = new Map<string, number>();
  for (const row of deptMembersResult.data ?? []) {
    if (row.department_id) deptCounts.set(row.department_id, (deptCounts.get(row.department_id) ?? 0) + 1);
  }
  const deptShares = [...deptCounts.entries()]
    .map(([id, count]) => ({ name: deptNameById.get(id) ?? 'Unknown', count }))
    .sort((a, b) => b.count - a.count);
  const deptTotal = deptShares.reduce((sum, d) => sum + d.count, 0);
  const donutSlices = deptShares.slice(0, 5);
  if (deptShares.length > 5) {
    donutSlices.push({
      name: 'Others',
      count: deptShares.slice(5).reduce((sum, d) => sum + d.count, 0),
    });
  }
  const CIRCUMFERENCE = 2 * Math.PI * 62;

  const counts = {
    staff: staffCount.count ?? 0,
    departments: departmentCount.count ?? 0,
    openTasks: openTaskCount.count ?? 0,
    inventoryTotal: inventoryTotalResult.count ?? 0,
    overdueTasks: overdueTaskCount.count ?? 0,
    lowStock: lowStockCount,
    openMaintenance: openMaintenanceCount.count ?? 0,
    upcomingEvents: upcomingEventCount.count ?? 0,
  };
  const dbOk = !staffCount.error && !departmentCount.error;

  const canCreateTask = hasPermission(profile, 'task.create');
  const canManageStaff = hasPermission(profile, 'staff.create');
  const canSeeInventory = hasPermission(profile, 'inventory.view');
  const canSeeReports = hasPermission(profile, 'report.view');

  const completedTasks = completedTasksResult.count ?? 0;

  const recentTasks = (recentTasksResult.data ?? []) as unknown as (Task & {
    creator: Pick<Profile, 'first_name' | 'last_name' | 'avatar_url'> | null;
  })[];

  const myTasks = (myTasksResult.data ?? []) as unknown as {
    task: Task | null;
  }[];

  const upcomingEvents = upcomingEventsResult.data ?? [];
  const latestNews = (newsResult.data ?? [])[0] ?? null;

  const quickActions = [
    canCreateTask && { href: '/tasks?new=1', icon: CheckCircle2, tile: 'bg-blue-600', label: 'Add Task' },
    canManageStaff && { href: '/staff?new=1', icon: Users, tile: 'bg-cricket-600', label: 'Add Staff' },
    canSeeInventory && { href: '/inventory', icon: Package, tile: 'bg-purple-600', label: 'Update Inventory' },
    canSeeReports && { href: '/reports', icon: BarChart3, tile: 'bg-amber-500', label: 'View Reports' },
  ].filter(Boolean) as { href: string; icon: typeof Users; tile: string; label: string }[];

  const now = new Date();
  const heroDate = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const heroTime = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const staffThisMonthCount = staffThisMonth.count ?? 0;
  const documentsThisMonthCount = documentsThisMonth.count ?? 0;

  const tiles = [
    {
      label: 'Total Staff',
      value: String(counts.staff),
      href: '/staff',
      icon: Users,
      gradient: 'from-blue-700 to-blue-500',
      subtext: `+${staffThisMonthCount} this month`,
    },
    {
      label: 'Documents',
      value: String(documentsTotalResult.count ?? 0),
      href: '/documents',
      icon: FileText,
      gradient: 'from-emerald-700 to-emerald-500',
      subtext: `+${documentsThisMonthCount} this month`,
    },
    {
      label: 'Pending Approvals',
      value: String(pendingApprovalsCount),
      href: '/approvals',
      icon: CheckCircle2,
      gradient: 'from-violet-700 to-violet-500',
      subtext: 'Requires action',
    },
    {
      label: 'Unread Notifications',
      value: String(unreadNotifications),
      href: '/notifications',
      icon: Bell,
      gradient: 'from-amber-600 to-amber-400',
      subtext: 'View all',
    },
  ];

  const fileKind = (doc: (typeof recentDocs)[number]) => {
    const version = doc.current_version_id ? versionMap.get(doc.current_version_id) : undefined;
    if (!version) return { label: 'DOC', className: 'bg-secondary text-muted-foreground' };
    const ext = version.file_name.split('.').pop()?.toLowerCase() ?? '';
    if (version.mime_type === 'application/pdf' || ext === 'pdf') return { label: 'PDF', className: 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400' };
    if (version.mime_type.includes('word') || ['doc', 'docx'].includes(ext)) return { label: 'W', className: 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300' };
    if (version.mime_type.includes('sheet') || version.mime_type.includes('excel') || ['xls', 'xlsx', 'csv'].includes(ext)) return { label: 'X', className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' };
    return { label: 'FILE', className: 'bg-secondary text-muted-foreground' };
  };

  return (
    <div className="space-y-6">
      {/* Hero banner */}
      <section className="relative h-48 overflow-hidden rounded-2xl shadow-sm sm:h-56">
        <Image
          src="/images/hero-stadium.jpg"
          alt="Gahanga Cricket Stadium pavilion and outfield"
          fill
          preload
          fetchPriority="high"
          sizes="(min-width: 1024px) 80vw, 100vw"
          className="object-cover"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-primary-950/80 via-primary-950/45 to-transparent"
        />
        <div className="absolute right-4 top-4 hidden items-center gap-2.5 rounded-xl bg-primary-950/70 px-3.5 py-2.5 text-white backdrop-blur sm:flex">
          <CalendarDays className="h-5 w-5 shrink-0" aria-hidden />
          <span>
            <span className="block text-sm font-semibold leading-tight">{heroDate}</span>
            <span className="block text-xs text-primary-100">{heroTime}</span>
          </span>
        </div>
        <div className="absolute inset-x-0 bottom-0 flex items-end gap-4 p-5 text-white sm:p-7">
          {profile.avatar_url ? (
            <span className="relative hidden h-20 w-20 shrink-0 overflow-hidden rounded-full ring-2 ring-white/70 sm:block">
              <Image src={profile.avatar_url} alt="" fill sizes="80px" className="object-cover" />
            </span>
          ) : (
            <span aria-hidden="true" className="hidden h-20 w-20 shrink-0 items-center justify-center rounded-full bg-cricket-600 text-2xl font-bold ring-2 ring-white/70 sm:flex">
              {getInitials(profile.first_name, profile.last_name)}
            </span>
          )}
          <span className="min-w-0">
            <h1 className="truncate text-2xl font-bold sm:text-3xl">
              Welcome back, {profile.first_name} {profile.last_name}!
            </h1>
            <p className="mt-1 text-sm text-primary-100">
              {ORGANISATION_NAME} · <span className="italic">{ORGANISATION_TAGLINE}</span>
            </p>
            <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-cricket-600/90 px-3 py-1 text-xs font-medium backdrop-blur">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {ORGANISATION_LOCATION} — Kigali
            </p>
          </span>
        </div>
      </section>

      {/* Gradient stat tiles */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <Link
              key={tile.label}
              href={tile.href}
              className={`focus-ring group rounded-2xl bg-gradient-to-br ${tile.gradient} p-5 text-white shadow-sm transition-shadow hover:shadow-md`}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white/20">
                  <Icon className="h-6 w-6" aria-hidden />
                </span>
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-white/70 transition-transform group-hover:translate-x-0.5">
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </span>
              </div>
              <p className="mt-3 text-sm font-medium text-white/85">{tile.label}</p>
              <p className="text-3xl font-bold leading-tight tabular-nums">{tile.value}</p>
              <p className="text-sm text-white/85">{tile.subtext}</p>
            </Link>
          );
        })}
      </div>

      {/* At-a-glance strip */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-surface px-4 py-3 text-sm shadow-sm">
        <span className="flex items-center gap-1.5">
          <AlertTriangle className={`h-4 w-4 ${counts.overdueTasks > 0 ? 'text-destructive' : 'text-muted-foreground'}`} aria-hidden />
          <Link href="/tasks?overdue=true" className="focus-ring rounded hover:underline">
            {counts.overdueTasks} overdue task{counts.overdueTasks === 1 ? '' : 's'}
          </Link>
        </span>
        <span className="flex items-center gap-1.5">
          <Wrench className="h-4 w-4 text-muted-foreground" aria-hidden />
          <Link href="/maintenance" className="focus-ring rounded hover:underline">
            {counts.openMaintenance} open maintenance request{counts.openMaintenance === 1 ? '' : 's'}
          </Link>
        </span>
        <span className="flex items-center gap-1.5">
          <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden />
          <Link href="/events" className="focus-ring rounded hover:underline">
            {counts.upcomingEvents} upcoming event{counts.upcomingEvents === 1 ? '' : 's'}
          </Link>
        </span>
        <span className="flex items-center gap-1.5">
          <CheckCircle2 className="h-4 w-4 text-cricket-600" aria-hidden />
          {completedTasks} completed tasks
        </span>
        <span className="ml-auto flex gap-3">
          {canCreateTask && (
            <Link href="/tasks?new=1">
              <Button size="sm"><ListChecks className="h-4 w-4" aria-hidden /> New task</Button>
            </Link>
          )}
          {canManageStaff && (
            <Link href="/staff?new=1">
              <Button size="sm" variant="outline">Add staff member</Button>
            </Link>
          )}
        </span>
      </div>

      {/* Chart + activities + events */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" aria-hidden /> System Overview
            </CardTitle>
            <div className="flex items-center gap-3">
              <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                <span className="h-2.5 w-2.5 rounded-full bg-blue-600" aria-hidden /> Documents
              </span>
              <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                <span className="h-2.5 w-2.5 rounded-full bg-cricket-600" aria-hidden /> Tasks
              </span>
              <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-500" aria-hidden /> Notifications
              </span>
              <form method="get" action="/dashboard" className="flex items-center gap-1.5">
                <select name="days" defaultValue={chartDays} aria-label="Chart period" className="rounded-full border border-border bg-muted/60 px-2.5 py-1 text-xs outline-none focus-ring">
                  <option value={8}>Last 8 Days</option>
                  <option value={14}>Last 14 Days</option>
                  <option value={30}>Last 30 Days</option>
                </select>
                <button type="submit" className="rounded-full bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary-700">
                  Apply
                </button>
              </form>
            </div>
          </CardHeader>
          <CardContent>
            {docsByDay.every((v) => v === 0) && tasksByDay.every((v) => v === 0) && notifsByDay.every((v) => v === 0) ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No documents, tasks or notifications in the last {chartDays} days.
              </p>
            ) : (
              <svg viewBox={`0 0 ${DW} ${DH}`} className="w-full text-muted-foreground" role="img" aria-label={`Documents, tasks and notifications created per day, last ${chartDays} days`}>
                {[0, 0.33, 0.66, 1].map((f) => {
                  const y = 22 + f * 128;
                  return (
                    <g key={f}>
                      <line x1="36" x2={DW - 10} y1={y} y2={y} stroke="currentColor" strokeOpacity="0.15" />
                      <text x="30" y={y + 3} textAnchor="end" fontSize="10" fill="currentColor">
                        {Math.round(dailyMax * (1 - f))}
                      </text>
                    </g>
                  );
                })}
                <polyline points={pointsForDay(docsByDay)} fill="none" stroke="#2563EB" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                <polyline points={pointsForDay(tasksByDay)} fill="none" stroke="#16A34A" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                <polyline points={pointsForDay(notifsByDay)} fill="none" stroke="#F59E0B" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                {dayBuckets.map((bucket, i) => {
                  if (i % dailyLabelStep !== 0 && i !== dayBuckets.length - 1) return null;
                  return (
                    <text key={bucket.key} x={xForDay(i)} y={DH - 6} textAnchor="middle" fontSize="10" fill="currentColor">
                      {bucket.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                    </text>
                  );
                })}
              </svg>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Recent Activities</CardTitle>
            <Link href="/tasks" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {recentTasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">No tasks yet.</p>
            ) : (
              <ul className="space-y-4">
                {recentTasks.slice(0, 4).map((task) => {
                  const style = ACTIVITY_STYLE[task.status] ?? { icon: ListChecks, tile: 'bg-primary' };
                  const Icon = style.icon;
                  return (
                    <li key={task.id} className="flex items-start gap-3">
                      <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white ${style.tile}`}>
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <Link href={`/tasks/${task.id}`} className="focus-ring block truncate rounded text-sm font-medium hover:text-primary">
                          {task.title}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {task.creator ? `By ${task.creator.first_name} ${task.creator.last_name}` : '—'}
                        </span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(task.created_at)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="space-y-6 lg:col-span-3">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-primary" aria-hidden /> Upcoming Events
            </CardTitle>
            <Link href="/events" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {upcomingEvents.length === 0 ? (
              <p className="text-sm text-muted-foreground">No upcoming events.</p>
            ) : (
              <ul className="space-y-4">
                {upcomingEvents.map((event, index) => {
                  const start = new Date(event.start_date);
                  return (
                    <li key={event.id} className="flex items-start gap-3">
                      <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-lg bg-primary-50 text-primary dark:bg-primary-900">
                        <span className="text-base font-bold leading-none">{start.getDate()}</span>
                        <span className="text-[10px] font-medium uppercase leading-none">
                          {start.toLocaleDateString('en-GB', { month: 'short' })}
                        </span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <Link href="/events" className="focus-ring block truncate rounded text-sm font-medium hover:text-primary">
                          {event.title}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {formatDate(event.start_date)}
                          {event.end_date ? ` – ${formatDate(event.end_date)}` : ''}
                        </span>
                        {event.location && (
                          <span className="block truncate text-xs text-muted-foreground">{event.location}</span>
                        )}
                      </span>
                      {index === 0 && (
                        <span className="shrink-0 rounded-full bg-cricket-50 px-2 py-0.5 text-[11px] font-medium text-cricket-700 dark:bg-cricket-950 dark:text-cricket-300">
                          Upcoming
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Link
          href="/"
          className="focus-ring group relative block h-44 overflow-hidden rounded-2xl shadow-sm"
        >
          <Image
            src="/images/promo-pavilion.jpg"
            alt=""
            fill
            sizes="(min-width: 1024px) 25vw, 100vw"
            className="object-cover transition-transform duration-500 group-hover:scale-105"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-primary-950/85 via-primary-950/30 to-transparent"
          />
          <div className="absolute inset-x-0 bottom-0 p-4 text-white">
            <RcaLogo tone="onDark" markClassName="h-6" />
            <p className="mt-2 text-lg font-extrabold italic leading-tight">Play. Develop. Excel.</p>
            <span className="mt-3 inline-block rounded-full bg-cricket-600 px-4 py-1.5 text-sm font-semibold">
              About RCA →
            </span>
          </div>
        </Link>
        </div>
      </div>

      {/* Recent documents + connect preview + notifications */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary" aria-hidden /> Recent Documents
            </CardTitle>
            <Link href="/documents" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View all <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {recentDocs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No documents yet.</p>
            ) : (
              <ul className="space-y-3">
                {recentDocs.map((doc) => {
                  const kind = fileKind(doc);
                  return (
                    <li key={doc.id} className="flex items-center gap-3">
                      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold ${kind.className}`}>
                        {kind.label}
                      </span>
                      <span className="min-w-0 flex-1">
                        <Link href={`/documents/${doc.id}`} className="focus-ring block truncate rounded text-sm font-medium hover:text-primary">
                          {doc.title}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {formatDate(doc.updated_at)} • {humanize(doc.status)}
                        </span>
                      </span>
                      <Badge variant={STATUS_VARIANT[doc.status]}>{humanize(doc.status)}</Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <MessagesSquare className="h-4 w-4 text-primary" aria-hidden /> RCA Connect – Internal Chat
            </CardTitle>
            <Badge variant="success">Coming soon</Badge>
          </CardHeader>
          <CardContent className="space-y-3">
            <ul className="space-y-1.5 text-sm">
              <li className="flex items-center gap-2 rounded-lg bg-primary/10 px-2.5 py-1.5 font-medium">
                <Users className="h-4 w-4 text-primary" aria-hidden />
                <span className="flex-1">General</span>
                <span className="rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-bold text-primary-foreground">{counts.staff}</span>
              </li>
              {deptShares.slice(0, 3).map((dept) => (
                <li key={dept.name} className="flex items-center gap-2 px-2.5 py-1.5 text-muted-foreground">
                  <Users className="h-4 w-4" aria-hidden />
                  <span className="flex-1 truncate">{dept.name}</span>
                  <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[11px] font-bold">{dept.count}</span>
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">
              Direct messaging is planned next (Phase C6). Official notices live in{' '}
              <Link href="/announcements" className="font-medium text-primary hover:underline">Announcements</Link>.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                disabled
                placeholder="Type a message…"
                aria-label="Type a message (chat coming soon)"
                className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-sm text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
              />
              <button
                type="button"
                disabled
                aria-label="Send message (chat coming soon)"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Send className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <ButtonLink href="/connect" size="sm">
              Open RCA Connect
            </ButtonLink>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-primary" aria-hidden /> Notifications
              {unreadNotifications > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">
                  {unreadNotifications}
                </span>
              )}
            </CardTitle>
            <Link href="/notifications" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View all <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {recentNotifs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No notifications yet.</p>
            ) : (
              <ul className="space-y-3.5">
                {recentNotifs.map((notification) => {
                  const visual = visualFor(notification.type);
                  const Icon = visual.icon;
                  return (
                    <li key={notification.id} className="flex items-start gap-3">
                      <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${visual.color}`}>
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <Link href="/notifications" className="focus-ring block truncate rounded text-sm font-medium hover:text-primary">
                          {notification.title}
                        </Link>
                        {notification.body && (
                          <span className="block truncate text-xs text-muted-foreground">{notification.body}</span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(notification.createdAt)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Distribution + top tasks + news */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-4">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Department Distribution</CardTitle>
            <Link href="/departments" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View Details <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {deptTotal === 0 ? (
              <p className="py-6 text-sm text-muted-foreground">No department memberships yet.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-6">
                <div className="relative shrink-0">
                  <svg viewBox="0 0 160 160" className="h-36 w-36 -rotate-90" role="img" aria-label="Staff distribution by department">
                  <circle cx="80" cy="80" r="62" fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="16" />
                  {donutSlices.map((slice, i) => {
                    const length = (slice.count / deptTotal) * CIRCUMFERENCE;
                    const offset = -donutSlices.slice(0, i).reduce((sum, s) => sum + (s.count / deptTotal) * CIRCUMFERENCE, 0);
                    return (
                      <circle
                        key={slice.name}
                        cx="80"
                        cy="80"
                        r="62"
                        fill="none"
                        stroke={DONUT_COLORS[i % DONUT_COLORS.length]}
                        strokeWidth="16"
                        strokeDasharray={`${Math.max(0, length - 2)} ${CIRCUMFERENCE}`}
                        strokeDashoffset={offset}
                      />
                    );
                  })}
                </svg>
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-center" aria-hidden="true">
                  <span>
                    <span className="block text-2xl font-bold">{counts.departments}</span>
                    <span className="block text-xs text-muted-foreground">Departments</span>
                  </span>
                </div>
                </div>
                <ul className="min-w-40 flex-1 space-y-2 text-sm">
                  {donutSlices.map((slice, i) => (
                    <li key={slice.name} className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: DONUT_COLORS[i % DONUT_COLORS.length] }} aria-hidden />
                      <span className="truncate">{slice.name}</span>
                      <span className="ml-auto font-medium tabular-nums">
                        {Math.round((slice.count / deptTotal) * 100)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Top Tasks</CardTitle>
              <CardDescription>Assigned to you</CardDescription>
            </div>
            <Link href="/tasks" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {myTasks.length === 0 ? (
              <EmptyState
                title="No tasks assigned to you"
                description="When a manager assigns you work, it will appear here."
              />
            ) : (
              <ul className="divide-y divide-border">
                {myTasks
                  .filter((row) => row.task)
                  .map(({ task }) => {
                    const overdue = isOverdue(task!.status, task!.due_date);
                    return (
                      <li key={task!.id}>
                        <Link
                          href={`/tasks/${task!.id}`}
                          className="focus-ring flex items-center gap-3 rounded px-2 py-3 transition-colors hover:bg-surface-raised"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{task!.title}</span>
                            <span className="block text-xs text-muted-foreground">
                              {task!.due_date ? `Due ${formatDate(task!.due_date)}` : 'No due date'}
                            </span>
                          </span>
                          {overdue && <span className="text-xs font-medium text-destructive">Overdue</span>}
                          <TaskPriorityBadge priority={task!.priority} />
                        </Link>
                      </li>
                    );
                  })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Latest News</CardTitle>
            <Link href="/announcements" className="focus-ring flex items-center gap-1 rounded text-sm text-primary hover:underline">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {!latestNews ? (
              <p className="text-sm text-muted-foreground">No announcements yet.</p>
            ) : (
              <Link href="/announcements" className="focus-ring group flex gap-3 rounded-lg">
                <span className="relative h-24 w-24 shrink-0 overflow-hidden rounded-lg">
                  <Image
                    src="/images/news-training.jpg"
                    alt=""
                    fill
                    sizes="96px"
                    className="object-cover transition-transform group-hover:scale-105"
                  />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold leading-snug group-hover:text-primary">
                    {latestNews.title}
                  </span>
                  <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                    {formatDate(latestNews.published_at ?? latestNews.created_at)}
                  </span>
                  <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-muted-foreground">
                    {latestNews.body}
                  </span>
                </span>
              </Link>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Quick actions */}
      {quickActions.length > 0 && (
        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 bg-primary-900 px-4 py-3 text-sm font-semibold text-white">
            <Zap className="h-4 w-4 text-amber-400" aria-hidden /> Quick Actions
          </div>
          <CardContent className="grid grid-cols-2 gap-3 pt-4 lg:grid-cols-4">
            {quickActions.map((action) => {
              const Icon = action.icon;
              return (
                <Link
                  key={action.label}
                  href={action.href}
                  className="focus-ring flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3 text-sm font-medium shadow-sm transition-shadow hover:shadow-md"
                >
                  <span className={`flex h-9 w-9 items-center justify-center rounded-lg text-white ${action.tile}`}>
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  {action.label}
                </Link>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Status strip */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <ShieldCheck className={`h-4 w-4 ${dbOk ? 'text-cricket-600' : 'text-destructive'}`} aria-hidden />
          <span className="font-medium text-foreground">System Status:</span>
          {dbOk ? 'All Systems Operational' : 'Degraded — some data may be unavailable'}
        </span>
        <span className="flex items-center gap-1.5">
          <Database className="h-4 w-4" aria-hidden />
          Database: {dbOk ? 'Connected' : 'Unreachable'}
        </span>
        <span className="ml-auto">Version v0.1.0</span>
      </div>

    </div>
  );
}
