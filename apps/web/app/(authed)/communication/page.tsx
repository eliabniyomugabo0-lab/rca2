import {
  ArrowRight,
  Bell,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileText,
  Globe,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Package,
  Phone,
  Search,
  Settings,
  Trash2,
  User,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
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
import { deleteNotificationAction, markAllReadAction, markReadAction, markUnreadAction } from '../notifications/actions';

export const metadata = { title: 'Communication Center' };

/**
 * Communication Center — template layout over the real in-app inbox.
 *
 * The only delivery channel wired today is the website inbox itself
 * (notifications table). WhatsApp and phone alerts exist as template cards
 * with honest zero counts and a "Not connected" state until a provider is
 * configured in Communication Settings (/settings/notifications). The
 * "Announcements" channel is the announcement-type slice of the same inbox.
 * Mark-read/delete reuse the Notifications server actions.
 */
const PAGE_SIZE = 6;

type ChannelKey = 'website' | 'whatsapp' | 'announcements' | 'phone';
const CHANNELS: ChannelKey[] = ['website', 'whatsapp', 'announcements', 'phone'];
type StatusKey = 'all' | 'unread' | 'read';
type RangeKey = 'all' | '7' | '30' | '90';

const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: '7', label: 'Last 7 Days' },
  { value: '30', label: 'Last 30 Days' },
  { value: '90', label: 'Last 90 Days' },
];

