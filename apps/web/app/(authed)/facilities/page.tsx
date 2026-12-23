import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Eye,
  Landmark,
  MapPin,
  Plus,
  Settings,
  Trophy,
  Wrench,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { hasPermission, requirePagePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { OPEN_MAINTENANCE_STATUSES, formatDateTime, formatFullName } from '@rca/shared';
import {
  FACILITY_CONDITIONS,
  FACILITY_STATUSES,
  FACILITY_TYPES,
  type Facility,
  type FacilityCondition,
  type FacilityStatus,
  type FacilityType,
  type MaintenancePriority,
  type MaintenanceStatus,
} from '@rca/types';
import { FacilityDirectory, type FacilityRow } from './facility-directory';

export const metadata = { title: 'Facilities & Maintenance' };

const PAGE_SIZE = 20;
const FACILITY_SCAN_LIMIT = 500;

/**
 * Facilities & Maintenance hub — template layout, real register + requests.
 *
 * Tiles and the status donut are exact counts over the facilities register;
 * "Under Maintenance" counts facilities that are restricted or closed (the
 * register has no in-maintenance flag). Upcoming maintenance is open
 * requests with a future scheduled date; recent activities are derived
 * from the latest maintenance requests (reported → completed). The full
 * facility register (search, filters, create/edit) is preserved below.
 */

function firstValid<T extends string>(raw: string | undefined, allowed: readonly T[]): T | undefined {
  if (!raw) return undefined;
  const value = raw.split(',')[0]?.trim();
  return allowed.includes(value as T) ? (value as T) : undefined;
}

interface MaintenanceRow {
  id: string;
  reference: string;
  title: string;
  status: MaintenanceStatus;
  priority: MaintenancePriority;
  scheduled_date: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  facility: { id: string; name: string } | null;
  reporter: { first_name: string; last_name: string } | null;
  assignee: { first_name: string; last_name: string } | null;
}

const MAINTENANCE_SELECT =
  `id, reference, title, status, priority, scheduled_date, created_at, updated_at, completed_at,
   facility:facilities(id, name),
   reporter:profiles!maintenance_requests_reported_by_fkey(first_name, last_name),
   assignee:profiles!maintenance_requests_assigned_to_fkey(first_name, last_name)`;

const STATUS_VARIANT: Record<MaintenanceStatus, 'warning' | 'info' | 'outline' | 'success' | 'danger' | 'secondary'> = {
  reported: 'warning',
  assigned: 'info',
  in_progress: 'info',
  on_hold: 'outline',
  completed: 'success',
  cancelled: 'danger',
};

const PRIORITY_CHIP: Record<MaintenancePriority, string> = {
  urgent: 'bg-red-600 text-white',
  high: 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
  medium: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  low: 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300',
};

const PRIORITY_LABELS: Record<MaintenancePriority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

const MAINTENANCE_STATUS_LABELS: Record<MaintenanceStatus, string> = {
  reported: 'Pending',
  assigned: 'Assigned',
  in_progress: 'In Progress',
  on_hold: 'On Hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export default async function FacilitiesPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    page?: string;
    type?: string;
    condition?: string;
    status?: string;
    new?: string;
  }>;
}) {
  const user = await requirePagePermission('facility.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'facility.view');
  const canManageFacility = hasPermission(user.profile, 'facility.manage');
  const canReport = hasPermission(user.profile, 'maintenance.report');

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <Wrench className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Facilities &amp; Maintenance</h1>
          <p className="text-sm text-muted-foreground">Manage RCA facilities, report issues and track maintenance activities</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {canManageFacility && (
          <ButtonLink href="/facilities?new=1" variant="outline">
            <Plus className="h-4 w-4" aria-hidden />
            New Facility
          </ButtonLink>
        )}
        {canReport && (
          <ButtonLink href="/maintenance?new=1">
            <Plus className="h-4 w-4" aria-hidden />
            Report Maintenance Issue
          </ButtonLink>
        )}
      </div>
    </div>
  );

  if (!canView) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          title="You do not have access to the facilities register"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const search = (params.q ?? '').trim();
  const type = firstValid<FacilityType>(params.type, FACILITY_TYPES);
  const condition = firstValid<FacilityCondition>(params.condition, FACILITY_CONDITIONS);
  const status = firstValid<FacilityStatus>(params.status, FACILITY_STATUSES);
  const dialogRequested = params.new === '1';

  const supabase = await createClient();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const [
    { data: facilityRows },
    totalReqCount,
    openReqCount,
    thisMonthReqCount,
    { data: latestRows },
    { data: upcomingRows },
  ] = await Promise.all([
    supabase
      .from('facilities')
      .select('id, name, type, status, condition, location')
      .order('name', { ascending: true })
      .limit(FACILITY_SCAN_LIMIT),
    supabase.from('maintenance_requests').select('id', { count: 'exact', head: true }),
    supabase
      .from('maintenance_requests')
      .select('id', { count: 'exact', head: true })
      .in('status', [...OPEN_MAINTENANCE_STATUSES]),
    supabase
      .from('maintenance_requests')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', monthStart.toISOString())
      .lt('created_at', nextMonthStart.toISOString()),
    supabase
      .from('maintenance_requests')
      .select(MAINTENANCE_SELECT)
      .order('created_at', { ascending: false })
      .limit(5),
    supabase
      .from('maintenance_requests')
      .select(MAINTENANCE_SELECT)
      .in('status', [...OPEN_MAINTENANCE_STATUSES])
      .not('scheduled_date', 'is', null)
      .gte('scheduled_date', todayKey)
      .order('scheduled_date', { ascending: true })
      .limit(3),
  ]);

  const facilities = (facilityRows ?? []) as Pick<Facility, 'id' | 'name' | 'type' | 'status' | 'condition' | 'location'>[];
  const latestRequests = (latestRows ?? []) as unknown as MaintenanceRow[];
  const upcomingRequests = (upcomingRows ?? []) as unknown as MaintenanceRow[];

  const byStatus = (s: FacilityStatus) => facilities.filter((f) => f.status === s).length;
  const operationalCount = byStatus('operational');
  const restrictedCount = byStatus('restricted');
  const closedCount = byStatus('closed');
  const totalFacilities = facilities.length;
  const operationalPct = totalFacilities === 0 ? 0 : Math.round((operationalCount / totalFacilities) * 100);

  const typeBuckets = [
    { label: 'Stadium & Grounds', icon: Landmark, types: ['ground', 'pitch'] as FacilityType[], iconClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300' },
    { label: 'Buildings', icon: Building2, types: ['pavilion', 'stand', 'office', 'storage'] as FacilityType[], iconClass: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' },
    { label: 'Training Facilities', icon: Trophy, types: ['nets'] as FacilityType[], iconClass: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300' },
    { label: 'Other Facilities', icon: Settings, types: ['car_park', 'utility', 'other'] as FacilityType[], iconClass: 'bg-slate-100 text-slate-600 dark:bg-slate-500/20 dark:text-slate-300' },
  ].map((bucket) => ({
    ...bucket,
    count: facilities.filter((f) => bucket.types.includes(f.type)).length,
  }));

  const photoFacility =
    facilities.find((f) => f.type === 'ground' || f.type === 'pitch') ?? facilities[0] ?? null;

  const stats = [
    { label: 'Total Facilities', value: totalFacilities, sub: 'Registered assets', icon: Landmark, cardClass: 'bg-blue-50 dark:bg-blue-500/10', iconClass: 'bg-blue-600 text-white' },
    { label: 'Operational', value: operationalCount, sub: `${operationalPct}% of register`, icon: CheckCircle2, cardClass: 'bg-emerald-50 dark:bg-emerald-500/10', iconClass: 'bg-emerald-600 text-white' },
    { label: 'Under Maintenance', value: restrictedCount + closedCount, sub: 'Restricted or closed', icon: Clock3, cardClass: 'bg-amber-50 dark:bg-amber-500/10', iconClass: 'bg-amber-500 text-white' },
    { label: 'Issues Reported', value: totalReqCount.count ?? 0, sub: `${openReqCount.count ?? 0} open now`, icon: AlertTriangle, cardClass: 'bg-rose-50 dark:bg-rose-500/10', iconClass: 'bg-rose-600 text-white' },
    { label: 'This Month', value: thisMonthReqCount.count ?? 0, sub: now.toLocaleString('en-GB', { month: 'long', year: 'numeric' }), icon: CalendarDays, cardClass: 'bg-violet-50 dark:bg-violet-500/10', iconClass: 'bg-violet-600 text-white' },
  ];

  // Facilities-by-status donut segments.
  const RADIUS = 44;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  const donutSegments = [
    { label: 'Operational', count: operationalCount, color: '#16a34a' },
    { label: 'Restricted', count: restrictedCount, color: '#f59e0b' },
    { label: 'Closed', count: closedCount, color: '#dc2626' },
  ]
    .filter((s) => s.count > 0)
    .map((seg, i, arr) => {
      const before = arr.slice(0, i).reduce((sum, s) => sum + s.count, 0);
      const length = (seg.count / Math.max(1, totalFacilities)) * CIRCUMFERENCE;
      return {
        ...seg,
        dashArray: `${Math.max(0, length - 2)} ${Math.max(0, CIRCUMFERENCE - length + 2)}`,
        dashOffset: -(before / Math.max(1, totalFacilities)) * CIRCUMFERENCE,
      };
    });

  const activities = latestRequests.slice(0, 4).map((req) => {
    if (req.status === 'completed') {
      const person = req.assignee ?? req.reporter;
      return {
        icon: CheckCircle2,
        iconClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
        text: `Maintenance completed: ${req.title}`,
        by: person ? formatFullName(person.first_name, person.last_name) : (req.facility?.name ?? ''),
        time: req.completed_at ?? req.updated_at,
      };
    }
    if (req.status === 'reported') {
      return {
        icon: Wrench,
        iconClass: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
        text: `New request: ${req.title}`,
        by: req.reporter ? formatFullName(req.reporter.first_name, req.reporter.last_name) : (req.facility?.name ?? ''),
        time: req.created_at,
      };
    }
    return {
      icon: CalendarDays,
      iconClass: 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
      text: `Maintenance ${MAINTENANCE_STATUS_LABELS[req.status].toLowerCase()}: ${req.title}`,
      by: req.reporter ? formatFullName(req.reporter.first_name, req.reporter.last_name) : (req.facility?.name ?? ''),
      time: req.updated_at,
    };
  });

  return (
    <div className="space-y-5">
      {header}

      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {stats.map((stat) => (
          <Card key={stat.label} className={stat.cardClass}>
            <CardContent className="flex items-center gap-3.5 p-4">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${stat.iconClass}`}>
                <stat.icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{stat.label}</p>
                <p className="text-2xl font-bold leading-tight tabular-nums">{stat.value}</p>
                <p className="truncate text-xs text-muted-foreground">{stat.sub}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Overview row */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="overflow-hidden">
          <CardHeader className="bg-primary-950">
            <CardTitle className="text-white">Facilities Overview</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 pt-4 sm:grid-cols-2">
            <div className="relative aspect-[4/3] overflow-hidden rounded-xl">
              <Image
                src="/images/hero-stadium.jpg"
                alt="RCA Gahanga Stadium"
                fill
                sizes="(max-width: 1280px) 100vw, 420px"
                className="object-cover"
              />
              <span className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-primary-950/85 to-transparent px-3 pb-2.5 pt-8 text-sm font-medium text-white">
                <MapPin className="h-4 w-4 shrink-0" aria-hidden />
                {photoFacility?.name ?? 'RCA Gahanga Stadium'}
              </span>
            </div>
            <ul className="space-y-2.5">
              {typeBuckets.map((bucket) => (
                <li key={bucket.label} className="flex items-center gap-3 rounded-xl border border-border px-3 py-2.5">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${bucket.iconClass}`}>
                    <bucket.icon className="h-4.5 w-4.5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{bucket.label}</span>
                  <span className="text-lg font-bold tabular-nums">{bucket.count}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="bg-primary-950">
            <CardTitle className="text-white">Maintenance Status</CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-4 pt-5">
            {totalFacilities === 0 ? (
              <p className="text-sm text-muted-foreground">No facilities registered yet.</p>
            ) : (
              <>
                <div className="relative h-[118px] w-[118px] shrink-0">
                  <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" role="img" aria-label={`${operationalPct}% of facilities operational`}>
                    <circle cx="55" cy="55" r={RADIUS} fill="none" strokeWidth="15" className="stroke-secondary" />
                    {donutSegments.map((seg) => (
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
                    <span className="text-xl font-bold leading-none">{operationalPct}%</span>
                    <span className="text-xs text-muted-foreground">Operational</span>
                  </span>
                </div>
                <ul className="min-w-0 flex-1 space-y-2 text-sm">
                  {[
                    { label: 'Operational', count: operationalCount, color: '#16a34a' },
                    { label: 'Restricted', count: restrictedCount, color: '#f59e0b' },
                    { label: 'Closed', count: closedCount, color: '#dc2626' },
                  ].map((row) => (
                    <li key={row.label} className="flex items-center gap-2">
                      <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                      <span className="flex-1 truncate">
                        {row.label} ({row.count})
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 bg-primary-950">
            <CardTitle className="text-white">Upcoming Maintenance</CardTitle>
            <Link href="/maintenance" className="flex items-center gap-1 text-sm font-medium text-white/85 hover:text-white">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent className="pt-4">
            {upcomingRequests.length === 0 ? (
              <p className="text-sm text-muted-foreground">No scheduled maintenance upcoming.</p>
            ) : (
              <ul className="space-y-3">
                {upcomingRequests.map((req) => {
                  const date = req.scheduled_date ? new Date(`${req.scheduled_date}T00:00:00`) : null;
                  return (
                    <li key={req.id} className="flex items-start gap-3">
                      <span className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
                        <span className="text-lg font-bold leading-tight">{date && !Number.isNaN(date.getTime()) ? date.getDate() : '—'}</span>
                        <span className="text-[10px] font-bold uppercase leading-none">
                          {date && !Number.isNaN(date.getTime()) ? date.toLocaleString('en-GB', { month: 'short' }) : ''}
                        </span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{req.title}</p>
                        <p className="truncate text-xs text-muted-foreground">{req.facility?.name ?? 'Facility TBC'}</p>
                      </div>
                      <Badge variant={STATUS_VARIANT[req.status]}>{MAINTENANCE_STATUS_LABELS[req.status]}</Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Requests + activities row */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="overflow-hidden">
          <CardHeader className="flex-row items-center justify-between space-y-0 bg-primary-950">
            <CardTitle className="text-white">Maintenance Requests</CardTitle>
            <Link href="/maintenance" className="flex items-center gap-1 text-sm font-medium text-white/85 hover:text-white">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent className="p-0">
            {latestRequests.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">No maintenance requests yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">#</TableHead>
                      <TableHead>Title</TableHead>
                      <TableHead>Facility</TableHead>
                      <TableHead>Priority</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {latestRequests.map((req, idx) => (
                      <TableRow key={req.id}>
                        <TableCell className="text-muted-foreground">{idx + 1}</TableCell>
                        <TableCell>
                          <Link href={`/maintenance/${req.id}`} className="focus-ring block rounded font-medium hover:text-primary">
                            {req.title}
                          </Link>
                          <span className="block text-xs text-muted-foreground">{req.reference}</span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">{req.facility?.name ?? '—'}</TableCell>
                        <TableCell>
                          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${PRIORITY_CHIP[req.priority]}`}>
                            {PRIORITY_LABELS[req.priority]}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge variant={STATUS_VARIANT[req.status]}>{MAINTENANCE_STATUS_LABELS[req.status]}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {formatDateTime(req.created_at)}
                        </TableCell>
                        <TableCell className="text-right">
                          <Link
                            href={`/maintenance/${req.id}`}
                            aria-label={`View ${req.title}`}
                            title="View request"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
                          >
                            <Eye className="h-4 w-4" aria-hidden />
                          </Link>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader className="flex-row items-center justify-between space-y-0 bg-primary-950">
            <CardTitle className="text-white">Recent Activities</CardTitle>
            <Link href="/maintenance" className="flex items-center gap-1 text-sm font-medium text-white/85 hover:text-white">
              View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent className="pt-4">
            {activities.length === 0 ? (
              <p className="text-sm text-muted-foreground">No maintenance activity yet.</p>
            ) : (
              <ul className="space-y-4">
                {activities.map((activity, idx) => (
                  <li key={idx} className="flex items-start gap-3">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${activity.iconClass}`}>
                      <activity.icon className="h-4 w-4" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold leading-snug">{activity.text}</p>
                      <p className="text-xs text-muted-foreground">
                        by {activity.by || '—'} • {formatDateTime(activity.time)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Facility register (existing directory, preserved) */}
      <div id="facility-register" className="scroll-mt-24 space-y-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Building2 className="h-5 w-5 text-primary" aria-hidden />
          Facility Register
        </h2>
        <Card>
          <CardContent className="p-0">
            <FacilityList
              page={page}
              search={search}
              type={type}
              condition={condition}
              status={status}
              canManage={canManageFacility}
              dialogRequested={dialogRequested}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

async function FacilityList({
  page,
  search,
  type,
  condition,
  status,
  canManage,
  dialogRequested,
}: {
  page: number;
  search: string;
  type?: FacilityType;
  condition?: FacilityCondition;
  status?: FacilityStatus;
  canManage: boolean;
  dialogRequested: boolean;
}) {
  const supabase = await createClient();

  let query = supabase.from('facilities').select('*', { count: 'exact' });

  if (search) {
    const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
    query = query.or(`name.ilike.${pattern},location.ilike.${pattern}`);
  }
  if (type) query = query.eq('type', type);
  if (condition) query = query.eq('condition', condition);
  if (status) query = query.eq('status', status);

  const { data, count, error } = await query
    .order('name', { ascending: true })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

  if (error) {
    return (
      <div className="p-6">
        <ErrorState title="Could not load facilities" description={error.message} />
      </div>
    );
  }

  const facilities = (data ?? []) as FacilityRow[];

  const openCounts: Record<string, number> = {};
  if (facilities.length > 0) {
    const { data: maintenanceRows } = await supabase
      .from('maintenance_requests')
      .select('facility_id')
      .in('facility_id', facilities.map((row) => row.id))
      .in('status', [...OPEN_MAINTENANCE_STATUSES]);

    for (const row of maintenanceRows ?? []) {
      const facilityId = (row as { facility_id: string | null }).facility_id;
      if (facilityId) openCounts[facilityId] = (openCounts[facilityId] ?? 0) + 1;
    }
  }

  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(search) || Boolean(type) || Boolean(condition) || Boolean(status);

  if (facilities.length === 0 && !dialogRequested) {
    return (
      <div className="p-6">
        <EmptyState
          icon={<Building2 className="h-8 w-8" />}
          title={hasFilters ? 'No facilities match your filters' : 'No facilities yet'}
          description={
            hasFilters
              ? 'Try a different name, type or status.'
              : 'Register the association’s grounds and buildings to track their condition.'
          }
          action={
            canManage ? (
              <ButtonLink href="/facilities?new=1">
                <Plus className="h-4 w-4" aria-hidden />
                New facility
              </ButtonLink>
            ) : undefined
          }
        />
      </div>
    );
  }

  return (
    <FacilityDirectory
      facilities={facilities}
      openCounts={openCounts}
      page={page}
      totalPages={totalPages}
      total={total}
      pageSize={PAGE_SIZE}
      search={search}
      type={type}
      condition={condition}
      status={status}
      canManage={canManage}
    />
  );
}
