import {
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  ScrollText,
  Search,
  Settings as SettingsIcon,
  Signature,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  Users,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { hasPermission, requireUser } from '@/lib/auth';
import { hasServiceRoleKey } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import {
  EMPLOYEE_STATUS_LABELS,
  ROLE_LABELS,
  USER_STATUS_LABELS,
  cn,
  formatDate,
  formatDateTime,
  formatFullName,
  formatNumber,
} from '@rca/shared';
import { SYSTEM_ROLES, USER_STATUSES, type SystemRole, type UserStatus } from '@rca/types';
import { ChangePasswordForm } from './change-password-form';
import { AppearanceSettings } from './appearance-settings';
import { RolesTable, type PermissionRow, type RolePermissionsRow } from './roles-table';

export const metadata = { title: 'Settings' };

type SettingsTab = 'profile' | 'security' | 'roles';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'profile', label: 'Profile' },
  { id: 'security', label: 'Security' },
  { id: 'roles', label: 'Roles & permissions' },
];

const ROLE_SHORT_LABELS: Record<SystemRole, string> = {
  super_admin: 'Admin',
  association_management: 'Manager',
  operations_manager: 'Ops Mgr',
  department_head: 'Dept Head',
  staff: 'Staff',
  external_user: 'Viewer',
};

const USERS_PAGE_SIZE = 5;

/** Read-only identity fact — settings never edits the profile in place. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm text-foreground">{children}</dd>
    </div>
  );
}

const humanize = (value: string) =>
  value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Settings shell.
 *
 * The sidebar only exposes this route to holders of `settings.manage`, but the
 * page itself is deliberately open to every active member: the profile and
 * security tabs are self-service. Only the roles tab is permission-gated.
 *
 * On top of the preserved tabbed sections, administrators get the template
 * hub: exact tiles (users/roles/permissions/audit entries), a read-only
 * role summary, the permission matrix derived from live role_permissions,
 * user management over real profiles (linking into the staff directory),
 * security/configuration link rails to pages that actually exist, recent
 * audit activity, and a configuration status card driven by whether the
 * service-role key is set. There is no role creation, 2FA, session list,
 * email-template, backup or retention UI in this system, so those template
 * rows are omitted rather than linked to dead ends. Roles are seeded by
 * migrations; editing grants happens in the preserved Roles & permissions tab.
 */