function visualFor(type: NotificationType) {
  if (type.startsWith('task_')) return { icon: ClipboardCheck, color: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' };
  if (type.startsWith('inventory_')) return { icon: Package, color: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' };
  if (type === 'announcement') return { icon: Megaphone, color: 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300' };
  if (type === 'maintenance_update') return { icon: Wrench, color: 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300' };
  return { icon: Bell, color: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' };
}

function priorityBadge(priority: NotificationDTO['priority']) {
  if (priority === 'critical') return { label: 'Critical', variant: 'danger' as const };
  if (priority === 'high') return { label: 'High', variant: 'warning' as const };
  if (priority === 'low') return { label: 'Low', variant: 'outline' as const };
  return { label: 'Normal', variant: 'secondary' as const };
}

function channelOf(notification: NotificationDTO): { label: string; chipClass: string } {
  return notification.type === 'announcement'
    ? { label: 'Announcements', chipClass: 'bg-green-100 text-green-800 dark:bg-green-500/20 dark:text-green-300' }
    : { label: 'Website', chipClass: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300' };
}

export default async function CommunicationPage({
  searchParams,
}: {
  searchParams: Promise<{ channel?: string; status?: string; range?: string; q?: string; page?: string; selected?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;

  const channel: ChannelKey = CHANNELS.find((c) => c === params.channel) ?? 'website';
  const status: StatusKey = params.status === 'unread' || params.status === 'read' ? params.status : 'all';
  const range: RangeKey = RANGE_OPTIONS.some((o) => o.value === params.range)
    ? (params.range as RangeKey)
    : 'all';
  const query = (params.q ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);
  const notConnected = channel === 'whatsapp' || channel === 'phone';

  const supabase = await createClient();

  const countFor = (announcementOnly: boolean, unreadOnly: boolean) => {
    let q = supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id);
    if (announcementOnly) q = q.eq('type', 'announcement');
    if (unreadOnly) q = q.is('read_at', null);
    return q;
  };

  const [totalCount, unreadCount, annCount, annUnreadCount] = await Promise.all([
    countFor(false, false),
    countFor(false, true),
    countFor(true, false),
    countFor(true, true),
  ]);
  const totals = {
    website: totalCount.count ?? 0,
    whatsapp: 0,
    announcements: annCount.count ?? 0,
    phone: 0,
  };
  const unreadTotal = unreadCount.count ?? 0;

  let notifications: NotificationDTO[] = [];
  let total = 0;
  let listError: string | null = null;

  if (!notConnected) {
    let listQuery = supabase
      .from('notifications')
      .select('*', { count: 'exact' })
      .eq('user_id', user.id);
    if (channel === 'announcements') listQuery = listQuery.eq('type', 'announcement');
    if (status === 'unread') listQuery = listQuery.is('read_at', null);
    if (status === 'read') listQuery = listQuery.not('read_at', 'is', null);
    if (range !== 'all') {
      const cutoff = new Date(Date.now() - Number(range) * 24 * 60 * 60 * 1000).toISOString();
      listQuery = listQuery.gte('created_at', cutoff);
    }
    if (query) {
      const pattern = `%${query.replace(/[%_,().]/g, ' ')}%`;
      listQuery = listQuery.or(`title.ilike.${pattern},body.ilike.${pattern}`);
    }
    const { data, count, error } = await listQuery
      .order('created_at', { ascending: false })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
    listError = error?.message ?? null;
    total = count ?? 0;
    notifications = ((data ?? []) as unknown as Notification[]).map(toNotificationDTO);
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const selected = notifications.find((n) => n.id === params.selected) ?? notifications[0] ?? null;
  const selectedVisual = selected ? visualFor(selected.type) : null;
  const SelectedIcon = selectedVisual?.icon;
  const selectedPriority = selected ? priorityBadge(selected.priority) : null;
  const selectedChannel = selected ? channelOf(selected) : null;

  const buildHref = (overrides: { channel?: ChannelKey; status?: StatusKey; range?: RangeKey; q?: string; page?: number; selected?: string }) => {
    const sp = new URLSearchParams();
    const nextChannel = overrides.channel ?? channel;
    if (nextChannel !== 'website') sp.set('channel', nextChannel);
    const nextStatus = overrides.status ?? status;
    if (nextStatus !== 'all') sp.set('status', nextStatus);
    const nextRange = overrides.range ?? range;
    if (nextRange !== 'all') sp.set('range', nextRange);
    const nextQ = overrides.q ?? query;
    if (nextQ) sp.set('q', nextQ);
    const nextPage = overrides.page ?? page;
    if (nextPage > 1) sp.set('page', String(nextPage));
    if (overrides.selected) sp.set('selected', overrides.selected);
    const qs = sp.toString();
    return qs ? `/communication?${qs}` : '/communication';
  };

  const channelCards = [
    {
      key: 'website' as ChannelKey,
      label: 'Website',
      cardLabel: 'Website Messages',
      icon: Globe,
      count: totals.website,
      sub: `Unread: ${unreadTotal}`,
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      key: 'whatsapp' as ChannelKey,
      label: 'WhatsApp',
      cardLabel: 'WhatsApp Messages',
      icon: MessageCircle,
      count: 0,
      sub: 'Not connected',
      cardClass: 'bg-emerald-50 dark:bg-emerald-500/10',
      iconClass: 'bg-emerald-600 text-white',
    },
    {
      key: 'announcements' as ChannelKey,
      label: 'Announcements',
      cardLabel: 'Announcements',
      icon: Megaphone,
      count: totals.announcements,
      sub: `Unread: ${annUnreadCount.count ?? 0}`,
      cardClass: 'bg-blue-50 dark:bg-blue-500/10',
      iconClass: 'bg-blue-600 text-white',
    },
    {
      key: 'phone' as ChannelKey,
      label: 'Phone Alerts',
      cardLabel: 'Phone Alerts',
      icon: Phone,
      count: 0,
      sub: 'Not connected',
      cardClass: 'bg-violet-50 dark:bg-violet-500/10',
      iconClass: 'bg-violet-600 text-white',
    },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <MessagesSquare className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Communication Center</h1>
            <p className="text-sm text-muted-foreground">
              Stay connected with RCA through website, WhatsApp, messages and phone notifications
            </p>
          </div>
        </div>
        <ButtonLink href="/settings/notifications" variant="outline">
          <Settings className="h-4 w-4" aria-hidden />
          Communication Settings
        </ButtonLink>
      </div>

      {/* Channel filter chips */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {channelCards.map((card) => {
          const active = channel === card.key;
          return (
            <Link
              key={card.key}
              href={buildHref({ channel: card.key, page: 1 })}
              aria-current={active ? 'page' : undefined}
              className={
                active
                  ? 'flex items-center gap-3 rounded-2xl bg-primary px-4 py-3.5 text-primary-foreground shadow-sm'
                  : 'flex items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3.5 transition-colors hover:bg-muted'
              }
            >
              <card.icon className={`h-6 w-6 shrink-0 ${active ? '' : 'text-primary'}`} aria-hidden />
              <span>
                <span className="block text-sm font-semibold">{card.label}</span>
                <span className={`block text-sm ${active ? 'text-primary-foreground/85' : 'text-muted-foreground'}`}>
                  ({card.count})
                </span>
              </span>
            </Link>
          );
        })}
      </div>

      {/* Channel stat cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {channelCards.map((card) => (
          <Card key={card.key} className={card.cardClass}>
            <CardContent className="flex items-center gap-4 p-5">
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${card.iconClass}`}>
                <card.icon className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{card.cardLabel}</p>
                <p className="text-2xl font-bold leading-tight">{card.count}</p>
                <p className="text-xs text-muted-foreground">{card.sub}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* Recent communications */}
        <div className="min-w-0 space-y-4">
          <Card className="overflow-hidden">
            <CardHeader className="flex-row items-center justify-between space-y-0 bg-primary-950">
              <CardTitle className="text-white">Recent Communications</CardTitle>
              <form action={markAllReadAction}>
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={unreadTotal === 0}
                  className="border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white"
                >
                  <Check className="h-4 w-4" aria-hidden />
                  Mark All as Read
                </Button>
              </form>
            </CardHeader>
            <CardContent className="p-0">
              <form method="get" action="/communication" className="flex flex-wrap items-center gap-2 border-b border-border p-3">
                <label className="flex min-w-44 flex-1 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                  <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <input
                    type="search"
                    name="q"
                    defaultValue={query}
                    placeholder="Search messages…"
                    aria-label="Search messages"
                    className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
                  />
                </label>
                <select name="channel" defaultValue={channel} aria-label="Channel" className="rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                  <option value="website">All Channels</option>
                  <option value="website">Website</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="announcements">Announcements</option>
                  <option value="phone">Phone Alerts</option>
                </select>
                <select name="status" defaultValue={status} aria-label="Status" className="rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                  <option value="all">All Status</option>
                  <option value="unread">Unread</option>
                  <option value="read">Read</option>
                </select>
                <label className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm">
                  <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <select name="range" defaultValue={range} aria-label="Date range" className="bg-transparent outline-none">
                    {RANGE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="submit"
                  className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700"
                >
                  Apply
                </button>
              </form>

              {notConnected ? (
                <div className="p-6">
                  <EmptyState
                    icon={channel === 'whatsapp' ? <MessageCircle className="h-8 w-8" /> : <Phone className="h-8 w-8" />}
                    title={`${channel === 'whatsapp' ? 'WhatsApp' : 'Phone alerts'} isn’t connected yet`}
                    description="This channel has no provider configured, so no messages arrive through it. Website inbox notifications and announcements are fully active."
                    action={
                      <ButtonLink href="/settings/notifications" variant="outline">
                        <Settings className="h-4 w-4" aria-hidden />
                        Communication Settings
                      </ButtonLink>
                    }
                  />
                </div>
              ) : listError ? (
                <div className="p-6">
                  <EmptyState icon={<Bell className="h-8 w-8" />} title="Could not load messages" description={listError} />
                </div>
              ) : notifications.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    icon={<Bell className="h-8 w-8" />}
                    title={query || status !== 'all' || range !== 'all' ? 'No communications match' : 'No communications yet'}
                    description="New website and announcement messages will appear here."
                  />
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-border">
                    {notifications.map((notification) => {
                      const visual = visualFor(notification.type);
                      const Icon = visual.icon;
                      const unread = !notification.isRead;
                      const meta = channelOf(notification);
                      const isSelected = selected?.id === notification.id;
                      return (
                        <li key={notification.id}>
                          <Link
                            href={buildHref({ selected: notification.id })}
                            aria-current={isSelected ? 'true' : undefined}
                            className={cn(
                              'flex items-center gap-3 px-4 py-3 transition-colors',
                              isSelected ? 'bg-primary/10' : 'hover:bg-muted/70',
                            )}
                          >
                            <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', visual.color)}>
                              <Icon className="h-5 w-5" aria-hidden />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className={cn('block truncate text-sm', unread ? 'font-semibold' : 'font-medium')}>
                                {notification.title}
                              </span>
                              {notification.body && (
                                <span className="block truncate text-xs text-muted-foreground">{truncate(notification.body, 110)}</span>
                              )}
                            </span>
                            <span className={`hidden shrink-0 rounded-full px-2.5 py-1 text-xs font-medium sm:inline-block ${meta.chipClass}`}>
                              {meta.label}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">{formatRelativeTime(notification.createdAt)}</span>
                            {unread && <span aria-label="Unread" className="h-2 w-2 shrink-0 rounded-full bg-primary" />}
                            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm text-muted-foreground">
                    <p>
                      Showing {total === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, total)} of {total} messages
                    </p>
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
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Message details */}
        <Card className="overflow-hidden xl:sticky xl:top-24">
          <CardHeader className="bg-primary-950">
            <CardTitle className="text-white">Message Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 pt-5">
            {selected && selectedVisual && SelectedIcon && selectedChannel ? (
              <>
                <div className="flex items-start gap-3">
                  <span className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-full', selectedVisual.color)}>
                    <SelectedIcon className="h-6 w-6" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <h2 className="font-semibold leading-snug">{selected.title}</h2>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Badge variant={selectedPriority?.variant ?? 'secondary'}>
                        {selectedPriority?.label ?? 'Normal'} Priority
                      </Badge>
                      {!selected.isRead ? (
                        <Badge variant="info">Unread</Badge>
                      ) : (
                        <Badge variant="outline">Read</Badge>
                      )}
                    </div>
                  </div>
                </div>

                <dl className="space-y-2.5 text-sm">
                  <div className="flex gap-3">
                    <dt className="flex w-24 shrink-0 items-center gap-1.5 font-medium">
                      <User className="h-4 w-4 text-primary" aria-hidden /> From:
                    </dt>
                    <dd>RCA Notification Service</dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="flex w-24 shrink-0 items-center gap-1.5 font-medium">
                      <CalendarDays className="h-4 w-4 text-primary" aria-hidden /> Date:
                    </dt>
                    <dd>{formatDateTime(selected.createdAt)}</dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="flex w-24 shrink-0 items-center gap-1.5 font-medium">
                      <Globe className="h-4 w-4 text-primary" aria-hidden /> Channel:
                    </dt>
                    <dd>{selectedChannel.label}</dd>
                  </div>
                  <div className="flex gap-3">
                    <dt className="flex w-24 shrink-0 items-center gap-1.5 font-medium">
                      <FileText className="h-4 w-4 text-primary" aria-hidden /> Type:
                    </dt>
                    <dd>{NOTIFICATION_TYPE_LABELS[selected.type]}</dd>
                  </div>
                </dl>

                <div className="rounded-xl bg-muted/60 p-4">
                  <p className="whitespace-pre-wrap text-sm leading-relaxed">
                    {selected.body || 'There are no additional details for this message.'}
                  </p>
                </div>

                <div>
                  <p className="mb-2.5 rounded-lg bg-primary-950 px-3 py-2 text-sm font-semibold text-white">
                    Quick Actions
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {selected.link &&
                      (selected.link.startsWith('/') ? (
                        <ButtonLink href={selected.link}>
                          <ArrowRight className="h-4 w-4" aria-hidden />
                          View on Website
                        </ButtonLink>
                      ) : (
                        <a
                          href={selected.link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-700"
                        >
                          <ArrowRight className="h-4 w-4" aria-hidden />
                          View on Website
                        </a>
                      ))}
                    {!selected.isRead ? (
                      <form action={markReadAction.bind(null, [selected.id])}>
                        <Button type="submit" className="bg-emerald-600 text-white hover:bg-emerald-700">
                          <Check className="h-4 w-4" aria-hidden />
                          Mark as Read
                        </Button>
                      </form>
                    ) : (
                      <form action={markUnreadAction.bind(null, [selected.id])}>
                        <Button type="submit" variant="outline">
                          <Bell className="h-4 w-4" aria-hidden />
                          Mark as Unread
                        </Button>
                      </form>
                    )}
                    <form action={deleteNotificationAction.bind(null, selected.id)}>
                      <Button type="submit" variant="destructive">
                        <Trash2 className="h-4 w-4" aria-hidden />
                        Delete
                      </Button>
                    </form>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Select a message to see its details.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
