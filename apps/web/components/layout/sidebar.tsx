'use client';

import {
  BarChart3,
  Bell,
  Briefcase,
  Building2,
  CalendarDays,
  ClipboardList,
  FileSignature,
  FileText,
  Landmark,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Package,
  ScrollText,
  Settings,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { RcaLogo } from '@/components/shared/rca-logo';
import { ROLE_LABELS, cn, getInitials, permissionGranted, type PermissionCode } from '@rca/shared';
import type { Profile, SystemRole } from '@rca/types';

interface NavEntry {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  permission?: PermissionCode;
  /** Visible when the user holds ANY of these (preferred over `permission`). */
  permissionAny?: PermissionCode[];
}

/**
 * Primary navigation in the approved 16-section order. Visibility is
 * permission-filtered here for UX; every destination enforces the same
 * checks server-side (pages/actions/RLS) — hiding is never the security
 * mechanism. Grants are data-driven via role_permissions.
 */
const NAVIGATION: NavEntry[] = [
  { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  { label: 'Staff Directory', href: '/staff', icon: Users, permission: 'staff.view' },
  { label: 'Departments', href: '/departments', icon: Building2, permission: 'department.view' },
  { label: 'Tasks & Activities', href: '/tasks', icon: ListChecks, permission: 'task.view' },
  { label: 'Documents', href: '/documents', icon: FileText, permission: 'documents.view' },
  {
    label: 'Approvals & Signatures',
    href: '/approvals',
    icon: FileSignature,
    permissionAny: ['documents.approve', 'documents.sign'],
  },
  { label: 'Vacancies & Recruitment', href: '/vacancies', icon: Briefcase, permission: 'department.view' },
  { label: 'Inventory', href: '/inventory', icon: Package, permission: 'inventory.view' },
  {
    label: 'Stock Requests',
    href: '/inventory/requests',
    icon: ClipboardList,
    permissionAny: ['inventory.request.create', 'inventory.approve', 'inventory.transaction'],
  },
  { label: 'Facilities & Maintenance', href: '/facilities', icon: Landmark, permission: 'facility.view' },
  { label: 'Events & Scheduling', href: '/events', icon: CalendarDays, permission: 'event.view' },
  { label: 'Notifications', href: '/notifications', icon: Bell },
  { label: 'Announcements', href: '/announcements', icon: Megaphone, permission: 'event.view' },
  { label: 'Communication Center', href: '/communication', icon: MessageCircle },
  { label: 'RCA Connect', href: '/connect', icon: MessagesSquare },
  { label: 'Reports & Analytics', href: '/reports', icon: BarChart3, permission: 'report.view' },
  { label: 'Settings & Permissions', href: '/settings', icon: Settings },
  { label: 'Audit Logs', href: '/settings/audit', icon: ScrollText, permission: 'audit.view' },
];

function NavSection({
  title,
  entries,
  permissions,
  pathname,
  unreadCount,
  totalNotificationCount,
  taskCount,
  docPendingCount,
}: {
  title?: string;
  entries: NavEntry[];
  permissions: PermissionCode[];
  pathname: string;
  unreadCount?: number;
  totalNotificationCount?: number;
  taskCount?: number;
  docPendingCount?: number;
}) {
  const visible = entries.filter(
    (entry) =>
      (!entry.permission || permissionGranted(permissions, entry.permission)) &&
      (!entry.permissionAny || entry.permissionAny.some((p) => permissionGranted(permissions, p))),
  );
  if (visible.length === 0) return null;

  return (
    <div className="space-y-1">
      {title && (
        <p className="px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wider text-primary-400">
          {title}
        </p>
      )}
      {visible.map((entry) => {
        const active = pathname === entry.href || pathname.startsWith(`${entry.href}/`);
        const Icon = entry.icon;
        return (
          <Link
            key={entry.href}
            href={entry.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-ring',
              active
                ? 'bg-primary-700 text-white'
                : 'text-primary-200 hover:bg-primary-800 hover:text-white',
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {entry.label}
            {entry.href === '/notifications' && unreadCount ? (
              <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            ) : entry.href === '/tasks' && taskCount ? (
              <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">
                {taskCount > 9 ? '9+' : taskCount}
              </span>
            ) : entry.href === '/documents' && docPendingCount ? (
              <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">
                {docPendingCount > 9 ? '9+' : docPendingCount}
              </span>
            ) : entry.href === '/approvals' && docPendingCount ? (
              <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">
                {docPendingCount > 9 ? '9+' : docPendingCount}
              </span>
            ) : entry.href === '/communication' && totalNotificationCount ? (
              <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">
                {totalNotificationCount > 99 ? '99+' : totalNotificationCount}
              </span>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}

/** Primary navigation. Filtered by the signed-in user's role permissions. */
export function SidebarNav({
  profile,
  permissions,
  onNavigate,
  unreadCount,
  totalNotificationCount,
  taskCount,
  docPendingCount,
}: {
  profile: Profile;
  permissions: PermissionCode[];
  onNavigate?: () => void;
  unreadCount?: number;
  totalNotificationCount?: number;
  taskCount?: number;
  docPendingCount?: number;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const role = profile.role as SystemRole;

  const signOut = async () => {
    setSigningOut(true);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace('/login');
    router.refresh();
  };

  return (
    <nav className="flex h-full flex-col" aria-label="Main navigation">
      <div className="flex flex-col items-center px-4 pb-2 pt-6 text-center">
        <RcaLogo tone="onDark" stacked />
        <p className="mt-2 text-sm font-semibold text-white">Rwanda Cricket</p>
        <p className="text-xs text-primary-300">Association</p>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-4" onClick={onNavigate}>
        <NavSection entries={NAVIGATION} permissions={permissions} pathname={pathname} unreadCount={unreadCount} totalNotificationCount={totalNotificationCount} taskCount={taskCount} docPendingCount={docPendingCount} />
      </div>

      <div className="border-t border-primary-800 px-4 py-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cricket-600 text-xs font-bold text-white">
            {getInitials(profile.first_name, profile.last_name)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">
              {profile.first_name} {profile.last_name}
            </p>
            <p className="truncate text-xs text-primary-300" title={profile.email}>
              {ROLE_LABELS[role]}
            </p>
          </div>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-cricket-300">
            <span className="h-2 w-2 rounded-full bg-cricket-400" aria-hidden />
            Online
          </span>
        </div>
        <button
          type="button"
          onClick={() => void signOut()}
          disabled={signingOut}
          className="focus-ring mt-4 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-primary-200 transition-colors hover:bg-primary-900 hover:text-white disabled:opacity-50"
        >
          <LogOut className="h-4 w-4 shrink-0" aria-hidden />
          {signingOut ? 'Signing out…' : 'Logout'}
        </button>
        <p className="mt-4 text-center text-[11px] italic leading-snug text-primary-400">
          “Together for a stronger cricket in Rwanda”
        </p>
      </div>
    </nav>
  );
}