export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; uq?: string; urole?: string; ustatus?: string; upage?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;

  const canManageRoles = hasPermission(user.profile, 'user.roles.manage');
  const canEditProfile = hasPermission(user.profile, 'staff.view');
  const canViewAudit = hasPermission(user.profile, 'audit.view');
  const canCreateStaff = hasPermission(user.profile, 'staff.create');

  const requested = params.tab;
  const tab: SettingsTab =
    requested === 'security' || requested === 'roles' ? requested : 'profile';

  const profile = user.profile;

  let department: { name: string; code: string } | null = null;
  let roles: RolePermissionsRow[] = [];
  let permissions: PermissionRow[] = [];
  let rolesError: string | null = null;

  const supabase = await createClient();

  if (profile.department_id) {
    const { data } = await supabase
      .from('departments')
      .select('name, code')
      .eq('id', profile.department_id)
      .maybeSingle();
    department = (data ?? null) as { name: string; code: string } | null;
  }

  if (canManageRoles) {
    const [{ data, error }, { data: permissionData, error: permissionError }] = await Promise.all([
      supabase
        .from('roles')
        .select(
          `id, name, display_name, description,
           role_permissions(permission:permissions(id, code, module, description))`,
        )
        .order('name'),
      supabase
        .from('permissions')
        .select('id, code, module, description')
        .order('module')
        .order('code'),
    ]);
    if (error) rolesError = error.message;
    if (!rolesError && permissionError) rolesError = permissionError.message;
    roles = ((data ?? []) as unknown as RolePermissionsRow[])
      .slice()
      .sort((a, b) => SYSTEM_ROLES.indexOf(a.name) - SYSTEM_ROLES.indexOf(b.name));
    permissions = (permissionData ?? []) as PermissionRow[];
  }

  // --- Hub data (administrators only) ---
  const head = { count: 'exact' as const, head: true };
  const usersQuery = (params.uq ?? '').trim().slice(0, 120);
  const usersRole = SYSTEM_ROLES.find((r) => r === params.urole) ?? '';
  const usersStatus = USER_STATUSES.find((s) => s === params.ustatus) ?? '';
  const usersPage = Math.max(1, Number.parseInt(params.upage ?? '1', 10) || 1);

  let hubUsers: { id: string; first_name: string; last_name: string; email: string; role: SystemRole; status: UserStatus }[] = [];
  let hubUsersTotal = 0;
  let roleUserCounts = new Map<SystemRole, number>();
  let profilesTotal = 0;
  let profilesActive = 0;
  let auditTotal = 0;
  let recentAudit: { id: string; action: string; table_name: string | null; created_at: string; actorName: string | null }[] = [];

  if (canManageRoles) {
    const [totalProfiles, activeProfiles, auditCount, { data: roleRows }, { data: auditRows }] = await Promise.all([
      supabase.from('profiles').select('id', { ...head, count: 'exact' }),
      supabase.from('profiles').select('id', { ...head, count: 'exact' }).eq('status', 'active'),
      supabase.from('audit_logs').select('id', { ...head, count: 'exact' }),
      supabase.from('profiles').select('role').limit(500),
      canViewAudit
        ? supabase
            .from('audit_logs')
            .select(
              `id, action, table_name, created_at,
               actor:profiles!audit_logs_user_id_fkey(first_name, last_name)`,
            )
            .order('created_at', { ascending: false })
            .limit(5)
        : Promise.resolve({ data: [] as unknown[] }),
    ]);
    profilesTotal = totalProfiles.count ?? 0;
    profilesActive = activeProfiles.count ?? 0;
    auditTotal = auditCount.count ?? 0;
    for (const row of (roleRows ?? []) as { role: SystemRole }[]) {
      roleUserCounts.set(row.role, (roleUserCounts.get(row.role) ?? 0) + 1);
    }
    recentAudit = ((auditRows ?? []) as unknown as {
      id: string;
      action: string;
      table_name: string | null;
      created_at: string;
      actor: { first_name: string; last_name: string } | null;
    }[]).map((row) => ({
      id: row.id,
      action: row.action,
      table_name: row.table_name,
      created_at: row.created_at,
      actorName: row.actor ? formatFullName(row.actor.first_name, row.actor.last_name) : null,
    }));

    let usersQ = supabase
      .from('profiles')
      .select('id, first_name, last_name, email, role, status', { count: 'exact' });
    if (usersRole) usersQ = usersQ.eq('role', usersRole);
    if (usersStatus) usersQ = usersQ.eq('status', usersStatus);
    if (usersQuery) {
      const pattern = `%${usersQuery.replace(/[%_,().]/g, ' ')}%`;
      usersQ = usersQ.or(
        `first_name.ilike.${pattern},last_name.ilike.${pattern},email.ilike.${pattern}`,
      );
    }
    const { data: userRows, count: userCount } = await usersQ
      .order('last_name', { ascending: true })
      .range((usersPage - 1) * USERS_PAGE_SIZE, usersPage * USERS_PAGE_SIZE - 1);
    hubUsers = (userRows ?? []) as typeof hubUsers;
    hubUsersTotal = userCount ?? 0;
  }
  const hubUsersTotalPages = Math.max(1, Math.ceil(hubUsersTotal / USERS_PAGE_SIZE));
  const safeUsersPage = Math.min(usersPage, hubUsersTotalPages);

  const usersHref = (overrides: { page?: number }) => {
    const sp = new URLSearchParams();
    sp.set('tab', tab);
    if (usersQuery) sp.set('uq', usersQuery);
    if (usersRole) sp.set('urole', usersRole);
    if (usersStatus) sp.set('ustatus', usersStatus);
    const p = overrides.page ?? usersPage;
    if (p > 1) sp.set('upage', String(p));
    return `/settings?${sp.toString()}`;
  };

  const moduleNames = [...new Set(permissions.map((p) => p.module))].sort();
  const roleHasModule = (role: RolePermissionsRow, module: string) =>
    role.role_permissions.some((row) => row.permission?.module === module);

  const serviceRoleConfigured = hasServiceRoleKey();
  const latestAuditAt = recentAudit[0]?.created_at ?? null;

  const stats = [
    { label: 'Total Users', value: profilesTotal, sub: `${profilesActive} active`, icon: Users, cardClass: 'bg-blue-50 dark:bg-blue-500/10', iconClass: 'bg-blue-600 text-white' },
    { label: 'Roles', value: roles.length, sub: 'System roles', icon: ShieldCheck, cardClass: 'bg-emerald-50 dark:bg-emerald-500/10', iconClass: 'bg-emerald-600 text-white' },
    { label: 'Permissions', value: permissions.length, sub: `${moduleNames.length} modules`, icon: Lock, cardClass: 'bg-violet-50 dark:bg-violet-500/10', iconClass: 'bg-violet-600 text-white' },
    { label: 'Audit Logs', value: auditTotal, sub: 'Entries recorded', icon: FileText, cardClass: 'bg-amber-50 dark:bg-amber-500/10', iconClass: 'bg-amber-500 text-white' },
  ];

  const securityLinks = [
    { label: 'Authentication Settings', href: '/settings?tab=security', icon: ShieldCheck },
    { label: 'Password Policy', href: '/settings?tab=security', icon: KeyRound },
    { label: 'Audit Logs', href: '/settings/audit', icon: ScrollText },
  ];
  const configLinks = [
    { label: 'General Settings', href: '/settings?tab=profile', icon: SettingsIcon },
    { label: 'Notification Settings', href: '/settings/notifications', icon: Bell },
    { label: 'My signature', href: '/settings/signatures', icon: Signature },
    { label: 'Appearance', href: '/settings?tab=profile', icon: Eye },
    { label: 'Audit Logs', href: '/settings/audit', icon: FileText },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <SettingsIcon className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Settings &amp; Permissions</h1>
            <p className="text-sm text-muted-foreground">Manage system settings, roles, permissions and security</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink href="/settings/signatures" variant="outline">
            <Signature className="h-4 w-4" aria-hidden />
            My signature
          </ButtonLink>
          <ButtonLink href="#settings-sections" variant="outline">
            <SettingsIcon className="h-4 w-4" aria-hidden />
            System Settings
          </ButtonLink>
        </div>
      </div>

      {canManageRoles && (
        <>
          {/* Stat tiles */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {stats.map((stat) => (
              <Card key={stat.label} className={stat.cardClass}>
                <CardContent className="flex items-center gap-4 p-5">
                  <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${stat.iconClass}`}>
                    <stat.icon className="h-6 w-6" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{stat.label}</p>
                    <p className="text-3xl font-bold leading-tight tabular-nums">{formatNumber(stat.value)}</p>
                    <p className="truncate text-xs text-muted-foreground">{stat.sub}</p>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Roles + permission matrix */}
          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-primary" aria-hidden />
                  Role Management
                </CardTitle>
                <span className="text-xs text-muted-foreground">Seeded by migrations · edit grants in Roles &amp; permissions below</span>
              </CardHeader>
              <CardContent className="p-0">
                {rolesError ? (
                  <div className="p-6">
                    <EmptyState title="Could not load roles" description={rolesError} />
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">#</TableHead>
                          <TableHead>Role Name</TableHead>
                          <TableHead>Description</TableHead>
                          <TableHead>Users</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {roles.map((role, idx) => (
                          <TableRow key={role.id}>
                            <TableCell className="text-muted-foreground">{idx + 1}</TableCell>
                            <TableCell className="font-medium">{role.display_name}</TableCell>
                            <TableCell className="max-w-56 truncate text-muted-foreground">{role.description ?? '—'}</TableCell>
                            <TableCell>
                              <Link href="/staff" className="focus-ring inline-flex rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-blue-800 hover:bg-blue-200 dark:bg-blue-500/20 dark:text-blue-300">
                                {roleUserCounts.get(role.name) ?? 0}
                              </Link>
                            </TableCell>
                            <TableCell>
                              <Badge variant="success">Active</Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <ButtonLink href="/settings?tab=roles" variant="outline" size="sm">
                                <Pencil className="h-3.5 w-3.5" aria-hidden />
                                Manage
                              </ButtonLink>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
                <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
                  Showing 1–{roles.length} of {roles.length} roles
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
                  Permission Matrix
                </CardTitle>
                <CardDescription>Any grant in the module, per role (live from role_permissions)</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Module</TableHead>
                        {roles.map((role) => (
                          <TableHead key={role.id} className="text-center text-[11px]">
                            {ROLE_SHORT_LABELS[role.name]}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {moduleNames.map((module) => (
                        <TableRow key={module}>
                          <TableCell className="font-medium">{humanize(module)}</TableCell>
                          {roles.map((role) => (
                            <TableCell key={role.id} className="text-center">
                              {roleHasModule(role, module) ? (
                                <CheckCircle2 className="mx-auto h-5 w-5 text-emerald-600" aria-label={`${ROLE_SHORT_LABELS[role.name]} has ${module} access`} />
                              ) : (
                                <span aria-label={`${ROLE_SHORT_LABELS[role.name]} has no ${module} access`} className="text-base font-bold text-rose-500">×</span>
                              )}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Users + security/config rails */}
          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-primary" aria-hidden />
                  User Management
                </CardTitle>
                {canCreateStaff && (
                  <ButtonLink href="/staff?new=1" size="sm">
                    <Plus className="h-4 w-4" aria-hidden />
                    Add User
                  </ButtonLink>
                )}
              </CardHeader>
              <CardContent className="space-y-3 p-0 px-4 pb-4">
                <form method="get" action="/settings" className="flex flex-wrap items-center gap-2 pt-1">
                  <input type="hidden" name="tab" value={tab} />
                  <label className="flex min-w-44 flex-1 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-sm sm:max-w-64">
                    <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <input
                      type="search"
                      name="uq"
                      defaultValue={usersQuery}
                      placeholder="Search users…"
                      aria-label="Search users"
                      className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
                    />
                  </label>
                  <select name="urole" defaultValue={usersRole} aria-label="Filter by role" className="rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus-ring">
                    <option value="">All Roles</option>
                    {SYSTEM_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                  <select name="ustatus" defaultValue={usersStatus} aria-label="Filter by status" className="rounded-lg border border-border bg-background px-2.5 py-2 text-sm outline-none focus-ring">
                    <option value="">All Status</option>
                    {USER_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {USER_STATUS_LABELS[s]}
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary-700">
                    Apply
                  </button>
                </form>

                {hubUsers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No users match these filters.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">#</TableHead>
                          <TableHead>Full Name</TableHead>
                          <TableHead>Email</TableHead>
                          <TableHead>Role</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {hubUsers.map((person, idx) => (
                          <TableRow key={person.id}>
                            <TableCell className="text-muted-foreground">{(safeUsersPage - 1) * USERS_PAGE_SIZE + idx + 1}</TableCell>
                            <TableCell className="font-medium">{formatFullName(person.first_name, person.last_name)}</TableCell>
                            <TableCell className="text-muted-foreground">{person.email}</TableCell>
                            <TableCell>
                              <Badge variant={person.role === 'super_admin' ? 'info' : person.role === 'external_user' ? 'outline' : 'secondary'}>
                                {ROLE_LABELS[person.role]}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <span className="flex items-center gap-1.5 text-sm">
                                <span aria-hidden className={`h-2 w-2 rounded-full ${person.status === 'active' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                                {USER_STATUS_LABELS[person.status]}
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              <Link
                                href={`/staff/${person.id}`}
                                aria-label={`View ${formatFullName(person.first_name, person.last_name)}`}
                                title="View user in staff directory"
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

                <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
                  <p>
                    Showing {hubUsersTotal === 0 ? 0 : (safeUsersPage - 1) * USERS_PAGE_SIZE + 1}–
                    {Math.min(safeUsersPage * USERS_PAGE_SIZE, hubUsersTotal)} of {hubUsersTotal} users
                  </p>
                  <div className="flex items-center gap-1.5">
                    {safeUsersPage > 1 ? (
                      <Link href={usersHref({ page: safeUsersPage - 1 })} aria-label="Previous page" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                        <ChevronLeft className="h-4 w-4" aria-hidden />
                      </Link>
                    ) : (
                      <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg border border-border opacity-40">
                        <ChevronLeft className="h-4 w-4" />
                      </span>
                    )}
                    {Array.from({ length: hubUsersTotalPages }, (_, i) => i + 1).map((p) => (
                      <Link
                        key={p}
                        href={usersHref({ page: p })}
                        aria-current={p === safeUsersPage ? 'page' : undefined}
                        className={
                          p === safeUsersPage
                            ? 'flex h-8 w-8 items-center justify-center rounded-lg bg-primary font-semibold text-primary-foreground'
                            : 'flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted'
                        }
                      >
                        {p}
                      </Link>
                    ))}
                    {safeUsersPage < hubUsersTotalPages ? (
                      <Link href={usersHref({ page: safeUsersPage + 1 })} aria-label="Next page" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted">
                        <ChevronRight className="h-4 w-4" aria-hidden />
                      </Link>
                    ) : (
                      <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg border border-border opacity-40">
                        <ChevronRight className="h-4 w-4" />
                      </span>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            <div className="space-y-5">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Lock className="h-4 w-4 text-primary" aria-hidden />
                    Security Settings
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 p-2">
                  {securityLinks.map((row) => (
                    <Link
                      key={row.label}
                      href={row.href}
                      className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors hover:bg-muted"
                    >
                      <row.icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                      <span className="flex-1">{row.label}</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Wrench className="h-4 w-4 text-primary" aria-hidden />
                    System Configuration
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 p-2">
                  {configLinks.map((row) => (
                    <Link
                      key={row.label}
                      href={row.href}
                      className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors hover:bg-muted"
                    >
                      <row.icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                      <span className="flex-1">{row.label}</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  ))}
                </CardContent>
              </Card>
            </div>
          </div>

          {/* Recent activity + configuration status */}
          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
            {canViewAudit && (
              <Card>
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2">
                    <ScrollText className="h-4 w-4 text-primary" aria-hidden />
                    Recent Activity
                  </CardTitle>
                  <Link href="/settings/audit" className="flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                    View all <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </CardHeader>
                <CardContent className="p-0">
                  {recentAudit.length === 0 ? (
                    <p className="p-5 text-sm text-muted-foreground">No audit activity recorded yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Time</TableHead>
                            <TableHead>User</TableHead>
                            <TableHead>Action</TableHead>
                            <TableHead>Details</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {recentAudit.map((entry) => (
                            <TableRow key={entry.id}>
                              <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(entry.created_at)}</TableCell>
                              <TableCell className="font-medium">{entry.actorName ?? 'System'}</TableCell>
                              <TableCell>{humanize(entry.action)}</TableCell>
                              <TableCell className="text-muted-foreground">{entry.table_name ? humanize(entry.table_name) : '—'}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <Card className={serviceRoleConfigured ? 'border-success-border bg-success-bg' : 'border-warning-border bg-warning-bg'}>
              <CardContent className="flex items-start gap-3 p-5">
                {serviceRoleConfigured ? (
                  <ShieldCheck className="h-9 w-9 shrink-0 text-success" aria-hidden />
                ) : (
                  <TriangleAlert className="h-9 w-9 shrink-0 text-warning" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p className={`font-semibold ${serviceRoleConfigured ? 'text-success' : 'text-warning'}`}>
                    {serviceRoleConfigured ? 'System is secure and properly configured' : 'Admin configuration incomplete'}
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {serviceRoleConfigured
                      ? `Service-role key configured${latestAuditAt ? ` · Latest audit entry ${formatDateTime(latestAuditAt)}` : ''}`
                      : 'SUPABASE_SERVICE_ROLE_KEY is not set in apps/web/.env.local — admin operations (staff accounts, document workflows) are unavailable until it is.'}
                  </p>
                  <ButtonLink href="/settings/audit" variant="outline" size="sm" className="mt-3 bg-background">
                    View Audit Logs
                  </ButtonLink>
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}

      {/* Preserved tabbed sections */}
      <div id="settings-sections" className="scroll-mt-24 space-y-6">
      <div className="flex flex-wrap gap-1 border-b border-border" role="tablist">
        {TABS.filter((item) => item.id !== 'roles' || canManageRoles).map((item) => (
          <Link
            key={item.id}
            href={`/settings?tab=${item.id}`}
            role="tab"
            aria-selected={tab === item.id}
            aria-current={tab === item.id ? 'page' : undefined}
            className={cn(
              'focus-ring rounded-t-md px-4 py-2 text-sm font-medium transition-colors',
              tab === item.id
                ? 'border-b-2 border-primary text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {item.label}
          </Link>
        ))}
      </div>

      {tab === 'profile' && (
        <>
          <AppearanceSettings />
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Profile</CardTitle>
              <CardDescription>Identity details held in the staff directory</CardDescription>
            </div>
            {canEditProfile && (
              <Link href={`/staff/${profile.id}`}>
                <Button variant="outline" size="sm">
                  <Pencil className="h-4 w-4" aria-hidden />
                  Edit profile
                </Button>
              </Link>
            )}
          </CardHeader>
          <CardContent>
            <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              <Fact label="Full name">{formatFullName(profile.first_name, profile.last_name)}</Fact>
              <Fact label="Email address">{profile.email}</Fact>
              <Fact label="Phone">{profile.phone ?? '—'}</Fact>
              <Fact label="Position">{profile.position ?? '—'}</Fact>
              <Fact label="Employee number">{profile.employee_number ?? '—'}</Fact>
              <Fact label="Role">
                <Badge variant="secondary">{ROLE_LABELS[profile.role]}</Badge>
              </Fact>
              <Fact label="Department">
                {department ? `${department.name} (${department.code})` : '—'}
              </Fact>
              <Fact label="Account status">
                <Badge variant={profile.status === 'active' ? 'success' : 'outline'}>
                  {USER_STATUS_LABELS[profile.status]}
                </Badge>
              </Fact>
              <Fact label="Employment status">
                <Badge variant={profile.employee_status === 'active' ? 'success' : 'warning'}>
                  {EMPLOYEE_STATUS_LABELS[profile.employee_status]}
                </Badge>
              </Fact>
              <Fact label="Joined">{formatDate(profile.hire_date ?? profile.created_at)}</Fact>
              <Fact label="Last seen">
                {profile.last_seen_at ? formatDate(profile.last_seen_at) : '—'}
              </Fact>
            </dl>

            {!canEditProfile && (
              <p className="mt-5 border-t border-border pt-4 text-sm text-muted-foreground">
                Contact an administrator to change your personal details.
              </p>
            )}
          </CardContent>
        </Card>
        </>
      )}

      {tab === 'security' && (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Change password</CardTitle>
            <CardDescription>
              Choose a secret you do not use anywhere else. Changing it signs your other
              sessions out.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ChangePasswordForm email={profile.email} />
          </CardContent>
        </Card>
      )}

      {tab === 'roles' &&
        (!canManageRoles ? (
          <EmptyState
            title="You do not have access to the role catalogue"
            description="Only administrators can review role permissions."
          />
        ) : rolesError ? (
          <EmptyState title="Could not load roles" description={rolesError} />
        ) : (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
              Permission codes are seeded by the database migrations; Row Level Security is the
              authoritative enforcement point.
            </p>
            <RolesTable roles={roles} permissions={permissions} />
          </div>
        ))}
      </div>
    </div>
  );
}
