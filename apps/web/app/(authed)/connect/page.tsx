import {
  ArrowRight,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  CheckCircle2,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Plus,
  Send,
  ShieldCheck,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  ANNOUNCEMENT_AUDIENCE_LABELS,
  ROLE_LABELS,
  formatDate,
  formatFullName,
  formatRelativeTime,
  getInitials,
  truncate,
} from '@rca/shared';
import type { AnnouncementAudience, SystemRole } from '@rca/types';

export const metadata = { title: 'RCA Connect' };

/**
 * RCA Connect (Communication Phase C6) — template layout, real data.
 *
 * The feed is published Announcements (the official channel until direct
 * messaging lands), groups are Departments with live member counts, and the
 * side panels show real staff, upcoming events and the caller's unread
 * notification count. Chat, presence and polls have no backend yet, so
 * those panels mirror the layout with an honest "coming soon" state rather
 * than fabricated conversations, likes or results (see docs/decisions.md
 * D18). No client interactivity is needed, so this stays a Server Component.
 */
interface AnnouncementPost {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  department_id: string | null;
  published_at: string;
  department: { name: string; code: string } | null;
  publisher: { first_name: string; last_name: string; role: string } | null;
}

interface DepartmentGroup {
  id: string;
  name: string;
  code: string;
  department_members: { count: number }[];
}

interface UpcomingEvent {
  id: string;
  title: string;
  start_date: string;
  location: string | null;
  status: string;
}

interface StaffPreview {
  id: string;
  first_name: string;
  last_name: string;
  role: string;
  position: string | null;
}

const AVATAR_TONES = [
  'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
  'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300',
] as const;

function avatarTone(seed: string): string {
  let sum = 0;
  for (const ch of seed) sum += ch.charCodeAt(0);
  return AVATAR_TONES[sum % AVATAR_TONES.length] ?? AVATAR_TONES[0];
}

