'use client';

import { Building2, Eye, Mail, Pencil, Phone } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { Pagination } from '@/components/shared/pagination';
import { SearchInput } from '@/components/shared/search-input';
import { EmployeeStatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { getInitials, ROLE_LABELS } from '@rca/shared';
import type { Profile } from '@rca/types';
import { StaffForm } from './staff-form';

/**
 * Client half of the staff directory: owns search, paging and the create
 * dialog, and re-issues navigations that the server page reads.
 */
export function StaffDirectory({
  profiles,
  page,
  totalPages,
  total,
  pageSize,
  search,
  status,
  employmentStatus,
  position,
  department,
  positions = [],
  departments = [],
  departmentLabels = {},
  supervisors = [],
  canEditStaff = false,
  canManageRoles,
}: {
  profiles: Profile[];
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  search: string;
  status?: string;
  employmentStatus?: string;
  position?: string;
  department?: string;
  positions?: string[];
  departments?: { id: string; name: string }[];
  departmentLabels?: Record<string, string>;
  supervisors?: { id: string; name: string }[];
  canCreate: boolean;
  canEditStaff?: boolean;
  canManageRoles: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);

  const navigate = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      router.push(`/staff?${next.toString()}`);
    },
    [router, searchParams],
  );

  // The create dialog is also reachable via /staff?new=1 (deep link from the
  // page header's "Add Staff Member" button).
  const createRequested = searchParams.get('new') === '1';

  return (
    <>
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="min-w-0 flex-1">
            <SearchInput
              value={search}
              onChange={(value) => navigate({ q: value || null, page: null })}
              placeholder="Search staff by name, phone or position…"
              label="Search staff"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter by department"
              className="h-10 w-auto"
              value={department ?? ''}
              onChange={(e) => navigate({ department: e.target.value || null, page: null })}
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
            <Select
              aria-label="Filter by position"
              className="h-10 w-auto"
              value={position ?? ''}
              onChange={(e) => navigate({ position: e.target.value || null, page: null })}
            >
              <option value="">All Positions</option>
              {positions.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </Select>
            <Select
              aria-label="Filter by status"
              className="h-10 w-auto"
              value={employmentStatus ?? ''}
              onChange={(e) => navigate({ employmentStatus: e.target.value || null, page: null })}
            >
              <option value="">All Status</option>
              <option value="active">Active</option>
              <option value="on_leave">On leave</option>
              <option value="inactive">Inactive</option>
            </Select>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">Account status:</span>
          {['active', 'inactive', 'suspended'].map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => navigate({ status: status === value ? null : value, page: null })}
              aria-pressed={status === value}
              className="focus-ring rounded"
            >
              <Badge variant={status === value ? 'default' : 'outline'}>
                {value.charAt(0).toUpperCase() + value.slice(1)}
              </Badge>
            </button>
          ))}
          {search || status || employmentStatus || position || department ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={() =>
                navigate({
                  q: null,
                  department: null,
                  position: null,
                  employmentStatus: null,
                  status: null,
                  role: null,
                  page: null,
                })
              }
            >
              Clear filters
            </Button>
          ) : null}
        </div>
      </div>

      {profiles.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center">
          <p className="font-medium">No staff match your search</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Try a different name, phone, email or position — or clear the filters above.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {profiles.map((profile) => {
            const departmentName = profile.department_id
              ? departmentLabels[profile.department_id]
              : undefined;
            return (
              <article
                key={profile.id}
                className="relative rounded-xl border border-border bg-card p-5"
              >
                <div className="absolute right-4 top-4">
                  <EmployeeStatusBadge status={profile.employee_status} />
                </div>

                <div className="flex min-w-0 items-start gap-4">
                  {profile.avatar_url?.includes('supabase.co') ? (
                    <span className="relative h-20 w-20 shrink-0 overflow-hidden rounded-full bg-muted">
                      <Image
                        src={profile.avatar_url}
                        alt={`${profile.first_name} ${profile.last_name}`}
                        fill
                        sizes="80px"
                        className="object-cover"
                      />
                    </span>
                  ) : (
                    <span className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-primary-100 text-xl font-semibold text-primary">
                      {getInitials(profile.first_name, profile.last_name)}
                    </span>
                  )}

                  <div className="min-w-0 pt-1">
                    <Link
                      href={`/staff/${profile.id}`}
                      className="focus-ring block truncate rounded text-lg font-semibold"
                    >
                      {profile.first_name} {profile.last_name}
                    </Link>
                    <p className="truncate font-medium text-primary">
                      {profile.position ?? ROLE_LABELS[profile.role]}
                    </p>
                    {profile.position_status !== 'substantive' ? (
                      <p className="text-xs capitalize text-muted-foreground">
                        {profile.position_status.replace('_', ' ')} position
                      </p>
                    ) : null}

                    <ul className="mt-3 space-y-1.5 text-sm text-muted-foreground">
                      {departmentName ? (
                        <li className="flex items-center gap-2">
                          <Building2 className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="truncate">{departmentName}</span>
                        </li>
                      ) : null}
                      {profile.phone ? (
                        <li className="flex items-center gap-2">
                          <Phone className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="truncate">{profile.phone}</span>
                        </li>
                      ) : null}
                      <li className="flex items-center gap-2">
                        <Mail className="h-4 w-4 shrink-0" aria-hidden />
                        <span className="truncate">{profile.email}</span>
                      </li>
                    </ul>
                  </div>
                </div>

                <div className="mt-5 flex gap-2">
                  <Link href={`/staff/${profile.id}`}>
                    <Button size="sm">
                      <Eye className="h-4 w-4" aria-hidden />
                      View Profile
                    </Button>
                  </Link>
                  {canEditStaff ? (
                    <Link href={`/staff/${profile.id}`}>
                      <Button size="sm" variant="outline">
                        <Pencil className="h-4 w-4" aria-hidden />
                        Edit
                      </Button>
                    </Link>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Pagination
        page={page}
        totalPages={totalPages}
        total={total}
        pageSize={pageSize}
        label="staff members"
        onPageChange={(next) => navigate({ page: String(next) })}
      />

      <Dialog
        open={createOpen || createRequested}
        onClose={() => {
          setCreateOpen(false);
          if (createRequested) navigate({ new: null });
        }}
        title="Add staff member"
        description="Set the member's email, role and initial password. Share the password securely — they can change it later in Settings → Security."
        className="sm:max-w-xl"
      >
        <StaffForm
          mode="create"
          departments={departments}
          supervisors={supervisors}
          onDone={() => {
            setCreateOpen(false);
            if (createRequested) navigate({ new: null });
            else router.refresh();
          }}
          canManageRoles={canManageRoles}
        />
      </Dialog>
    </>
  );
}
