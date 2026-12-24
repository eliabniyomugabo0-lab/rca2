'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { Field } from '@/components/ui/label';
import { createClient } from '@/lib/supabase/client';
import { changePasswordSchema, type ChangePasswordInput } from '@rca/validation';

/**
 * Change-password form (FR-01).
 *
 * Runs entirely in the browser against Supabase Auth: the current password is
 * verified first (Auth's `updateUser` cannot check it on its own), then the
 * new secret is written. Nothing here touches the `profiles` table.
 */
export function ChangePasswordForm({ email }: { email: string }) {
  const [serverError, setServerError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const form = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
  });

  const onSubmit = async (values: ChangePasswordInput) => {
    setServerError(null);
    setSuccess(null);

    const supabase = createClient();

    // Without this check a hijacked session could quietly rotate the
    // account's password and lock the legitimate owner out.
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email,
      password: values.currentPassword,
    });
    if (verifyError) {
      setServerError('Your current password is incorrect.');
      return;
    }

    const { error } = await supabase.auth.updateUser({ password: values.newPassword });
    if (error) {
      setServerError(error.message || 'Could not update the password.');
      return;
    }

    setSuccess('Your password has been updated.');
    form.reset();
  };

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="max-w-md space-y-4">
      {serverError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{serverError}</span>
        </div>
      )}

      {success && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-success-border bg-success-bg px-3 py-2 text-sm text-success"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{success}</span>
        </div>
      )}

      <Field
        id="currentPassword"
        label="Current password"
        error={form.formState.errors.currentPassword?.message}
        required
      >
        <PasswordInput
          id="currentPassword"
          autoComplete="current-password"
          invalid={!!form.formState.errors.currentPassword}
          {...form.register('currentPassword')}
        />
      </Field>

      <Field
        id="newPassword"
        label="New password"
        error={form.formState.errors.newPassword?.message}
        hint="At least 10 characters, including a letter and a number."
        required
      >
        <PasswordInput
          id="newPassword"
          autoComplete="new-password"
          invalid={!!form.formState.errors.newPassword}
          {...form.register('newPassword')}
        />
      </Field>

      <Field
        id="confirmPassword"
        label="Confirm new password"
        error={form.formState.errors.confirmPassword?.message}
        required
      >
        <PasswordInput
          id="confirmPassword"
          autoComplete="new-password"
          invalid={!!form.formState.errors.confirmPassword}
          {...form.register('confirmPassword')}
        />
      </Field>

      <div className="flex justify-end">
        <Button type="submit" loading={form.formState.isSubmitting}>
          Update password
        </Button>
      </div>
    </form>
  );
}