function Avatar({ seed, firstName, lastName }: { seed: string; firstName: string; lastName: string }) {
  return (
    <span
      aria-hidden
      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${avatarTone(seed)}`}
    >
      {getInitials(firstName, lastName)}
    </span>
  );
}

const CATEGORIES = [
  {
    label: 'RCA Chat',
    caption: 'Live Messaging',
    href: '#connect-chat',
    icon: MessageSquare,
    cardClass: 'bg-violet-50 hover:bg-violet-100/70 dark:bg-violet-500/10 dark:hover:bg-violet-500/20',
    iconClass: 'bg-violet-100 text-violet-600 dark:bg-violet-500/20 dark:text-violet-300',
  },
  {
    label: 'Community',
    caption: 'Join Groups',
    href: '#connect-groups',
    icon: Users,
    cardClass: 'bg-blue-50 hover:bg-blue-100/70 dark:bg-blue-500/10 dark:hover:bg-blue-500/20',
    iconClass: 'bg-blue-100 text-blue-600 dark:bg-blue-500/20 dark:text-blue-300',
  },
  {
    label: 'Quick Updates',
    caption: 'Stay Informed',
    href: '#connect-posts',
    icon: Megaphone,
    cardClass: 'bg-emerald-50 hover:bg-emerald-100/70 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/20',
    iconClass: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300',
  },
  {
    label: 'Ideas & Suggestions',
    caption: 'Share Your Ideas',
    href: '#connect-posts',
    icon: MessageCircle,
    cardClass: 'bg-amber-50 hover:bg-amber-100/70 dark:bg-amber-500/10 dark:hover:bg-amber-500/20',
    iconClass: 'bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-300',
  },
  {
    label: 'Support',
    caption: 'Get Help',
    href: '#connect-links',
    icon: ShieldCheck,
    cardClass: 'bg-teal-50 hover:bg-teal-100/70 dark:bg-teal-500/10 dark:hover:bg-teal-500/20',
    iconClass: 'bg-teal-100 text-teal-600 dark:bg-teal-500/20 dark:text-teal-300',
  },
] as const;

const QUICK_LINKS = [
  { label: 'Announcements', href: '/announcements', icon: Megaphone },
  { label: 'Notifications', href: '/notifications', icon: Bell },
  { label: 'Staff Directory', href: '/staff', icon: Users },
  { label: 'Reports & Analytics', href: '/reports', icon: BarChart3 },
] as const;

const POPULAR_TOPICS = [
  { label: 'Cricket', chipClass: 'bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300' },
  { label: 'Events', chipClass: 'bg-violet-50 text-violet-700 hover:bg-violet-100 dark:bg-violet-500/15 dark:text-violet-300' },
  { label: 'Pitch', chipClass: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300' },
  { label: 'Inventory', chipClass: 'bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300' },
  { label: 'Maintenance', chipClass: 'bg-rose-50 text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300' },
  { label: 'Policy', chipClass: 'bg-cyan-50 text-cyan-700 hover:bg-cyan-100 dark:bg-cyan-500/15 dark:text-cyan-300' },
] as const;

export default async function ConnectPage() {
  const user = await requireUser();
  const supabase = await createClient();

  const canPosts = hasPermission(user.profile, 'event.view');
  const canCreate = hasPermission(user.profile, 'announcement.create');
  const canDepartments = hasPermission(user.profile, 'department.view');
  const canStaff = hasPermission(user.profile, 'staff.view');

  const today = new Date().toISOString().slice(0, 10);

  const [postsResult, departmentsResult, eventsResult, staffResult, unreadResult] = await Promise.all([
    canPosts
      ? supabase
          .from('announcements')
          .select(
            `id, title, body, audience, department_id, published_at,
             department:departments!announcements_department_id_fkey(name, code),
             publisher:profiles!announcements_published_by_fkey(first_name, last_name, role)`,
          )
          .order('published_at', { ascending: false })
          .limit(6)
      : Promise.resolve({ data: [], error: null }),
    canDepartments
      ? supabase
          .from('departments')
          .select('id, name, code, department_members(count)')
          .eq('is_active', true)
          .order('name', { ascending: true })
          .limit(4)
      : Promise.resolve({ data: [], error: null }),
    canPosts
      ? supabase
          .from('events')
          .select('id, title, start_date, location, status')
          .gte('start_date', today)
          .in('status', ['published', 'ongoing'])
          .order('start_date', { ascending: true })
          .limit(3)
      : Promise.resolve({ data: [], error: null }),
    canStaff
      ? supabase
          .from('profiles')
          .select('id, first_name, last_name, role, position', { count: 'exact' })
          .eq('status', 'active')
          .order('last_name', { ascending: true })
          .limit(5)
      : Promise.resolve({ data: [], error: null, count: 0 }),
    supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('read_at', null),
  ]);

  const posts = (postsResult.data ?? []) as unknown as AnnouncementPost[];
  const postsError = postsResult.error?.message ?? null;
  const departments = (departmentsResult.data ?? []) as unknown as DepartmentGroup[];
  const upcomingEvents = (eventsResult.data ?? []) as unknown as UpcomingEvent[];
  const staff = (staffResult.data ?? []) as unknown as StaffPreview[];
  const activeStaffCount = canStaff ? (staffResult.count ?? 0) : 0;
  const unreadCount = unreadResult.count ?? 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <Users className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">RCA Connect</h1>
            <p className="text-sm text-muted-foreground">Connect • Collaborate • Grow Together</p>
          </div>
        </div>
        <ButtonLink href={canCreate ? '/announcements?new=1' : '/announcements'}>
          <Plus className="h-4 w-4" aria-hidden />
          {canCreate ? 'New Post' : 'Announcements'}
        </ButtonLink>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_320px_290px]">
        {/* Left + middle columns */}
        <div className="min-w-0 space-y-5 xl:col-span-2">
          {/* Category shortcuts */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {CATEGORIES.map((cat) => (
              <Link
                key={cat.label}
                href={cat.href}
                className={`flex items-center gap-3 rounded-2xl border border-border/60 p-3.5 transition-colors ${cat.cardClass}`}
              >
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${cat.iconClass}`}>
                  <cat.icon className="h-5 w-5" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{cat.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">{cat.caption}</span>
                </span>
              </Link>
            ))}
          </div>

          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
            {/* Feed column */}
            <div className="min-w-0 space-y-5">
              <Card id="connect-posts" className="scroll-mt-24">
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Megaphone className="h-5 w-5 text-primary" aria-hidden />
                    Latest Posts
                  </CardTitle>
                  {canPosts && (
                    <Link href="/announcements" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                      View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  )}
                </CardHeader>
                <CardContent>
                  {!canPosts ? (
                    <EmptyState
                      icon={<Megaphone className="h-8 w-8" />}
                      title="You do not have access to announcements"
                      description="Contact an administrator if you believe this is incorrect."
                    />
                  ) : postsError ? (
                    <EmptyState
                      icon={<Megaphone className="h-8 w-8" />}
                      title="Could not load latest posts"
                      description={postsError}
                    />
                  ) : posts.length === 0 ? (
                    <EmptyState
                      icon={<Megaphone className="h-8 w-8" />}
                      title="No posts yet"
                      description="Published announcements will appear here."
                      action={
                        canCreate ? (
                          <ButtonLink href="/announcements?new=1">
                            <Plus className="h-4 w-4" aria-hidden /> New announcement
                          </ButtonLink>
                        ) : undefined
                      }
                    />
                  ) : (
                    <ul className="divide-y divide-border">
                      {posts.map((post) => (
                        <li key={post.id} className="flex gap-3 py-4 first:pt-0 last:pb-0">
                          {post.publisher ? (
                            <Avatar seed={post.id} firstName={post.publisher.first_name} lastName={post.publisher.last_name} />
                          ) : (
                            <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold">
                              —
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold">
                                  {post.publisher ? formatFullName(post.publisher.first_name, post.publisher.last_name) : 'Unknown'}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {post.publisher
                                    ? `${ROLE_LABELS[post.publisher.role as SystemRole] ?? post.publisher.role} • ${formatRelativeTime(post.published_at)}`
                                    : formatRelativeTime(post.published_at)}
                                </p>
                              </div>
                              <Badge variant={post.audience === 'all' ? 'secondary' : 'info'} className="shrink-0">
                                {post.audience === 'all'
                                  ? ANNOUNCEMENT_AUDIENCE_LABELS[post.audience]
                                  : (post.department?.name ?? ANNOUNCEMENT_AUDIENCE_LABELS[post.audience])}
                              </Badge>
                            </div>
                            <p className="mt-1.5 font-medium">{post.title}</p>
                            <p className="mt-0.5 text-sm text-muted-foreground">{truncate(post.body, 180)}</p>
                            <div className="mt-2 flex items-center gap-4 text-xs text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                                {formatDate(post.published_at)}
                              </span>
                              <Link href="/announcements" className="flex items-center gap-1 font-medium text-primary hover:underline">
                                Read more <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                              </Link>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <MessageCircle className="h-4 w-4 text-primary" aria-hidden />
                    Popular Topics
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  {POPULAR_TOPICS.map((topic) => (
                    <Link
                      key={topic.label}
                      href={`/search?q=${encodeURIComponent(topic.label)}`}
                      className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${topic.chipClass}`}
                    >
                      {topic.label}
                    </Link>
                  ))}
                </CardContent>
              </Card>
            </div>

            {/* Middle column */}
            <div className="min-w-0 space-y-5">
              <Card id="connect-groups" className="scroll-mt-24">
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Users className="h-5 w-5 text-primary" aria-hidden />
                    RCA Groups
                  </CardTitle>
                  {canDepartments && (
                    <Link href="/departments" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                      View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  )}
                </CardHeader>
                <CardContent className="space-y-3">
                  {!canDepartments ? (
                    <p className="text-sm text-muted-foreground">You do not have access to department groups.</p>
                  ) : (
                    <>
                      <div className="flex items-center gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                          <Users className="h-5 w-5" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">RCA Staff General</p>
                          <p className="text-xs text-muted-foreground">{activeStaffCount} members</p>
                        </div>
                        <ButtonLink href="/staff" variant="outline" size="sm" className="shrink-0">
                          View
                        </ButtonLink>
                      </div>
                      {departments.map((dept) => (
                        <div key={dept.id} className="flex items-center gap-3">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                            <Building2 className="h-5 w-5" aria-hidden />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">{dept.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {dept.department_members[0]?.count ?? 0} members
                            </p>
                          </div>
                          <ButtonLink href={`/departments/${dept.id}`} variant="outline" size="sm" className="shrink-0">
                            View
                          </ButtonLink>
                        </div>
                      ))}
                    </>
                  )}
                </CardContent>
              </Card>

              <Card id="connect-links" className="scroll-mt-24">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <ArrowRight className="h-5 w-5 text-primary" aria-hidden />
                    Quick Links
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {QUICK_LINKS.map((link) => (
                    <Link
                      key={link.href}
                      href={link.href}
                      className="flex items-center gap-3 rounded-xl bg-secondary/60 px-3.5 py-2.5 text-sm font-medium transition-colors hover:bg-secondary"
                    >
                      <link.icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                      <span className="flex-1">{link.label}</span>
                      <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <CalendarDays className="h-5 w-5 text-primary" aria-hidden />
                    Upcoming Events
                  </CardTitle>
                  {canPosts && (
                    <Link href="/events" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                      View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  )}
                </CardHeader>
                <CardContent>
                  {!canPosts ? (
                    <p className="text-sm text-muted-foreground">You do not have access to events.</p>
                  ) : upcomingEvents.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No upcoming events scheduled.</p>
                  ) : (
                    <ul className="space-y-3">
                      {upcomingEvents.map((event) => {
                        const date = new Date(`${event.start_date}T00:00:00`);
                        const valid = !Number.isNaN(date.getTime());
                        return (
                          <li key={event.id} className="flex items-center gap-3">
                            <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-primary/10 text-primary">
                              <span className="text-sm font-bold leading-none">{valid ? date.getDate() : '—'}</span>
                              <span className="text-[10px] font-medium uppercase leading-tight">
                                {valid ? date.toLocaleString('en-GB', { month: 'short' }) : ''}
                              </span>
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold">{event.title}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                {formatDate(event.start_date)}
                                {event.location ? ` • ${event.location}` : ''}
                              </p>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </div>

        {/* Right rail */}
        <aside className="grid content-start gap-5 sm:grid-cols-2 xl:grid-cols-1">
          <Card id="connect-chat" className="scroll-mt-24">
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-lg">
                <MessageSquare className="h-5 w-5 text-primary" aria-hidden />
                RCA Chat
              </CardTitle>
              <Badge variant="success">Coming soon</Badge>
            </CardHeader>
            <CardContent>
              <div className="flex gap-6 border-b border-border text-sm">
                <span className="border-b-2 border-primary pb-2 font-semibold text-primary" aria-current="true">
                  General
                </span>
                <span className="pb-2 text-muted-foreground" aria-disabled="true">
                  Sports
                </span>
              </div>
              <p className="mt-4 text-sm text-muted-foreground">
                Direct messages, team groups and department channels are planned next (Phase
                C6), with the same permissions and audit model as the rest of RCA. Until then,
                official communication lives in{' '}
                <Link href="/announcements" className="font-medium text-primary hover:underline">
                  Announcements
                </Link>
                .
              </p>
              <div className="mt-4 flex gap-2">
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
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-lg">
                <Users className="h-5 w-5 text-primary" aria-hidden />
                Staff Directory
              </CardTitle>
              {canStaff && (
                <Link href="/staff" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                  View All <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              )}
            </CardHeader>
            <CardContent>
              {!canStaff ? (
                <p className="text-sm text-muted-foreground">You do not have access to the staff directory.</p>
              ) : staff.length === 0 ? (
                <p className="text-sm text-muted-foreground">No active staff to show.</p>
              ) : (
                <ul className="space-y-3">
                  {staff.map((person) => (
                    <li key={person.id} className="flex items-center gap-3">
                      <Avatar seed={person.id} firstName={person.first_name} lastName={person.last_name} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">
                          {formatFullName(person.first_name, person.last_name)}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {person.position ?? ROLE_LABELS[person.role as SystemRole] ?? person.role}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card className="border-success-border bg-success-bg sm:col-span-2 xl:col-span-1">
            <CardContent className="flex items-center gap-3 p-5">
              <CheckCircle2 className="h-8 w-8 shrink-0 text-success" aria-hidden />
              <div className="min-w-0">
                <p className="font-semibold text-success">RCA Connect is active!</p>
                <p className="text-sm text-muted-foreground">
                  {unreadCount === 0
                    ? "You're all caught up. Stay connected, stay informed."
                    : `You have ${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}. Stay connected, stay informed.`}
                </p>
                <Link href="/notifications" className="mt-1 inline-block text-sm font-medium text-success hover:underline">
                  Open notifications
                </Link>
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
