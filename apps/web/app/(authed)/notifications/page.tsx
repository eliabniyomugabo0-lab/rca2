import {
  Bell,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Eye,
  FileSignature,
  FileText,
  Megaphone,
  MessagesSquare,
  Package,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  NOTIFICATION_TYPE_LABELS,
  cn,
  formatDateTime,
  formatRelativeTime,
  toNotificationDTO,
  truncate,
} from '@rca/shared';
import type { Notification, NotificationDTO, NotificationType } from '@rca/types';
import { deleteNotificationAction, markAllReadAction, markReadAction, markUnreadAction } from './actions';

export const metadata = { title: 'Notifications' };

/**
 * Notifications inbox — template layout, existing engine unchanged.
 *
 * Same type-category tabs, search/date filters, counts and mark-read /
 * mark-unread / delete actions as before; presentation follows the
 * template (icon tabs with counts, 6-per-page numbered pager, light-blue
 * related-item card and Next Steps in the details panel). The related-item
 * card only renders when the notification carries a link, and Next Steps
 * text is derived from that state — no invented instructions.
 */
const PAGE_SIZE = 6;
const TASK_TYPES: NotificationType[] = [
  'task_assigned', 'task_status_changed', 'task_due_soon', 'task_overdue', 'task_approved', 'task_rejected',
];
const INVENTORY_TYPES: NotificationType[] = ['inventory_low_stock', 'inventory_transaction'];
const DOCUMENT_TYPES: NotificationType[] = [
  'document_review_required', 'document_changes_requested', 'document_rejected',
  'document_signed', 'document_issued', 'document_revoked',
];
const EVENT_TYPES: NotificationType[] = ['event_created', 'event_updated'];
const CONNECT_TYPES: NotificationType[] = ['connect_message'];
const SECURITY_TYPES: NotificationType[] = ['security_alert'];
const ANNOUNCEMENT_TYPES: NotificationType[] = ['announcement'];
const OTHER_TYPES: NotificationType[] = ['maintenance_update', 'staff_profile_created', 'staff_profile_updated'];

const TABS = [
  { id: 'all', label: 'All', icon: Bell },
  { id: 'unread', label: 'Unread', icon: Bell },
  { id: 'read', label: 'Read', icon: Check },
  { id: 'system', label: 'System', icon: CheckCircle2 },
  { id: 'inventory', label: 'Inventory', icon: Package },
  { id: 'tasks', label: 'Tasks', icon: ClipboardCheck },
  { id: 'documents', label: 'Documents & Signatures', icon: FileSignature },
  { id: 'events', label: 'Events & Scheduling', icon: CalendarDays },
  { id: 'announcements', label: 'Announcements', icon: Megaphone },
  { id: 'connect', label: 'RCA Connect', icon: MessagesSquare },
  { id: 'security', label: 'Security Alerts', icon: ShieldAlert },
  { id: 'other', label: 'Others', icon: Megaphone },
] as const;

type NotificationTab = (typeof TABS)[number]['id'];

function typesFor(tab: NotificationTab): NotificationType[] | null {
  if (tab === 'system') return ['system'];
  if (tab === 'inventory') return INVENTORY_TYPES;
  if (tab === 'tasks') return TASK_TYPES;
  if (tab === 'documents') return DOCUMENT_TYPES;
  if (tab === 'events') return EVENT_TYPES;
  if (tab === 'announcements') return ANNOUNCEMENT_TYPES;
  if (tab === 'connect') return CONNECT_TYPES;
  if (tab === 'security') return SECURITY_TYPES;
  if (tab === 'other') return OTHER_TYPES;
  return null;
}

