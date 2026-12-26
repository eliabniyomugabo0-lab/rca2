'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { Input, Select, Textarea } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { ROLE_LABELS } from '@rca/shared';
import {
  EMPLOYMENT_TYPES,
  GENDERS,
  MARITAL_STATUSES,
  POSITION_STATUSES,
  SYSTEM_ROLES,
  type Profile,
} from '@rca/types';
import { createClient } from '@/lib/supabase/client';
import { createStaffSchema, updateStaffSchema, type CreateStaffInput, type UpdateStaffInput } from '@rca/validation';
import { createStaffAction, updateStaffAction, type ActionResult } from './actions';

interface DepartmentOption {
  id: string;
  name: string;
}

/**
 * Create / edit staff form (FR-02).
 *
 * Validation runs client-side for immediate feedback and again inside the
 * server action — the server copy is the one that counts.
 */
export function StaffForm({
  mode,
  profile,
  departments = [],
  supervisors = [],
  onDone,
  onCancel,
  canManageRoles,
}: {
  mode: 'create' | 'edit';
  profile?: Profile;
  departments?: DepartmentOption[];
  supervisors?: DepartmentOption[];
  onDone?: () => void;
  onCancel?: () => void;
  canManageRoles: boolean;
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);

  const isEdit = mode === 'edit' && profile;

  const createResolver = zodResolver(createStaffSchema);
  const editResolver = zodResolver(updateStaffSchema);

  // zodResolver returns Resolver<z.input, …, z.output>: key the create form
  // on the schema's INPUT type and transform to its OUTPUT type.
  const createForm = useForm<z.input<typeof createStaffSchema>, any, CreateStaffInput>({
    resolver: createResolver,
    defaultValues: {
      email: '',
      password: '',
      firstName: '',
      lastName: '',
      phone: '',
      position: '',
      employeeNumber: '',
      hireDate: '',
      departmentId: '',
      role: 'staff',
      bio: '',
      middleName: '',
      legalName: '',
      dateOfBirth: '',
      gender: '',
      maritalStatus: '',
      alternatePhone: '',
      personalEmail: '',
      residentialAddress: '',
      employmentType: '',
      positionStatus: '',
      workLocation: '',
      contractStartDate: '',
      contractEndDate: '',
      supervisorId: '',
    },
  });

  const editForm = useForm<UpdateStaffInput>({
    resolver: editResolver,
    defaultValues: {
      firstName: profile?.first_name ?? '',
      lastName: profile?.last_name ?? '',
      phone: profile?.phone ?? '',
      position: profile?.position ?? '',
      employeeNumber: profile?.employee_number ?? '',
      hireDate: profile?.hire_date ?? '',
      departmentId: profile?.department_id ?? '',
      role: profile?.role ?? 'staff',
      status: profile?.status ?? 'active',
      employeeStatus: profile?.employee_status ?? 'active',
      bio: profile?.bio ?? '',
      avatarUrl: profile?.avatar_url ?? '',
      middleName: profile?.middle_name ?? '',
      legalName: profile?.legal_name ?? '',
      dateOfBirth: profile?.date_of_birth ?? '',
      gender: profile?.gender ?? '',
      maritalStatus: profile?.marital_status ?? '',
      alternatePhone: profile?.alternate_phone ?? '',
      personalEmail: profile?.personal_email ?? '',
      residentialAddress: profile?.residential_address ?? '',
      employmentType: profile?.employment_type ?? '',
      positionStatus: profile?.position_status ?? '',
      workLocation: profile?.work_location ?? '',
      contractStartDate: profile?.contract_start_date ?? '',
      contractEndDate: profile?.contract_end_date ?? '',
      supervisorId: profile?.supervisor_id ?? '',
    },
  });

  const [avatarBusy, setAvatarBusy] = useState(false);

  const onAvatarFile = async (file: File | null) => {
    if (!file || !profile) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setServerError('Profile photo must be a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setServerError('Profile photo must be 2 MB or smaller.');
      return;
    }
    setAvatarBusy(true);
    setServerError(null);
    const supabase = createClient();
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const stamp = Date.now();
    let path = `${profile.id}/avatar-${stamp}.${ext}`;
    let { error } = await supabase.storage.from('avatars').upload(path, file, { upsert: true });
    if (error && /row-level security|403|unauthorized/i.test(error.message)) {
      // The avatars write policy only allows uploads into the uploader's own
      // folder (00003), so an administrator editing another member is rejected
      // when targeting that member's folder. Retry under the signed-in user's
      // own folder — the bucket is publicly readable, so the resulting URL
      // works on the profile either way. (Migration 00015 additionally allows
      // staff.update holders to write the profile owner's folder directly.)
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user && user.id !== profile.id) {
        path = `${user.id}/avatar-${stamp}.${ext}`;
        ({ error } = await supabase.storage.from('avatars').upload(path, file, { upsert: true }));
      }
    }
    if (error) {
      setServerError(
        /row-level security|403|unauthorized/i.test(error.message)
          ? 'You do not have permission to upload a profile photo for this staff member.'
          : error.message,
      );
      setAvatarBusy(false);
      return;
    }
    const { data } = supabase.storage.from('avatars').getPublicUrl(path);
    editForm.setValue('avatarUrl', data.publicUrl);
    setAvatarBusy(false);
  };

  const handleResult = (result: ActionResult) => {
    if (!result.ok) {
      setServerError(result.error?.message ?? 'Something went wrong.');
      return false;
    }
    setServerError(null);
    onDone?.();
    router.refresh();
    return true;
  };

  const onEditSubmit = async (values: UpdateStaffInput) => {
    if (!profile) return;
    handleResult(await updateStaffAction(profile.id, values));
  };

  const onCreateSubmit = async (values: CreateStaffInput) => {
    handleResult(await createStaffAction(values));
  };

  const errorBanner = serverError && (
    <div
      role="alert"
      className="mb-4 flex items-start gap-2 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>{serverError}</span>
    </div>
  );

  const roleField = (form: typeof createForm | typeof editForm, canManage: boolean) => {
    // The create and edit useForm instances have different value types, so
    // their register signatures don't unify — narrow to the create form's
    // (both schemas declare `role` with the same name).
    const register = form.register as typeof createForm.register;
    return (
      <Field id="role" label="Role" hint={canManage ? undefined : 'Only administrators can change roles'}>
        <Select id="role" disabled={!canManage} {...register('role')}>
          {SYSTEM_ROLES.map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </Select>
      </Field>
    );
  };

  const humanize = (value: string) =>
    value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  // Personal + employment completion fields (shared by create/edit forms).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const completionFieldSet = (form: any) => {
    const errors = form.formState.errors;
    return (
      <>
        <Field id="middleName" label="Middle name" error={errors.middleName?.message}>
          <Input id="middleName" invalid={!!errors.middleName} {...form.register('middleName')} />
        </Field>
        <Field id="legalName" label="Full legal name" error={errors.legalName?.message} hint="If different from the name above">
          <Input id="legalName" invalid={!!errors.legalName} {...form.register('legalName')} />
        </Field>
        <Field id="dateOfBirth" label="Date of birth" error={errors.dateOfBirth?.message}>
          <Input id="dateOfBirth" type="date" invalid={!!errors.dateOfBirth} {...form.register('dateOfBirth')} />
        </Field>
        <Field id="gender" label="Gender" error={errors.gender?.message}>
          <Select id="gender" {...form.register('gender')}>
            <option value="">Not specified</option>
            {GENDERS.map((g) => (
              <option key={g} value={g}>{humanize(g)}</option>
            ))}
          </Select>
        </Field>
        <Field id="maritalStatus" label="Marital status" error={errors.maritalStatus?.message}>
          <Select id="maritalStatus" {...form.register('maritalStatus')}>
            <option value="">Not specified</option>
            {MARITAL_STATUSES.map((m) => (
              <option key={m} value={m}>{humanize(m)}</option>
            ))}
          </Select>
        </Field>
        <Field id="alternatePhone" label="Alternative phone" error={errors.alternatePhone?.message}>
          <Input id="alternatePhone" type="tel" placeholder="+250 …" {...form.register('alternatePhone')} />
        </Field>
        <Field id="personalEmail" label="Personal email" error={errors.personalEmail?.message}>
          <Input id="personalEmail" type="email" autoComplete="off" invalid={!!errors.personalEmail} {...form.register('personalEmail')} />
        </Field>
        <Field id="residentialAddress" label="Residential address" error={errors.residentialAddress?.message}>
          <Input id="residentialAddress" invalid={!!errors.residentialAddress} {...form.register('residentialAddress')} />
        </Field>
        <Field id="employmentType" label="Employment type" error={errors.employmentType?.message}>
          <Select id="employmentType" {...form.register('employmentType')}>
            <option value="">Default (Full-time)</option>
            {EMPLOYMENT_TYPES.map((t) => (
              <option key={t} value={t}>{humanize(t)}</option>
            ))}
          </Select>
        </Field>
        <Field id="positionStatus" label="Position status" error={errors.positionStatus?.message}>
          <Select id="positionStatus" {...form.register('positionStatus')}>
            <option value="">Default (Substantive)</option>
            {POSITION_STATUSES.map((s) => (
              <option key={s} value={s}>{humanize(s)}</option>
            ))}
          </Select>
        </Field>
        <Field id="workLocation" label="Work location" error={errors.workLocation?.message}>
          <Input id="workLocation" placeholder="e.g. Gahanga Cricket Stadium" invalid={!!errors.workLocation} {...form.register('workLocation')} />
        </Field>
        <Field id="supervisorId" label="Reporting manager" error={errors.supervisorId?.message}>
          <Select id="supervisorId" {...form.register('supervisorId')}>
            <option value="">No supervisor</option>
            {supervisors.map((supervisor) => (
              <option key={supervisor.id} value={supervisor.id}>{supervisor.name}</option>
            ))}
          </Select>
        </Field>
        <Field id="contractStartDate" label="Contract start" error={errors.contractStartDate?.message}>
          <Input id="contractStartDate" type="date" invalid={!!errors.contractStartDate} {...form.register('contractStartDate')} />
        </Field>
        <Field id="contractEndDate" label="Contract end (if any)" error={errors.contractEndDate?.message}>
          <Input id="contractEndDate" type="date" invalid={!!errors.contractEndDate} {...form.register('contractEndDate')} />
        </Field>
      </>
    );
  };

  if (isEdit) {
    return (
      <form onSubmit={editForm.handleSubmit(onEditSubmit)} noValidate className="space-y-4">
        {errorBanner}

        <Field
          id="avatarUpload"
          label="Profile photo"
          hint={avatarBusy ? 'Uploading…' : 'JPEG, PNG or WebP, up to 2 MB.'}
        >
          <div className="flex items-center gap-3">
            {editForm.watch('avatarUrl') ? (
              // Avatar comes from our own Supabase storage bucket.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={editForm.watch('avatarUrl')}
                alt=""
                className="h-12 w-12 shrink-0 rounded-full object-cover"
              />
            ) : null}
            <Input
              id="avatarUpload"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={avatarBusy}
              onChange={(event) => void onAvatarFile(event.target.files?.[0] ?? null)}
            />
          </div>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="firstName" label="First name" error={editForm.formState.errors.firstName?.message} required>
            <Input
              id="firstName"
              invalid={!!editForm.formState.errors.firstName}
              {...editForm.register('firstName')}
            />
          </Field>
          <Field id="lastName" label="Last name" error={editForm.formState.errors.lastName?.message} required>
            <Input
              id="lastName"
              invalid={!!editForm.formState.errors.lastName}
              {...editForm.register('lastName')}
            />
          </Field>
          <Field id="phone" label="Phone" error={editForm.formState.errors.phone?.message}>
            <Input id="phone" type="tel" placeholder="+250 …" {...editForm.register('phone')} />
          </Field>
          <Field id="position" label="Position" error={editForm.formState.errors.position?.message}>
            <Input id="position" placeholder="e.g. Groundskeeper" {...editForm.register('position')} />
          </Field>
          <Field
            id="employeeNumber"
            label="Employee number"
            error={editForm.formState.errors.employeeNumber?.message}
          >
            <Input id="employeeNumber" placeholder="RCA-0007" {...editForm.register('employeeNumber')} />
          </Field>
          <Field id="hireDate" label="Hire date" error={editForm.formState.errors.hireDate?.message}>
            <Input id="hireDate" type="date" {...editForm.register('hireDate')} />
          </Field>
          <Field
            id="departmentId"
            label="Department"
            error={editForm.formState.errors.departmentId?.message}
          >
            <Select id="departmentId" {...editForm.register('departmentId')}>
              <option value="">No department</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}
                </option>
              ))}
            </Select>
          </Field>
          {roleField(editForm, canManageRoles)}
          {completionFieldSet(editForm)}
        </div>

        <Field id="bio" label="Bio" error={editForm.formState.errors.bio?.message}>
          <Textarea id="bio" rows={3} placeholder="Short professional summary" {...editForm.register('bio')} />
        </Field>

        <div className="flex justify-end gap-2 pt-2">
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" loading={editForm.formState.isSubmitting}>
            Save changes
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={createForm.handleSubmit(onCreateSubmit)} noValidate className="space-y-4">
      {errorBanner}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="firstName" label="First name" error={createForm.formState.errors.firstName?.message} required>
          <Input id="firstName" invalid={!!createForm.formState.errors.firstName} {...createForm.register('firstName')} />
        </Field>
        <Field id="lastName" label="Last name" error={createForm.formState.errors.lastName?.message} required>
          <Input id="lastName" invalid={!!createForm.formState.errors.lastName} {...createForm.register('lastName')} />
        </Field>
        <Field id="email" label="Email address" error={createForm.formState.errors.email?.message} required>
          <Input
            id="email"
            type="email"
            autoComplete="off"
            invalid={!!createForm.formState.errors.email}
            {...createForm.register('email')}
          />
        </Field>
        <Field
          id="password"
          label="Initial password"
          error={createForm.formState.errors.password?.message}
          hint="Set this member's sign-in password (at least 10 characters, with a letter and a number) and share it securely. They can change it later in Settings → Security."
          required
        >
          <PasswordInput
            id="password"
            autoComplete="new-password"
            invalid={!!createForm.formState.errors.password}
            {...createForm.register('password')}
          />
        </Field>
        <Field id="phone" label="Phone" error={createForm.formState.errors.phone?.message}>
          <Input id="phone" type="tel" placeholder="+250 …" {...createForm.register('phone')} />
        </Field>
        <Field id="position" label="Position" error={createForm.formState.errors.position?.message}>
          <Input id="position" placeholder="e.g. Groundskeeper" {...createForm.register('position')} />
        </Field>
        <Field
          id="employeeNumber"
          label="Employee number"
          error={createForm.formState.errors.employeeNumber?.message}
        >
          <Input id="employeeNumber" placeholder="RCA-0007" {...createForm.register('employeeNumber')} />
        </Field>
        <Field id="hireDate" label="Hire date" error={createForm.formState.errors.hireDate?.message}>
          <Input id="hireDate" type="date" {...createForm.register('hireDate')} />
        </Field>
        <Field id="departmentId" label="Department" error={createForm.formState.errors.departmentId?.message}>
          <Select id="departmentId" {...createForm.register('departmentId')}>
            <option value="">No department</option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </Select>
        </Field>
        {roleField(createForm, canManageRoles)}
        {completionFieldSet(createForm)}
      </div>

      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" loading={createForm.formState.isSubmitting}>
          Create staff member
        </Button>
      </div>
    </form>
  );
}
