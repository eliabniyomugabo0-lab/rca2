import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/app-shell';
import { createClient } from '@/lib/supabase/server';
import { getSessionUser } from '@/lib/auth';
import { OPEN_TASK_STATUSES } from '@rca/shared';

/**
 * Authenticated application shell.
 *
 * The middleware already redirects unauthenticated requests; this second gate
 * protects against direct rendering if middleware configuration changes.
 */
export default async function AuthedLayout({ children }: { children: ReactNode }) {
  const sessionUser = await getSessionUser();

  if (!sessionUser) {
    // Distinguish "no session" from "session but no profile row": the
    // latter must NOT simply redirect to /login — the proxy would bounce
    // the still-signed-in browser back to /dashboard, looping forever.
    // Sign the orphan session out so /login can actually render.
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) redirect('/login');

    await supabase.auth.signOut();
    redirect('/login?reason=profile_missing');
  }

  if (sessionUser.profile.status !== 'active') redirect('/login?reason=account_inactive');

  const supabase = await createClient();
  const [{ count }, { count: totalNotificationCount }, { count: taskCount }, { data: pendingSteps }, { data: headedDepts }] =
    await Promise.all([
      supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', sessionUser.id)
        .is('read_at', null),
      supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', sessionUser.id),
      supabase
        .from('task_assignments')
        .select('tasks!inner(id)', { count: 'exact', head: true })
        .eq('profile_id', sessionUser.id)
        .in('tasks.status', [...OPEN_TASK_STATUSES]),
      supabase
        .from('document_steps')
        .select('assignee_kind, assignee_ref')
        .eq('status', 'pending')
        .limit(300),
      supabase.from('departments').select('id').eq('head_id', sessionUser.id),
    ]);

  const headedDeptIds = new Set(((headedDepts ?? []) as { id: string }[]).map((d) => d.id));
  const profile = sessionUser.profile;
  const docPendingCount = ((pendingSteps ?? []) as { assignee_kind: string; assignee_ref: string }[]).filter(
    (step) =>
      step.assignee_kind === 'user'
        ? step.assignee_ref === sessionUser.id
        : step.assignee_kind === 'role'
          ? step.assignee_ref === profile.role
          : step.assignee_ref === profile.department_id || headedDeptIds.has(step.assignee_ref),
  ).length;

  return (
    <AppShell
      profile={sessionUser.profile}
      permissions={sessionUser.profile.effective_permissions}
      unreadCount={count ?? 0}
      totalNotificationCount={totalNotificationCount ?? 0}
      taskCount={taskCount ?? 0}
      docPendingCount={docPendingCount}
    >
      {children}
    </AppShell>
  );
}
