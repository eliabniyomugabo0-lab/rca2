import {
  BarChart3,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Landmark,
  ListChecks,
  MapPin,
  Plus,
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
import { EVENT_STATUS_LABELS, formatDateTime } from '@rca/shared';
import { EVENT_STATUSES, type EventStatus } from '@rca/types';
import { EventDirectory, type EventRow } from './event-directory';

export const metadata = { title: 'Events & Scheduling' };

/**
 * Events & Scheduling — template layout, real calendar data.
 *
 * Stat tiles are exact counts (Total / Next 30 days / This month /
 * Completed this year); there is no participant registry on events, so the
 * template's "Participants" tile shows this month's event count instead.
 * The calendar is server-rendered Month/Week/Day views over the same
 * events table (driven by ?view=&date= links — no client JS needed).
 * The management table below keeps the existing EventDirectory client
 * component (search, status chips, create/edit dialogs) with scope tabs
 * (Mine / All / Past) applied server-side. There is no event delete or
 * detail route in the system, so those template actions are omitted.
 */
const PAGE_SIZE = 20;

type ViewKey = 'month' | 'week' | 'day';
type ScopeKey = 'mine' | 'all' | 'past';

interface CalendarEvent {
  id: string;
  title: string;
  start_date: string;
  end_date: string | null;
  location: string | null;
  status: EventStatus;
}

function parseAnchor(value: string | undefined): Date {
  const now = new Date();
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    if (y && m && d) {
      const date = new Date(y, m - 1, d);
      if (!Number.isNaN(date.getTime())) return date;
    }
    return now;
  }
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function dateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function shiftAnchor(anchor: Date, view: ViewKey, direction: 1 | -1): Date {
  if (view === 'week') return addDays(anchor, direction * 7);
  if (view === 'day') return addDays(anchor, direction);
  const day = anchor.getDate();
  const target = new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
  const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(day, maxDay));
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

const STATUS_CHIP: Record<EventStatus, string> = {
  draft: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  published: 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300',
  ongoing: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
  completed: 'bg-secondary text-muted-foreground',
  cancelled: 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300',
};

export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    new?: string;
    page?: string;
    view?: string;
    date?: string;
    scope?: string;
  }>;
}) {
  const user = await requirePagePermission('event.view');
  const params = await searchParams;

  const canView = hasPermission(user.profile, 'event.view');
  const canManage = hasPermission(user.profile, 'event.manage');

  const view: ViewKey = params.view === 'week' || params.view === 'day' ? params.view : 'month';
  const scope: ScopeKey = params.scope === 'mine' || params.scope === 'past' ? params.scope : 'all';
  const anchor = parseAnchor(params.date);

  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const search = (params.q ?? '').trim();
  const status: EventStatus | undefined = EVENT_STATUSES.find((value) => value === params.status);

  const buildHref = (overrides: { view?: ViewKey; date?: Date; scope?: ScopeKey; page?: number; newEvent?: boolean }) => {
    const sp = new URLSearchParams();
    const nextView = overrides.view ?? view;
    if (nextView !== 'month') sp.set('view', nextView);
    const nextDate = overrides.date ?? anchor;
    const nextScope = overrides.scope ?? scope;
    if (nextScope !== 'all') sp.set('scope', nextScope);
    if (params.q) sp.set('q', params.q);
    if (params.status) sp.set('status', params.status);
    const scopeChanged = overrides.scope !== undefined && overrides.scope !== scope;
    const nextPage = overrides.page ?? (scopeChanged ? undefined : params.page);
    if (nextPage) sp.set('page', String(nextPage));
    if (overrides.newEvent) sp.set('new', '1');
    sp.set('date', dateKey(nextDate));
    const qs = sp.toString();
    return qs ? `/events?${qs}` : '/events';
  };

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
          <CalendarDays className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Events &amp; Scheduling</h1>
          <p className="text-sm text-muted-foreground">Manage RCA events, activities and schedule</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <ButtonLink href="/events" variant="outline">
          <CalendarDays className="h-4 w-4" aria-hidden />
          View All Events
        </ButtonLink>
        {canManage && (
          <ButtonLink href={buildHref({ newEvent: true })}>
            <Plus className="h-4 w-4" aria-hidden />
            Create Event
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
          title="You do not have access to events"
          description="Contact an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const yearStart = new Date(now.getFullYear(), 0, 1);
  const plus30 = addDays(todayStart, 30);

  const countQuery = (apply: 'total' | 'upcoming30' | 'thisMonth' | 'completedYear') => {
    let q = supabase.from('events').select('id', { count: 'exact', head: true });
    if (apply === 'upcoming30') {
      q = q.gte('start_date', todayStart.toISOString()).lt('start_date', plus30.toISOString());
    } else if (apply === 'thisMonth') {
      q = q.gte('start_date', monthStart.toISOString()).lt('start_date', nextMonthStart.toISOString());
    } else if (apply === 'completedYear') {
      q = q.eq('status', 'completed').gte('start_date', yearStart.toISOString()).lt('start_date', nextMonthStart.toISOString());
    }
    return q;
  };

  const [totalCount, upcomingCount, thisMonthCount, completedCount] = await Promise.all([
    countQuery('total'),
    countQuery('upcoming30'),
    countQuery('thisMonth'),
    countQuery('completedYear'),
  ]);

  // --- Calendar range for the current view ---
  const monthFirst = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridStart = addDays(monthFirst, -monthFirst.getDay());
  const weekStart = addDays(anchor, -anchor.getDay());
  const rangeStart = view === 'month' ? gridStart : view === 'week' ? weekStart : anchor;
  const rangeEndExclusive = view === 'month' ? addDays(gridStart, 42) : view === 'week' ? addDays(weekStart, 7) : addDays(anchor, 1);

  const { data: calendarData } = await supabase
    .from('events')
    .select('id, title, start_date, end_date, location, status')
    .lte('start_date', rangeEndExclusive.toISOString())
    .or(`end_date.gte.${rangeStart.toISOString()},end_date.is.null`)
    .order('start_date', { ascending: true })
    .limit(200);
  const calendarEvents = (calendarData ?? []) as CalendarEvent[];

  const eventsOn = (day: Date): CalendarEvent[] => {
    const key = dateKey(day);
    return calendarEvents.filter((event) => {
      const startKey = dateKey(new Date(event.start_date));
      const endKey = event.end_date ? dateKey(new Date(event.end_date)) : startKey;
      return startKey <= key && endKey >= key;
    });
  };

  const { data: upcomingData } = await supabase
    .from('events')
    .select('id, title, start_date, end_date, location, status')
    .gte('start_date', todayStart.toISOString())
    .neq('status', 'cancelled')
    .order('start_date', { ascending: true })
    .limit(4);
  const upcoming = (upcomingData ?? []) as CalendarEvent[];

  // --- Management list (existing directory contract) ---
  let listQuery = supabase
    .from('events')
    .select(`*, creator:profiles!events_created_by_fkey(first_name, last_name)`, { count: 'exact' });

  if (scope === 'mine') listQuery = listQuery.eq('created_by', user.id);
  if (scope === 'past') listQuery = listQuery.lt('start_date', todayStart.toISOString());
  if (search) {
    const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
    listQuery = listQuery.or(
      `title.ilike.${pattern},location.ilike.${pattern},description.ilike.${pattern}`,
    );
  }
  if (status) listQuery = listQuery.eq('status', status);

  const { data, count, error } = await listQuery
    .order('start_date', { ascending: true })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

  const loadError = error?.message ?? null;
  const events = (data ?? []) as unknown as EventRow[];
  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const todayKey = dateKey(todayStart);
  const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const monthLabel = anchor.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  const weekLabel = `${weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${addDays(weekStart, 6).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const dayLabel = anchor.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const rangeLabel = view === 'month' ? monthLabel : view === 'week' ? weekLabel : dayLabel;

  const stats = [
    {
      label: 'Total Events',
      value: totalCount.count ?? 0,
      sub: `${thisMonthCount.count ?? 0} this month`,
      icon: CalendarDays,
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      label: 'Upcoming Events',
      value: upcomingCount.count ?? 0,
      sub: 'Next 30 days',
      icon: CheckCircle2,
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      label: 'This Month',
      value: thisMonthCount.count ?? 0,
      sub: now.toLocaleString('en-GB', { month: 'long', year: 'numeric' }),
      icon: CalendarPlus,
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
    {
      label: 'Completed Events',
      value: completedCount.count ?? 0,
      sub: 'This year',
      icon: Clock3,
      cardClass: 'bg-amber-50 dark:bg-amber-500/10',
      iconClass: 'bg-amber-500 text-white',
    },
  ];

  const viewToggle = (['month', 'week', 'day'] as ViewKey[]).map((v) => (
    <Link
      key={v}
      href={buildHref({ view: v })}
      aria-current={view === v ? 'page' : undefined}
      className={
        view === v
          ? 'rounded-lg bg-primary px-3.5 py-1.5 text-sm font-semibold text-primary-foreground'
          : 'rounded-lg px-3.5 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted'
      }
    >
      {v === 'month' ? 'Month' : v === 'week' ? 'Week' : 'Day'}
    </Link>
  ));

  const chip = (event: CalendarEvent, day: Date) => (
    <Link
      key={event.id}
      href={buildHref({ view: 'day', date: day })}
      title={`${event.title} · ${formatDateTime(event.start_date)}`}
      className={`block truncate rounded-md px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CHIP[event.status]}`}
    >
      <span aria-hidden className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-current align-middle" />
      {event.title}
    </Link>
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
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-emerald-700 dark:text-emerald-400">{stat.label}</p>
                <p className="text-3xl font-bold leading-tight tabular-nums">{stat.value}</p>
                <p className="truncate text-xs text-muted-foreground">{stat.sub}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        {/* Calendar column */}
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
            <CardTitle className="flex items-center gap-2 text-lg">
              <CalendarDays className="h-5 w-5 text-primary" aria-hidden />
              Event Calendar
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <Link href={buildHref({ date: shiftAnchor(anchor, view, -1) })} aria-label="Previous period" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </Link>
                <span className="min-w-36 text-center text-sm font-semibold">{rangeLabel}</span>
                <Link href={buildHref({ date: shiftAnchor(anchor, view, 1) })} aria-label="Next period" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
              <div className="flex gap-1 rounded-lg border border-border bg-background p-1">{viewToggle}</div>
            </div>
          </CardHeader>
          <CardContent>
            {view === 'month' && (
              <div>
                <div className="grid grid-cols-7 text-center text-xs font-semibold text-muted-foreground">
                  {weekdayLabels.map((d) => (
                    <div key={d} className="py-1.5">{d}</div>
                  ))}
                </div>
                <div className="grid grid-cols-7 border-l border-t border-border">
                  {Array.from({ length: 42 }, (_, i) => {
                    const day = addDays(gridStart, i);
                    const key = dateKey(day);
                    const inMonth = day.getMonth() === anchor.getMonth();
                    const dayEvents = eventsOn(day);
                    const isToday = key === todayKey;
                    return (
                      <div key={key} className={`min-h-24 border-b border-r border-border p-1.5 ${inMonth ? '' : 'bg-muted/40'}`}>
                        <span
                          className={
                            isToday
                              ? 'inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground'
                              : `text-xs font-medium ${inMonth ? '' : 'text-muted-foreground'}`
                          }
                        >
                          {day.getDate()}
                        </span>
                        <div className="mt-1 space-y-1">
                          {dayEvents.slice(0, 3).map((event) => chip(event, day))}
                          {dayEvents.length > 3 && (
                            <Link href={buildHref({ view: 'day', date: day })} className="block px-1 text-[11px] font-medium text-primary hover:underline">
                              +{dayEvents.length - 3} more
                            </Link>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {view === 'week' && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-7">
                {Array.from({ length: 7 }, (_, i) => {
                  const day = addDays(weekStart, i);
                  const key = dateKey(day);
                  const dayEvents = eventsOn(day);
                  return (
                    <div key={key} className={`rounded-xl border border-border p-2 ${key === todayKey ? 'ring-1 ring-primary' : ''}`}>
                      <p className="text-center text-xs font-semibold text-muted-foreground">
                        {weekdayLabels[day.getDay()]} <span className="text-foreground">{day.getDate()}</span>
                      </p>
                      <div className="mt-2 space-y-1">
                        {dayEvents.length === 0 ? (
                          <p className="text-center text-[11px] text-muted-foreground">—</p>
                        ) : (
                          dayEvents.map((event) => chip(event, day))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {view === 'day' && (
              <div className="space-y-2">
                {eventsOn(anchor).length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">No events scheduled on this day.</p>
                ) : (
                  eventsOn(anchor).map((event) => (
                    <div key={event.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3.5">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_CHIP[event.status]}`}>
                        {EVENT_STATUS_LABELS[event.status]}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{event.title}</p>
                        <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Clock3 className="h-3 w-3" aria-hidden />
                            {timeOf(event.start_date)} – {event.end_date ? timeOf(event.end_date) : timeOf(event.start_date)}
                          </span>
                          {event.location && (
                            <span className="flex items-center gap-1">
                              <MapPin className="h-3 w-3" aria-hidden />
                              {event.location}
                            </span>
                          )}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Upcoming rail */}
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="flex items-center gap-2 text-lg">
              <CalendarDays className="h-5 w-5 text-primary" aria-hidden />
              Upcoming Events
            </CardTitle>
            <Link href="/events?scope=all" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              View All <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            {upcoming.length === 0 ? (
              <p className="text-sm text-muted-foreground">No upcoming events scheduled.</p>
            ) : (
              <ul className="space-y-3">
                {upcoming.map((event) => {
                  const start = new Date(event.start_date);
                  return (
                    <li key={event.id} className="flex items-start gap-3">
                      <span className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
                        <span className="text-[10px] font-bold uppercase leading-none">
                          {start.toLocaleString('en-GB', { month: 'short' })}
                        </span>
                        <span className="text-lg font-bold leading-tight">{start.getDate()}</span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">{event.title}</p>
                        {event.location && (
                          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                            <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                            {event.location}
                          </p>
                        )}
                        <p className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Clock3 className="h-3 w-3" aria-hidden />
                          {timeOf(event.start_date)} – {event.end_date ? timeOf(event.end_date) : timeOf(event.start_date)}
                        </p>
                      </div>
                      <Badge variant="outline" className={STATUS_CHIP[event.status]}>
                        {EVENT_STATUS_LABELS[event.status]}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Management + quick actions */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <ListChecks className="h-5 w-5 text-primary" aria-hidden />
              Event Management
            </h2>
            <nav aria-label="Event scope" className="flex gap-1 rounded-lg border border-border bg-background p-1">
              {(
                [
                  { key: 'mine', label: 'My Events' },
                  { key: 'all', label: 'All Events' },
                  { key: 'past', label: 'Past Events' },
                ] as { key: ScopeKey; label: string }[]
              ).map((s) => (
                <Link
                  key={s.key}
                  href={buildHref({ scope: s.key, page: 1 })}
                  aria-current={scope === s.key ? 'page' : undefined}
                  className={
                    scope === s.key
                      ? 'rounded-md bg-primary px-3.5 py-1.5 text-sm font-semibold text-primary-foreground'
                      : 'rounded-md px-3.5 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted'
                  }
                >
                  {s.label}
                </Link>
              ))}
            </nav>
          </div>

          <Card>
            <CardContent className="p-0">
              {loadError ? (
                <div className="p-6">
                  <EmptyState icon={<CalendarDays className="h-8 w-8" />} title="Could not load events" description={loadError} />
                </div>
              ) : (
                <EventDirectory
                  events={events}
                  page={page}
                  totalPages={totalPages}
                  total={total}
                  pageSize={PAGE_SIZE}
                  search={search}
                  status={status}
                  canManage={canManage}
                />
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-primary" aria-hidden />
              Quick Actions
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3">
              {canManage && (
                <Link
                  href={buildHref({ newEvent: true })}
                  className="flex flex-col items-center gap-2 rounded-2xl bg-blue-50 p-4 text-center text-sm font-semibold text-blue-800 transition-colors hover:bg-blue-100 dark:bg-blue-500/10 dark:text-blue-300 dark:hover:bg-blue-500/20"
                >
                  <CalendarPlus className="h-7 w-7" aria-hidden />
                  Create Event
                </Link>
              )}
              <Link
                href="/staff"
                className="flex flex-col items-center gap-2 rounded-2xl bg-emerald-50 p-4 text-center text-sm font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
              >
                <Users className="h-7 w-7" aria-hidden />
                Staff Directory
              </Link>
              <Link
                href="/facilities"
                className="flex flex-col items-center gap-2 rounded-2xl bg-violet-50 p-4 text-center text-sm font-semibold text-violet-800 transition-colors hover:bg-violet-100 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20"
              >
                <Landmark className="h-7 w-7" aria-hidden />
                Facilities &amp; Venues
              </Link>
              <Link
                href="/reports"
                className="flex flex-col items-center gap-2 rounded-2xl bg-amber-50 p-4 text-center text-sm font-semibold text-amber-800 transition-colors hover:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
              >
                <BarChart3 className="h-7 w-7" aria-hidden />
                View Reports
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
