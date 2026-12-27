'use client';

import { X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@rca/shared';
import type { PermissionCode } from '@rca/shared';
import { SidebarNav } from './sidebar';
import { Topbar } from './topbar';
import { NotificationRealtimeListener } from './notification-realtime-listener';
import { RealtimeRefreshListener } from './realtime-refresh-listener';
import type { Profile } from '@rca/types';

/**
 * Application shell: fixed sidebar on large screens, drawer on small screens.
 * Mobile responsiveness is a requirement (spec §8), so the drawer is the
 * primary navigation below `lg`.
 */
export function AppShell({
  profile,
  unreadCount,
  totalNotificationCount,
  taskCount,
  docPendingCount,
  permissions,
  children,
}: {
  profile: Profile;
  unreadCount: number;
  totalNotificationCount?: number;
  taskCount?: number;
  docPendingCount?: number;
  permissions: PermissionCode[];
  children: ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();

  // Close the drawer whenever the route changes.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  // Lock body scroll while the drawer is open.
  useEffect(() => {
    document.body.style.overflow = drawerOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [drawerOpen]);

  return (
    <div className="min-h-screen bg-surface-raised">
      <NotificationRealtimeListener userId={profile.id} />
      <RealtimeRefreshListener />
      {/* Desktop sidebar (collapsible via the top-bar hamburger) */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 hidden bg-primary-950 transition-all duration-300 lg:block',
          collapsed ? 'invisible w-0 overflow-hidden' : 'w-64',
        )}
        aria-hidden={collapsed || undefined}
      >
        <SidebarNav profile={profile} permissions={permissions} unreadCount={unreadCount} totalNotificationCount={totalNotificationCount} taskCount={taskCount} docPendingCount={docPendingCount} />
      </aside>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-grey-950/50"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute inset-y-0 left-0 w-64 bg-primary-950 shadow-xl">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-2 top-4 rounded-md p-1 text-primary-300 hover:text-white focus-ring"
            >
              <X className="h-5 w-5" />
            </button>
            <SidebarNav profile={profile} permissions={permissions} onNavigate={() => setDrawerOpen(false)} unreadCount={unreadCount} totalNotificationCount={totalNotificationCount} taskCount={taskCount} docPendingCount={docPendingCount} />
          </div>
        </div>
      )}

      <div className={cn('transition-[padding] duration-300', collapsed ? 'lg:pl-0' : 'lg:pl-64')}>
        <Topbar
          profile={profile}
          unreadCount={unreadCount}
          onOpenMenu={() => setDrawerOpen(true)}
          onToggleSidebar={() => setCollapsed((value) => !value)}
        />

        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
