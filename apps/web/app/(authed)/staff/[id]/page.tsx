import { notFound } from 'next/navigation';
import { Mail, Phone, CalendarDays, Hash, Pencil, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { EmployeeStatusBadge, UserStatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { ROLE_LABELS, formatDate, formatFullName, formatRelativeTime, getInitials } from '@rca/shared';
import type {
  Department,
  Profile,
  StaffCorrectionRequest,
  StaffDocument,
  StaffEducation,
  StaffEmergencyContact,
  StaffEmploymentHistory,
  StaffExperience,
} from '@rca/types';
import { StaffEditPanel } from './staff-edit-panel';
import { PasswordResetForm } from './password-reset-form';
import { EducationSection, EmergencySection, ExperienceSection } from './profile-extras';
import { CorrectionRequestForm, CorrectionReviewItem, DocumentsSection } from './profile-documents';

export const metadata = { title: 'Staff profile' };

export default async function StaffDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const viewer = await requireUser();

  const canView = hasPermission(viewer.profile, 'staff.view');
  if (!canView) {
    return (
      <div className="space-y-6">
        <PageHeader title="Staff profile" breadcrumb={[{ label: 'Staff', href: '/staff' }]} />
        <EmptyState title="You do not have access to the staff directory" />
      </div>
    );
  }

  const supabase = await createClient();

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', id)
    .maybeSingle<Profile>();

  if (!profile) notFound();

  const canConfidential = hasPermission(viewer.profile, 'staff.confidential.view');
  const canViewSensitive = viewer.id === profile.id || canConfidential;
  const canDocumentsManage = hasPermission(viewer.profile, 'staff.documents.manage');
  const canDocumentsVerify =
    hasPermission(viewer.profile, 'staff.documents.verify') || canDocumentsManage;
  const canReviewCorrections = hasPermission(viewer.profile, 'staff.corrections.review');
  const viewerCanEdit = hasPermission(viewer.profile, 'staff.update');

  const [
    { data: department },
    { data: memberships },
    { data: departments },
    { data: taskRows },
    { data: educationRows },
    { data: experienceRows },
    { data: documentRows },
    { data: emergencyRows },
    { data: historyRows },
    { data: correctionRows },
    { data: allDepartments },
    { data: supervisorRows },
    { data: issuedDocs },
  ] = await Promise.all([
    profile.department_id
      ? supabase.from('departments').select('id, name, code').eq('id', profile.department_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from('department_members')
      .select('id, title, joined_at, department:departments(id, name, code)')
      .eq('profile_id', profile.id)
      .order('joined_at', { ascending: false }),
    hasPermission(viewer.profile, 'department.manage')
      ? supabase.from('departments').select('id, name').eq('is_active', true).order('name')
      : Promise.resolve({ data: [] }),
    supabase
      .from('task_assignments')
      .select('task:tasks!inner(id, reference, title, status, due_date)')
      .eq('profile_id', profile.id)
      .order('assigned_at', { ascending: false })
      .limit(10),
    supabase
      .from('staff_education')
      .select('*')
      .eq('profile_id', profile.id)
      .order('end_year', { ascending: false, nullsFirst: false })
      .order('start_year', { ascending: false, nullsFirst: false }),
    supabase
      .from('staff_experience')
      .select('*')
      .eq('profile_id', profile.id)
      .order('start_date', { ascending: false }),
    (canDocumentsManage || canDocumentsVerify || viewer.id === profile.id)
      ? supabase
          .from('staff_documents')
          .select('*')
          .eq('profile_id', profile.id)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [] as StaffDocument[] }),
    canViewSensitive
      ? supabase
          .from('staff_emergency_contacts')
          .select('*')
          .eq('profile_id', profile.id)
          .order('is_primary', { ascending: false })
      : Promise.resolve({ data: [] as StaffEmergencyContact[] }),
    supabase
      .from('staff_employment_history')
      .select('*')
      .eq('profile_id', profile.id)
      .order('effective_date', { ascending: false }),
    supabase
      .from('staff_correction_requests')
      .select('*')
      .eq('profile_id', profile.id)
      .order('created_at', { ascending: false }),
    supabase.from('departments').select('id, name').order('name'),
    viewerCanEdit
      ? supabase
          .from('profiles')
          .select('id, first_name, last_name')
          .eq('status', 'active')
          .order('last_name', { ascending: true })
          .limit(500)
      : Promise.resolve({ data: [] }),
    supabase
      .from('documents')
      .select('id, reference_number, title, status, issued_at, category:document_categories(display_name)')
      .eq('profile_id', profile.id)
      .order('issued_at', { ascending: false, nullsFirst: false })
      .limit(10),
  ]);

  const canAuditView = hasPermission(viewer.profile, 'audit.view');
  const { data: auditRows } = canAuditView
    ? await supabase
        .from('audit_logs')
        .select(
          `id, action, table_name, created_at,
           actor:profiles!audit_logs_user_id_fkey(id, first_name, last_name)`,
        )
        .eq('record_id', profile.id)
        .order('created_at', { ascending: false })
        .limit(10)
    : { data: null };
  const profileActivity = (auditRows ?? []) as unknown as {
    id: string;
    action: string;
    table_name: string;
    created_at: string;
    actor: { id: string; first_name: string; last_name: string } | null;
  }[];

  const canEdit = hasPermission(viewer.profile, 'staff.update');
  const canManageRoles = hasPermission(viewer.profile, 'user.roles.manage');
  const canDeactivate = hasPermission(viewer.profile, 'staff.deactivate');
  const isSelf = viewer.id === profile.id;

  const assignedTasks = (taskRows ?? [])
    .map((row) => (row as { task: unknown }).task)
    .filter(Boolean) as { id: string; reference: string; title: string; status: string; due_date: string | null }[];

  const education = (educationRows ?? []) as StaffEducation[];
  const experience = (experienceRows ?? []) as StaffExperience[];
  const documents = (documentRows ?? []) as StaffDocument[];
  const emergencyContacts = (emergencyRows ?? []) as StaffEmergencyContact[];
  const history = (historyRows ?? []) as StaffEmploymentHistory[];
  const corrections = (correctionRows ?? []) as StaffCorrectionRequest[];
  const deptNameById = new Map((allDepartments ?? []).map((d) => [d.id, d.name] as const));
  const supervisorOptions = ((supervisorRows ?? []) as { id: string; first_name: string; last_name: string }[]).map(
    (p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}` }),
  );
  const supervisorName = profile.supervisor_id
    ? (supervisorOptions.find((s) => s.id === profile.supervisor_id)?.name ?? null)
    : null;
  const issuedDocuments = (issuedDocs ?? []) as unknown as {
    id: string;
    reference_number: string | null;
    title: string;
    status: string;
    issued_at: string | null;
    category: { display_name: string } | null;
  }[];
  const legalName =
    profile.legal_name ||
    [profile.first_name, profile.middle_name, profile.last_name].filter(Boolean).join(' ');
  const ageYears = profile.date_of_birth
    ? Math.floor((Date.now() - new Date(profile.date_of_birth).getTime()) / (365.25 * 86400000))
    : null;
  const rcaYears = profile.hire_date
    ? Math.max(0, (Date.now() - new Date(profile.hire_date).getTime()) / (365.25 * 86400000))
    : null;
  const humanize = (value: string) =>
    value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const documentOptions = documents
    .filter((d) => d.is_current)
    .map((d) => ({ id: d.id, title: d.title }));

  return (
    <div className="space-y-6">
      <PageHeader
        title={formatFullName(profile.first_name, profile.last_name)}
        description={profile.position ?? 'Staff member'}
        breadcrumb={[{ label: 'Staff', href: '/staff' }, { label: profile.email }]}
        actions={
          <StaffEditPanel
            profile={
              canViewSensitive
                ? profile
                : {
                    ...profile,
                    middle_name: null,
                    legal_name: null,
                    date_of_birth: null,
                    gender: null,
                    marital_status: null,
                    alternate_phone: null,
                    personal_email: null,
                    residential_address: null,
                  }
            }
            departments={(departments ?? []) as Department[]}
            supervisors={supervisorOptions}
            canEdit={canEdit}
            canManageRoles={canManageRoles}
            canDeactivate={canDeactivate}
            isSelf={isSelf}
          />
        }
      />

      <nav aria-label="Profile sections" className="flex flex-wrap gap-2">
        {[
          ['Overview', 'overview'],
          ['Personal', 'personal'],
          ['Employment', 'employment'],
          ['Education', 'education'],
          ['Experience', 'experience'],
          ['Documents', 'documents'],
          ['Emergency', 'emergency'],
          ['History', 'history'],
          ['Issued', 'issued-documents'],
          ['Corrections', 'corrections'],
          ['Activity', 'activity'],
        ].map(([label, id]) => (
          <a
            key={id}
            href={`#${id}`}
            className="focus-ring rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium transition-colors hover:bg-surface-raised"
          >
            {label}
          </a>
        ))}
      </nav>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Profile card */}
        <Card id="overview" className="scroll-mt-24">
          <CardHeader className="items-center text-center">
            {profile.avatar_url ? (
              // Avatar comes from our own Supabase storage bucket.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={profile.avatar_url}
                alt=""
                className="h-20 w-20 rounded-full object-cover"
              />
            ) : (
              <span className="flex h-20 w-20 items-center justify-center rounded-full bg-primary-100 text-2xl font-semibold text-primary">
                {getInitials(profile.first_name, profile.last_name)}
              </span>
            )}
            <CardTitle className="mt-2">
              {formatFullName(profile.first_name, profile.last_name)}
            </CardTitle>
            <CardDescription>{profile.position ?? 'No position recorded'}</CardDescription>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <Badge variant="secondary">{ROLE_LABELS[profile.role]}</Badge>
              <UserStatusBadge status={profile.status} />
              <EmployeeStatusBadge status={profile.employee_status} />
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="flex items-center gap-2 text-muted-foreground">
              <Mail className="h-4 w-4 shrink-0" aria-hidden />
              <span className="truncate" title={profile.email}>
                {profile.email}
              </span>
            </p>
            {profile.phone && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Phone className="h-4 w-4 shrink-0" aria-hidden />
                {profile.phone}
              </p>
            )}
            {profile.employee_number && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Hash className="h-4 w-4 shrink-0" aria-hidden />
                {profile.employee_number}
              </p>
            )}
            {profile.hire_date && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <CalendarDays className="h-4 w-4 shrink-0" aria-hidden />
                Joined {formatDate(profile.hire_date)}
              </p>
            )}
            {department && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
                <Link href={`/departments/${department.id}`} className="hover:text-foreground hover:underline">
                  {department.name} ({department.code})
                </Link>
              </p>
            )}
          </CardContent>
        </Card>

        {/* Bio + membership */}
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>About</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="prose-rca text-sm text-muted-foreground">
                {profile.bio || 'No biography has been recorded yet.'}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Department history</CardTitle>
              <CardDescription>Where this member has served</CardDescription>
            </CardHeader>
            <CardContent>
              {(memberships ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">No department membership recorded.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {(memberships ?? []).map((row) => {
                    const item = row as unknown as {
                      id: string;
                      title: string | null;
                      joined_at: string;
                      department: { id: string; name: string; code: string } | null;
                    };
                    return (
                      <li key={item.id} className="flex items-center justify-between py-2 text-sm">
                        <div>
                          <Link
                            href={`/departments/${item.department?.id}`}
                            className="font-medium hover:underline"
                          >
                            {item.department?.name ?? 'Unknown department'}
                          </Link>
                          {item.title && (
                            <p className="text-xs text-muted-foreground">{item.title}</p>
                          )}
                        </div>
                        <span className="text-xs text-muted-foreground">
                          since {formatDate(item.joined_at)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Assigned tasks</CardTitle>
                <CardDescription>Most recent assignments</CardDescription>
              </div>
              <Link href={`/tasks?assignee=${profile.id}`} className="text-sm text-primary hover:underline">
                View all
              </Link>
            </CardHeader>
            <CardContent>
              {assignedTasks.length === 0 ? (
                <p className="text-sm text-muted-foreground">No tasks assigned yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {assignedTasks.map((task) => (
                    <li key={task.id}>
                      <Link
                        href={`/tasks/${task.id}`}
                        className="flex items-center justify-between gap-3 py-2 text-sm hover:bg-surface-raised focus-ring rounded px-2 -mx-2"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{task.title}</span>
                          <span className="block text-xs text-muted-foreground">{task.reference}</span>
                        </span>
                        <span className="shrink-0 text-xs capitalize text-muted-foreground">
                          {task.status.replace('_', ' ')}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {canManageRoles && !isSelf && (
            <Card>
              <CardHeader>
                <CardTitle>Sign-in password</CardTitle>
                <CardDescription>
                  Set a new password for {profile.first_name}. It takes effect immediately and
                  the current password stops working — share it securely.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <PasswordResetForm userId={profile.id} />
              </CardContent>
            </Card>
          )}

          <Card id="personal" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>Personal information</CardTitle>
            </CardHeader>
            <CardContent>
              {canViewSensitive ? (
                <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                  {[
                    ['Full legal name', legalName],
                    ['Middle name', profile.middle_name ?? '—'],
                    ['Date of birth', profile.date_of_birth ? `${formatDate(profile.date_of_birth)}${ageYears !== null ? ` (${ageYears} years old)` : ''}` : '—'],
                    ['Gender', profile.gender ? humanize(profile.gender) : 'Not specified'],
                    ['Marital status', profile.marital_status ? humanize(profile.marital_status) : 'Not specified'],
                    ['Primary phone', profile.phone ?? '—'],
                    ['Alternative phone', profile.alternate_phone ?? '—'],
                    ['Personal email', profile.personal_email ?? '—'],
                    ['Residential address', profile.residential_address ?? '—'],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
                      <dd className="mt-0.5">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Personal details are restricted to the member and authorised administrators.
                </p>
              )}
            </CardContent>
          </Card>

          <Card id="employment" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>Employment information</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Employee ID</dt>
                  <dd className="mt-0.5 font-mono">{profile.employee_number ?? '—'}</dd>
                </div>
                {[
                  ['Position title', profile.position ?? '—'],
                  ['Department', department ? `${department.name} (${department.code})` : 'No department'],
                  ['Position status', humanize(profile.position_status)],
                  ['Employment status', humanize(profile.employee_status)],
                  ['Employment type', humanize(profile.employment_type)],
                  ['Date joined RCA', profile.hire_date ? formatDate(profile.hire_date) : '—'],
                  ['RCA service', rcaYears !== null ? `${rcaYears.toFixed(1)} years` : '—'],
                  ['Work location', profile.work_location ?? '—'],
                  [
                    'Contract period',
                    profile.contract_start_date || profile.contract_end_date
                      ? `${profile.contract_start_date ? formatDate(profile.contract_start_date) : '—'} → ${profile.contract_end_date ? formatDate(profile.contract_end_date) : 'Ongoing'}`
                      : 'Permanent (no contract dates)',
                  ],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
                    <dd className="mt-0.5">{value}</dd>
                  </div>
                ))}
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reporting manager</dt>
                  <dd className="mt-0.5">
                    {profile.supervisor_id && supervisorName ? (
                      <Link href={`/staff/${profile.supervisor_id}`} className="hover:underline">
                        {supervisorName}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          <EducationSection
            profileId={profile.id}
            records={education}
            canEdit={canEdit}
            documentOptions={documentOptions}
          />
          <ExperienceSection profileId={profile.id} records={experience} canEdit={canEdit} />

          {canDocumentsManage || canDocumentsVerify || isSelf ? (
            <DocumentsSection
              profileId={profile.id}
              documents={documents}
              canManage={canDocumentsManage}
              canVerify={canDocumentsVerify}
            />
          ) : (
            <Card id="documents" className="scroll-mt-24">
              <CardHeader>
                <CardTitle>Documents &amp; files</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  Documents are restricted to authorised administrators and the member.
                </p>
              </CardContent>
            </Card>
          )}

          {canViewSensitive ? (
            <EmergencySection profileId={profile.id} records={emergencyContacts} canEdit={canConfidential} />
          ) : (
            <Card id="emergency" className="scroll-mt-24">
              <CardHeader>
                <CardTitle>Emergency contacts</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  Emergency contacts are confidential and restricted to authorised administrators.
                </p>
              </CardContent>
            </Card>
          )}

          <Card id="history" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>Employment history</CardTitle>
              <CardDescription>Every assignment change, preserved in order</CardDescription>
            </CardHeader>
            <CardContent>
              {history.length === 0 ? (
                <p className="text-sm text-muted-foreground">No employment history recorded yet.</p>
              ) : (
                <ol className="relative space-y-4 border-l border-border pl-6">
                  {history.map((entry) => (
                    <li key={entry.id} className="relative">
                      <span
                        className="absolute -left-[29px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary"
                        aria-hidden="true"
                      />
                      <p className="text-sm font-medium">
                        {humanize(entry.change_type)}
                        <span className="text-muted-foreground">
                          {' '}
                          · effective {formatDate(entry.effective_date)}
                          {entry.end_date ? ` – ${formatDate(entry.end_date)}` : ' – current'}
                        </span>
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {entry.previous_position ?? '—'} (
                        {entry.previous_department_id
                          ? (deptNameById.get(entry.previous_department_id) ?? 'Unknown department')
                          : 'No department'}
                        ){' → '}
                        {entry.new_position ?? '—'} (
                        {entry.new_department_id
                          ? (deptNameById.get(entry.new_department_id) ?? 'Unknown department')
                          : 'No department'}
                        )
                      </p>
                      {(entry.previous_role !== entry.new_role ||
                        entry.previous_employee_status !== entry.new_employee_status) && (
                        <p className="text-xs text-muted-foreground">
                          {entry.previous_role !== entry.new_role && entry.new_role
                            ? `Role: ${humanize(entry.previous_role ?? '—')} → ${humanize(entry.new_role)} · `
                            : ''}
                          {entry.previous_employee_status !== entry.new_employee_status && entry.new_employee_status
                            ? `Employment status: ${humanize(entry.previous_employee_status ?? '—')} → ${humanize(entry.new_employee_status)}`
                            : ''}
                        </p>
                      )}
                      {entry.reason && (
                        <p className="text-xs text-muted-foreground">Reason: {entry.reason}</p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>

          <Card id="issued-documents" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>Issued documents</CardTitle>
              <CardDescription>Central DMS documents issued for this member</CardDescription>
            </CardHeader>
            <CardContent>
              {issuedDocuments.length === 0 ? (
                <p className="text-sm text-muted-foreground">No issued documents linked to this profile yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {issuedDocuments.map((doc) => (
                    <li key={doc.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <Link href={`/documents/${doc.id}`} className="focus-ring min-w-0 rounded hover:underline">
                        <span className="block truncate font-medium">{doc.title}</span>
                        <span className="block text-xs text-muted-foreground">
                          {doc.reference_number ?? ''}
                          {doc.category ? ` · ${doc.category.display_name}` : ''}
                        </span>
                      </Link>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {doc.issued_at ? formatDate(doc.issued_at) : humanize(doc.status)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card id="corrections" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>Profile correction requests</CardTitle>
              <CardDescription>
                {isSelf
                  ? 'Spot something out of date? Request a correction and an administrator will review it.'
                  : 'Requests submitted by the member for their own profile'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {isSelf && <CorrectionRequestForm />}
              {corrections.length === 0 ? (
                <p className="text-sm text-muted-foreground">No correction requests yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {corrections.map((request) => (
                    <CorrectionReviewItem key={request.id} request={request} canReview={canReviewCorrections} />
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card id="activity" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>Profile activity &amp; audit history</CardTitle>
              <CardDescription>Latest recorded changes to this profile</CardDescription>
            </CardHeader>
            <CardContent>
              {!canAuditView ? (
                <p className="text-sm text-muted-foreground">
                  The audit trail is restricted to users with audit access.
                </p>
              ) : profileActivity.length === 0 ? (
                <p className="text-sm text-muted-foreground">No recorded activity for this profile yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {profileActivity.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium capitalize">
                          {entry.action} · {entry.table_name}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {entry.actor
                            ? `by ${formatFullName(entry.actor.first_name, entry.actor.last_name)}`
                            : 'System'}
                        </span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {formatDate(entry.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