function visualFor(type: NotificationType) {
  if (type.startsWith('task_')) return { icon: ClipboardCheck, color: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' };
  if (type.startsWith('inventory_')) return { icon: Package, color: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' };
  if (type === 'announcement') return { icon: Megaphone, color: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300' };
  if (type === 'maintenance_update') return { icon: Wrench, color: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300' };
  return { icon: Bell, color: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' };
}

function categoryFor(type: NotificationType): string {
  if (type.startsWith('task_')) return 'Tasks & Activities';
  if (type.startsWith('inventory_')) return 'Inventory';
  if (type.startsWith('document_')) return 'Documents & Signatures';
  if (type.startsWith('event_')) return 'Events & Scheduling';
  if (type === 'announcement') return 'Announcements';
  if (type === 'connect_message') return 'RCA Connect';
  if (type === 'security_alert') return 'Security Alerts';
  if (type === 'system') return 'System';
  return 'Other Notifications';
}

function priorityBadge(priority: NotificationDTO['priority']) {
  if (priority === 'critical') return { label: 'Critical', variant: 'danger' as const };
  if (priority === 'high') return { label: 'High', variant: 'warning' as const };
  if (priority === 'low') return { label: 'Low', variant: 'outline' as const };
  return { label: 'Normal', variant: 'secondary' as const };
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; category?: string; q?: string; selected?: string; from?: string; to?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const category: NotificationTab = TABS.some((tab) => tab.id === params.category)
    ? (params.category as NotificationTab)
    : 'all';
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const search = (params.q ?? '').trim().slice(0, 100);
  const validDate = (value: string | undefined) =>
    value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
      ? value
      : undefined;
  const from = validDate(params.from);
  const to = validDate(params.to);
  const types = typesFor(category);
  const supabase = await createClient();

  const buildHref = (overrides: {
    category?: NotificationTab;
    q?: string;
    from?: string;
    to?: string;
    page?: number;
    selected?: string;
  }) => {
    const sp = new URLSearchParams();
    const nextCategory = overrides.category ?? category;
    if (nextCategory !== 'all') sp.set('category', nextCategory);
    const nextQ = overrides.q ?? search;
    if (nextQ) sp.set('q', nextQ);
    const nextFrom = overrides.from ?? from;
    if (nextFrom) sp.set('from', nextFrom);
    const nextTo = overrides.to ?? to;
    if (nextTo) sp.set('to', nextTo);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    if (overrides.selected) sp.set('selected', overrides.selected);
    const qs = sp.toString();
    return qs ? `/notifications?${qs}` : '/notifications';
  };

  const countFor = async (
    countTypes: NotificationType[] | null,
    unreadOnly = false,
    readOnly = false,
  ) => {
    let query = supabase.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', user.id);
    if (countTypes) query = query.in('type', countTypes);
    if (unreadOnly) query = query.is('read_at', null);
    if (readOnly) query = query.not('read_at', 'is', null);
    return query;
  };

  let query = supabase
    .from('notifications')
    .select('*', { count: 'exact' })
    .eq('user_id', user.id);
  if (types) query = query.in('type', types);
  if (category === 'unread') query = query.is('read_at', null);
  if (category === 'read') query = query.not('read_at', 'is', null);
  if (search) {
    const pattern = `%${search.replace(/[%_,().]/g, ' ')}%`;
    query = query.or(`title.ilike.${pattern},body.ilike.${pattern}`);
  }
  if (from) query = query.gte('created_at', `${from}T00:00:00.000Z`);
  if (to) query = query.lte('created_at', `${to}T23:59:59.999Z`);

  const [listResult, allCountResult, unreadCountResult, readCountResult, systemCountResult, inventoryCountResult, taskCountResult, documentCountResult, eventCountResult, announcementCountResult, connectCountResult, securityCountResult, otherCountResult] = await Promise.all([
    query.order('created_at', { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1),
    countFor(null),
    countFor(null, true),
    countFor(null, false, true),
    countFor(['system']),
    countFor(INVENTORY_TYPES),
    countFor(TASK_TYPES),
    countFor(DOCUMENT_TYPES),
    countFor(EVENT_TYPES),
    countFor(ANNOUNCEMENT_TYPES),
    countFor(CONNECT_TYPES),
    countFor(SECURITY_TYPES),
    countFor(OTHER_TYPES),
  ]);

  const notifications: NotificationDTO[] = ((listResult.data ?? []) as unknown as Notification[]).map(toNotificationDTO);
  const total = listResult.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const counts: Record<NotificationTab, number> = {
    all: allCountResult.count ?? 0,
    unread: unreadCountResult.count ?? 0,
    read: readCountResult.count ?? 0,
    system: systemCountResult.count ?? 0,
    inventory: inventoryCountResult.count ?? 0,
    tasks: taskCountResult.count ?? 0,
    documents: documentCountResult.count ?? 0,
    events: eventCountResult.count ?? 0,
    announcements: announcementCountResult.count ?? 0,
    connect: connectCountResult.count ?? 0,
    security: securityCountResult.count ?? 0,
    other: otherCountResult.count ?? 0,
  };
  const selected = notifications.find((notification) => notification.id === params.selected) ?? notifications[0] ?? null;
  const selectedUnread = selected ? !selected.isRead : false;
  const selectedVisual = selected ? visualFor(selected.type) : null;
  const selectedPriority = selected ? priorityBadge(selected.priority) : null;
  const SelectedIcon = selectedVisual?.icon;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <Bell className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
            <p className="text-sm text-muted-foreground">Stay informed about important updates and activities</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={markAllReadAction}>
            <Button type="submit" variant="outline" disabled={(unreadCountResult.count ?? 0) === 0}>
              <Check className="h-4 w-4" aria-hidden /> Mark All as Read
            </Button>
          </form>
          <ButtonLink href="/settings/notifications" variant="outline">
            <Settings className="h-4 w-4" aria-hidden /> Settings
          </ButtonLink>
        </div>
      </div>

      {/* Category tabs */}
      <nav aria-label="Notification categories" className="-mx-1 overflow-x-auto px-1">
        <div className="flex min-w-max gap-2 pb-1">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = category === tab.id;
            return (
              <Link
                key={tab.id}
                href={buildHref({ category: tab.id, page: 1 })}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'focus-ring inline-flex h-10 items-center gap-2 rounded-xl px-3.5 text-sm font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'border border-border bg-surface hover:bg-muted',
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {tab.label}
                <span className={cn('tabular-nums', active ? 'text-primary-foreground/85' : 'text-muted-foreground')}>
                  ({counts[tab.id]})
                </span>
              </Link>
            );
          })}
        </div>
      </nav>

      <form method="GET" action="/notifications" role="search" className="grid max-w-3xl gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] sm:items-end">
        {category !== 'all' && <input type="hidden" name="category" value={category} />}
        <label className="relative min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input type="search" name="q" defaultValue={search} placeholder="Search notifications…" aria-label="Search notifications" className="pl-9" />
        </label>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          From <Input type="date" name="from" defaultValue={from} aria-label="Notifications from date" className="w-36" />
        </label>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          To <Input type="date" name="to" defaultValue={to} aria-label="Notifications to date" className="w-36" />
        </label>
        <Button type="submit" variant="outline" size="sm">Filter</Button>
      </form>

      {listResult.error ? (
        <Card><CardContent className="p-6"><EmptyState icon={<Bell className="h-8 w-8" />} title="Could not load notifications" description={listResult.error.message} /></CardContent></Card>
      ) : notifications.length === 0 ? (
        <Card><CardContent className="p-6"><EmptyState icon={<Bell className="h-8 w-8" />} title={category === 'unread' ? 'You are all caught up' : 'No notifications found'} description={search ? 'Try another search.' : 'New updates for your account will appear here.'} /></CardContent></Card>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
          {/* List */}
          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <ul className="divide-y divide-border">
                {notifications.map((notification) => {
                  const unread = !notification.isRead;
                  const visual = visualFor(notification.type);
                  const Icon = visual.icon;
                  const isSelected = selected?.id === notification.id;
                  return (
                    <li key={notification.id}>
                      <Link
                        href={buildHref({ selected: notification.id })}
                        aria-current={isSelected ? 'true' : undefined}
                        className={cn(
                          'flex items-start gap-3 border-l-4 px-4 py-3.5 transition-colors',
                          isSelected
                            ? 'border-primary bg-primary/10'
                            : 'border-transparent hover:bg-muted/70',
                        )}
                      >
                        <span className={cn('mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full', visual.color)}>
                          <Icon className="h-5 w-5" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-start justify-between gap-2">
                            <span className={cn('line-clamp-2 text-sm leading-snug', unread ? 'font-semibold text-foreground' : 'font-medium text-foreground/85')}>
                              {notification.title}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              <time dateTime={notification.createdAt} className="whitespace-nowrap text-xs text-muted-foreground">
                                {formatRelativeTime(notification.createdAt)}
                              </time>
                              {unread && <span aria-label="Unread" className="h-2 w-2 rounded-full bg-primary" />}
                            </span>
                          </span>
                          {notification.body && (
                            <span className="mt-1 block line-clamp-2 text-sm text-muted-foreground">{truncate(notification.body, 160)}</span>
                          )}
                          <span className="mt-1 block text-[11px] text-muted-foreground">
                            {NOTIFICATION_TYPE_LABELS[notification.type]}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  {safePage > 1 ? (
                    <Link href={buildHref({ page: safePage - 1 })} aria-label="Previous page" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                      <ChevronLeft className="h-4 w-4" aria-hidden />
                    </Link>
                  ) : (
                    <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg border border-border opacity-40">
                      <ChevronLeft className="h-4 w-4" />
                    </span>
                  )}
                  {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                    <Link
                      key={p}
                      href={buildHref({ page: p })}
                      aria-current={p === safePage ? 'page' : undefined}
                      className={
                        p === safePage
                          ? 'flex h-8 w-8 items-center justify-center rounded-lg bg-primary font-semibold text-primary-foreground'
                          : 'flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted'
                      }
                    >
                      {p}
                    </Link>
                  ))}
                  {safePage < totalPages ? (
                    <Link href={buildHref({ page: safePage + 1 })} aria-label="Next page" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                      <ChevronRight className="h-4 w-4" aria-hidden />
                    </Link>
                  ) : (
                    <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg border border-border opacity-40">
                      <ChevronRight className="h-4 w-4" />
                    </span>
                  )}
                </div>
                <p>
                  Showing {total === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, total)} of {total} notifications
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Details */}
          {selected && selectedVisual && SelectedIcon && (
            <Card className="lg:sticky lg:top-24">
              <CardContent className="space-y-5 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-full', selectedVisual.color)}>
                      <SelectedIcon className="h-6 w-6" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <h2 className="text-lg font-semibold leading-snug">{selected.title}</h2>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <Badge variant="outline">{categoryFor(selected.type)}</Badge>
                        <Badge variant={selectedPriority?.variant ?? 'secondary'}>{selectedPriority?.label ?? 'Normal'} priority</Badge>
                        {!selected.isRead ? <Badge variant="info">Unread</Badge> : <Badge variant="outline">Read</Badge>}
                      </div>
                    </div>
                  </div>
                  <Badge variant="success" className="shrink-0">
                    {formatRelativeTime(selected.createdAt)}
                  </Badge>
                </div>

                <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">
                  {selected.body || 'There are no additional details for this notification.'}
                </p>

                <div className="space-y-2 rounded-xl bg-blue-50 p-4 text-sm dark:bg-blue-500/10">
                  <p className="flex items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span className="font-semibold">Type:</span> {NOTIFICATION_TYPE_LABELS[selected.type]}
                  </p>
                  <p className="flex items-center gap-2">
                    <CalendarDays className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span className="font-semibold">Received:</span> {formatDateTime(selected.createdAt)}
                  </p>
                  <p className="text-muted-foreground">Source: RCA notification service</p>
                </div>

                {(selected.link || selectedUnread) && (
                  <div>
                    <p className="flex items-center gap-2 font-semibold">
                      <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden />
                      Next Steps
                    </p>
                    <p className="mt-1.5 flex items-start gap-2 text-sm text-muted-foreground">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                      {selected.link
                        ? 'Open the related item below to see its latest status.'
                        : 'Mark this notification as read once you have reviewed it.'}
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {selectedUnread ? (
                    <form action={markReadAction.bind(null, [selected.id])} className="flex-1">
                      <Button type="submit" className="w-full">
                        <Check className="h-4 w-4" aria-hidden /> Mark as Read
                      </Button>
                    </form>
                  ) : (
                    <form action={markUnreadAction.bind(null, [selected.id])} className="flex-1">
                      <Button type="submit" variant="outline" className="w-full">
                        <Bell className="h-4 w-4" aria-hidden /> Mark as Unread
                      </Button>
                    </form>
                  )}
                  {selected.link && (
                    <Link href={selected.link} className="flex-1">
                      <Button variant="outline" className="w-full">
                        <Eye className="h-4 w-4" aria-hidden /> View Request
                      </Button>
                    </Link>
                  )}
                  <form action={deleteNotificationAction.bind(null, selected.id)}>
                    <Button type="submit" variant="destructive" size="icon" aria-label="Delete notification" title="Delete notification">
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </form>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
