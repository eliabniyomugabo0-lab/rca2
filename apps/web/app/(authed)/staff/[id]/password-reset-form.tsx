'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, CheckCircle2, KeyRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { passwordSchema } from '@rca/validation';
import { resetStaffPasswordAction } from '../actions';

const schema = z.object({ password: passwordSchema });
type FormValues = z.infer<typeof schema>;

/**
 * Administrator password reset for an existing member. The server action
 * re-checks `user.roles.manage` and validates with the shared schema —
 * client validation is only immediate feedback.
 */
export function PasswordResetForm({ userId }: { userId: string }) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { password: '' },
  });

  const onSubmit = async (values: FormValues) => {
    setDone(false);
    const result = await resetStaffPasswordAction(userId, values);
    if (!result.ok) {
      setServerError(result.error?.message ?? 'Could not reset the password.');
      return;
    }
    setServerError(null);
    setDone(true);
    reset();
    router.refresh();
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-3">
      {serverError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{serverError}</span>
        </div>
      )}
      {done && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-border bg-cricket-50 px-3 py-2 text-sm text-cricket-700 dark:bg-cricket-950 dark:text-cricket-300"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>Password reset. The member can now sign in with the new password.</span>
        </div>
      )}

      <Field
        id="newPassword"
        label="New password"
        error={errors.password?.message}
        hint="At least 10 characters, with a letter and a number. The current password stops working immediately."
        required
      >
        <PasswordInput
          id="newPassword"
          autoComplete="new-password"
          invalid={!!errors.password}
          {...register('password')}
        />
      </Field>

      <Button type="submit" loading={isSubmitting}>
        <KeyRound className="h-4 w-4" aria-hidden />
        Reset password
      </Button>
    </form>
  );
}
