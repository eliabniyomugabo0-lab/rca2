'use server';

/**
 * Notification actions (FR-07).
 *
 * Notifications are strictly private: every statement is additionally
 * scoped to `user.id` (which comes from `supabase.auth.getUser()`), matching
 * the `notifications_*` Row Level Security policies that filter on
 * `auth.uid()`. The explicit scope is defence in depth, not a substitute for
 * RLS — a bug here still cannot touch another member's inbox.
 *
 * These actions are wired straight into plain `<form action={…}>` elements,
 * so they resolve to `void`: React discards any return value, and a failed
 * statement simply leaves the inbox unchanged (the error is logged server-
 * side). `revalidatePath` refreshes the list after every mutation.
 */

import { revalidatePath } from 'next/cache';
import type { ZodType } from 'zod';
import { requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import {
  markNotificationsReadSchema,
  notificationPreferenceSchema,
  uuidSchema,
  zodErrorDetails,
} from '@rca/validation';

/** Validate untrusted input; returns `null` when the payload is invalid. */
function validate<T>(schema: ZodType<T>, input: unknown): T | null {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    console.warn('Rejected invalid notification payload', zodErrorDetails(parsed.error));
    return null;
  }
  return parsed.data;
}

/** Mark specific notifications as read. `all` is always false here — the
 *  "mark everything" case is `markAllReadAction`, which has no ids to send. */
export async function markReadAction(ids: string[]): Promise<void> {
  try {
    const user = await requireUser();

    const value = validate(markNotificationsReadSchema, { ids, all: false });
    if (!value) return;

    const supabase = await createClient();
    const { error } = await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', user.id)
      .in('id', value.ids)
      .is('read_at', null);

    if (error) {
      console.error('markReadAction failed:', error.message);
      return;
    }

    revalidatePath('/notifications');
    revalidatePath('/communication');
  } catch (error) {
    console.error('markReadAction failed:', error);
  }
}

/** Mark specific notifications unread, always scoped to the caller. */
export async function markUnreadAction(ids: string[]): Promise<void> {
  try {
    const user = await requireUser();
    const value = validate(markNotificationsReadSchema, { ids, all: false });
    if (!value) return;

    const supabase = await createClient();
    const { error } = await supabase
      .from('notifications')
      .update({ read_at: null })
      .eq('user_id', user.id)
      .in('id', value.ids)
      .not('read_at', 'is', null);
    if (error) {
      console.error('markUnreadAction failed:', error.message);
      return;
    }
    revalidatePath('/notifications');
    revalidatePath('/communication');
  } catch (error) {
    console.error('markUnreadAction failed:', error);
  }
}

/** Mark every unread notification of the caller as read. */
export async function markAllReadAction(): Promise<void> {
  try {
    const user = await requireUser();

    const supabase = await createClient();
    const { error } = await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', user.id)
      .is('read_at', null);

    if (error) {
      console.error('markAllReadAction failed:', error.message);
      return;
    }

    revalidatePath('/notifications');
    revalidatePath('/communication');
  } catch (error) {
    console.error('markAllReadAction failed:', error);
  }
}

export interface NotificationPreferenceActionResult {
  ok: boolean;
  error?: string;
}

const MANDATORY_NOTIFICATION_TYPES = new Set([
  'security_alert',
  'task_overdue',
  'document_revoked',
]);

/** Update the caller's in-app preference; RLS independently scopes the row. */
export async function setNotificationPreferenceAction(
  input: unknown,
): Promise<NotificationPreferenceActionResult> {
  try {
    const user = await requireUser();
    const value = validate(notificationPreferenceSchema, input);
    if (!value) return { ok: false, error: 'Choose a valid notification preference.' };
    if (MANDATORY_NOTIFICATION_TYPES.has(value.eventKey) && !value.enabled) {
      return { ok: false, error: 'This notification is mandatory and cannot be disabled.' };
    }

    const supabase = await createClient();
    const { error } = await supabase
      .from('notification_preferences')
      .upsert(
        { user_id: user.id, event_key: value.eventKey, enabled: value.enabled },
        { onConflict: 'user_id,event_key' },
      );
    if (error) return { ok: false, error: error.message };

    revalidatePath('/settings/notifications');
    revalidatePath('/notifications');
    return { ok: true };
  } catch (error) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : 'Could not save notification preference.';
    return { ok: false, error: message };
  }
}

/** Remove a single notification belonging to the caller. */
export async function deleteNotificationAction(notificationId: string): Promise<void> {
  try {
    const user = await requireUser();

    const value = validate(uuidSchema, notificationId);
    if (!value) return;

    const supabase = await createClient();
    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('user_id', user.id)
      .eq('id', notificationId);

    if (error) {
      console.error('deleteNotificationAction failed:', error.message);
      return;
    }

    revalidatePath('/notifications');
    revalidatePath('/communication');
  } catch (error) {
    console.error('deleteNotificationAction failed:', error);
  }
}
