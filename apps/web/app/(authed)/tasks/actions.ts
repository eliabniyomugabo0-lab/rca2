'use server';

/**
 * Task management server actions (FR-04).
 *
 * Every mutation:
 *   1. authenticates (`requirePermission`);
 *   2. validates with the shared Zod schema;
 *   3. checks the state machine with `canTransition` BEFORE writing — the
 *      `tasks_enforce_transition` database trigger remains the backstop for
 *      anything that slips past application code;
 *   4. writes through the RLS-protected client;
 *   5. revalidates the affected routes.
 *
 * Comments are always authored by the caller: `author_id` is taken from the
 * session, never from client input.
 */

import { revalidatePath } from 'next/cache';
import type { ZodType } from 'zod';
import {
  assignTaskSchema,
  changeTaskStatusSchema,
  commentSchema,
  createTaskSchema,
  registerTaskAttachmentSchema,
  reviewTaskSchema,
  submitTaskSchema,
  zodErrorDetails,
} from '@rca/validation';
import {
  canActOnTask,
  canTransition,
  isReviewable,
  TASK_STATUS_LABELS,
  TERMINAL_TASK_STATUSES,
} from '@rca/shared';
import type { TaskStatus } from '@rca/types';
import { hasPermission, requirePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export interface ActionResult {
  ok: boolean;
  error?: { message: string; details?: Record<string, string[]> };
  data?: { id?: string };
}

const fail = (message: string, details?: Record<string, string[]>): ActionResult => ({
  ok: false,
  error: { message, ...(details ? { details } : {}) },
});

const succeed = (id?: string): ActionResult => ({ ok: true, data: id ? { id } : {} });

/** Validate untrusted input; returns field-level details on failure. */
function validate<T>(
  schema: ZodType<T>,
  input: unknown,
): { ok: true; value: T } | { ok: false; result: ActionResult } {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      result: fail('Please correct the highlighted fields.', zodErrorDetails(parsed.error)),
    };
  }
  return { ok: true, value: parsed.data };
}

/** Convert a thrown AppError into a failed result without leaking internals. */
function toFailure(error: unknown, fallback: string): ActionResult {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return fail(message);
  }
  return fail(fallback);
}

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

/** Is the caller one of the task's assignees? */
async function isAssigneeOf(
  supabase: SupabaseClient,
  taskId: string,
  profileId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from('task_assignments')
    .select('id')
    .eq('task_id', taskId)
    .eq('profile_id', profileId)
    .maybeSingle();
  return data !== null;
}

/** Statuses a worker (creator/assignee) moves without elevated permissions. */
const WORKER_TRANSITIONS: readonly TaskStatus[] = ['accepted', 'in_progress', 'submitted'];
/** Statuses reserved to reviewers by the database trigger. */
const REVIEWER_TRANSITIONS: readonly TaskStatus[] = ['under_review', 'completed', 'rejected'];

/**
 * Create a task and its initial assignments.
 *
 * A task with assignees is by definition `assigned` (see enums.ts) — `draft`
 * is reserved for authored-but-unassigned work.
 */
export async function createTaskAction(input: unknown): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.create');

    const parsed = validate(createTaskSchema, input);
    if (!parsed.ok) return parsed.result;
    const values = parsed.value;

    if (TERMINAL_TASK_STATUSES.includes(values.status)) {
      return fail('A task cannot be created in a terminal state.', {
        status: ['Choose an open status.'],
      });
    }

    const status: TaskStatus =
      values.status === 'draft' && values.assigneeIds.length > 0 ? 'assigned' : values.status;

    const supabase = await createClient();
    const { data: created, error } = await supabase
      .from('tasks')
      .insert({
        title: values.title,
        description: values.description || null,
        priority: values.priority,
        source: values.source,
        department_id: values.departmentId || null,
        start_date: values.startDate || null,
        due_date: values.dueDate || null,
        status,
        created_by: user.id,
      })
      .select('id')
      .single();

    if (error) return fail(error.message || 'Could not create the task.');
    const taskId = created.id as string;

    const { error: assignError } = await supabase.from('task_assignments').insert(
      [...new Set(values.assigneeIds)].map((profileId) => ({
        task_id: taskId,
        profile_id: profileId,
        assigned_by: user.id,
      })),
    );
    if (assignError) {
      // Best-effort rollback so a failed create leaves no orphaned task
      // (RLS may deny the delete to creators without task.delete).
      await supabase.from('tasks').delete().eq('id', taskId);
      return fail(assignError.message || 'Could not assign the task.');
    }

    revalidatePath('/tasks');
    revalidatePath(`/tasks/${taskId}`);
    return succeed(taskId);
  } catch (error) {
    return toFailure(error, 'Could not create the task. Please try again.');
  }
}

/** Move a task to another status along a legal transition. */
export async function updateTaskStatusAction(
  taskId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.view');

    const parsed = validate(changeTaskStatusSchema, input);
    if (!parsed.ok) return parsed.result;
    const next = parsed.value.status;

    const supabase = await createClient();
    const { data: task } = await supabase
      .from('tasks')
      .select('id, status, created_by, department_id')
      .eq('id', taskId)
      .maybeSingle();
    if (!task) return fail('That task no longer exists or you do not have access to it.');

    const current = task.status as TaskStatus;
    if (!canTransition(current, next)) {
      return fail(
        `A task cannot move from ${TASK_STATUS_LABELS[current]} to ${TASK_STATUS_LABELS[next]}.`,
      );
    }

    if (REVIEWER_TRANSITIONS.includes(next) && !hasPermission(user.profile, 'task.review')) {
      return fail('Only reviewers can move a task to this state.');
    }
    if (next === 'assigned' && !hasPermission(user.profile, 'task.assign')) {
      return fail('You do not have permission to assign tasks.');
    }
    if (WORKER_TRANSITIONS.includes(next)) {
      // Mirrors the worker rule enforced by the database trigger: only the
      // creator, an assignee or a holder of task.update_any may progress work.
      const canAct = canActOnTask({
        role: user.profile.role,
        isCreator: task.created_by === user.id,
        isAssignee: await isAssigneeOf(supabase, taskId, user.id),
        permissions: user.profile.effective_permissions,
      });
      if (!canAct) return fail('Only the creator, an assignee or a manager can progress this task.');
    }

    const { error } = await supabase
      .from('tasks')
      .update({ status: next })
      .eq('id', taskId)
      .select('id')
      .single();
    if (error) {
      if (/Illegal task status transition/i.test(error.message)) {
        return fail('That status change is no longer allowed — the task has moved on.');
      }
      if (/Only reviewers/i.test(error.message)) {
        return fail('Only reviewers can move a task to this state.');
      }
      if (/not assigned/i.test(error.message)) {
        return fail('You are not assigned to this task.');
      }
      return fail(error.message);
    }

    // An optional note becomes a comment authored by the caller, so status
    // history and discussion share one thread.
    if (parsed.value.note) {
      await supabase
        .from('task_comments')
        .insert({ task_id: taskId, author_id: user.id, body: parsed.value.note });
    }

    revalidatePath('/tasks');
    revalidatePath(`/tasks/${taskId}`);
    return succeed(taskId);
  } catch (error) {
    return toFailure(error, 'Could not update the task status.');
  }
}

/** Append a comment to a task's thread. */
export async function addCommentAction(taskId: string, input: unknown): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.view');

    const parsed = validate(commentSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { data, error } = await supabase
      .from('task_comments')
      .insert({ task_id: taskId, author_id: user.id, body: parsed.value.body })
      .select('id')
      .single();
    if (error) return fail(error.message || 'Could not post the comment.');

    revalidatePath(`/tasks/${taskId}`);
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not post the comment.');
  }
}

/** Record a completion submission and move the task to `submitted`. */
export async function submitTaskAction(taskId: string, input: unknown): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.view');

    const parsed = validate(submitTaskSchema, input);
    if (!parsed.ok) return parsed.result;
    const values = parsed.value;

    const supabase = await createClient();
    const { data: task } = await supabase
      .from('tasks')
      .select('id, status')
      .eq('id', taskId)
      .maybeSingle();
    if (!task) return fail('That task no longer exists or you do not have access to it.');
    if (!canTransition(task.status as TaskStatus, 'submitted')) {
      return fail('This task is not ready to be submitted.');
    }

    // RLS already restricts submissions to assignees; check first for a
    // clear message instead of a policy error.
    if (!(await isAssigneeOf(supabase, taskId, user.id))) {
      return fail('Only an assignee can submit this task for review.');
    }

    const attachmentIds = [...new Set(values.attachmentIds)];
    if (attachmentIds.length > 0) {
      const { data: files } = await supabase
        .from('task_attachments')
        .select('id')
        .eq('task_id', taskId)
        .in('id', attachmentIds);
      if (!files || files.length !== attachmentIds.length) {
        return fail('One or more attachments do not belong to this task.');
      }
    }

    const { error: submissionError } = await supabase.from('task_submissions').insert({
      task_id: taskId,
      submitted_by: user.id,
      notes: values.notes || null,
      status: 'pending',
    });
    if (submissionError) return fail(submissionError.message || 'Could not record the submission.');

    const { error } = await supabase
      .from('tasks')
      .update({ status: 'submitted' })
      .eq('id', taskId)
      .select('id')
      .single();
    if (error) {
      // Don't leave a submission behind when the transition was rejected.
      await supabase
        .from('task_submissions')
        .delete()
        .eq('task_id', taskId)
        .eq('submitted_by', user.id)
        .eq('status', 'pending');
      return fail(error.message);
    }

    revalidatePath('/tasks');
    revalidatePath(`/tasks/${taskId}`);
    return succeed(taskId);
  } catch (error) {
    return toFailure(error, 'Could not submit the task.');
  }
}

/**
 * Register a file the caller already uploaded to the `task-attachments`
 * bucket (`<task_id>/<uuid>-<filename>`) as a task attachment, so it can be
 * linked into a completion submission. The storage write policy (migration
 * 00013) additionally requires task edit rights at the storage layer.
 */
export async function registerTaskAttachmentAction(taskId: string, input: unknown): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.view');

    const parsed = validate(registerTaskAttachmentSchema, input);
    if (!parsed.ok) return parsed.result;
    const values = parsed.value;

    if (!values.storagePath.startsWith(`${taskId}/`)) {
      return fail('Invalid attachment path for this task.');
    }

    const supabase = await createClient();
    const { data: task } = await supabase
      .from('tasks')
      .select('id, created_by')
      .eq('id', taskId)
      .maybeSingle();
    if (!task) return fail('That task no longer exists or you do not have access to it.');

    const allowed =
      task.created_by === user.id ||
      hasPermission(user.profile, 'task.update_any') ||
      (await isAssigneeOf(supabase, taskId, user.id));
    if (!allowed) {
      return fail('Only an assignee, the task creator, or a manager can attach files to this task.');
    }

    const { data, error } = await supabase
      .from('task_attachments')
      .insert({
        task_id: taskId,
        file_name: values.fileName,
        storage_path: values.storagePath,
        mime_type: values.mimeType,
        file_size: values.fileSize,
        uploaded_by: user.id,
      })
      .select('id')
      .single();
    if (error) return fail(error.message || 'Could not register the attachment.');

    revalidatePath(`/tasks/${taskId}`);
    return succeed(data.id);
  } catch (error) {
    return toFailure(error, 'Could not register the attachment.');
  }
}

/**
 * Reviewer decision on a submitted task.
 *
 * Approval walks `submitted → under_review → completed` (two steps by
 * design: intake check, then sign-off); rejection goes to `rejected`.
 */
export async function reviewTaskAction(taskId: string, input: unknown): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.review');

    const parsed = validate(reviewTaskSchema, input);
    if (!parsed.ok) return parsed.result;
    const { decision, notes } = parsed.value;

    const supabase = await createClient();
    const { data: task } = await supabase
      .from('tasks')
      .select('id, status')
      .eq('id', taskId)
      .maybeSingle();
    if (!task) return fail('That task no longer exists or you do not have access to it.');

    const current = task.status as TaskStatus;
    if (!isReviewable(current)) return fail('This task is not awaiting review.');

    const next: TaskStatus =
      decision === 'approve' ? (current === 'submitted' ? 'under_review' : 'completed') : 'rejected';

    const { error: submissionError } = await supabase
      .from('task_submissions')
      .update({
        status: decision === 'approve' ? 'approved' : 'rejected',
        reviewed_by: user.id,
        reviewed_at: new Date().toISOString(),
        review_notes: notes || null,
      })
      .eq('task_id', taskId)
      .eq('status', 'pending');
    if (submissionError) return fail(submissionError.message);

    const { error } = await supabase
      .from('tasks')
      .update({ status: next })
      .eq('id', taskId)
      .select('id')
      .single();
    if (error) {
      if (/Only reviewers/i.test(error.message)) {
        return fail('Only reviewers can move a task to this state.');
      }
      return fail(error.message);
    }

    revalidatePath('/tasks');
    revalidatePath(`/tasks/${taskId}`);
    return succeed(taskId);
  } catch (error) {
    return toFailure(error, 'Could not record the review decision.');
  }
}

/** Replace the task's assignees (and promote a draft to `assigned`). */
export async function assignTaskAction(taskId: string, input: unknown): Promise<ActionResult> {
  try {
    const user = await requirePermission('task.assign');

    const parsed = validate(assignTaskSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { data: task } = await supabase
      .from('tasks')
      .select('id, status')
      .eq('id', taskId)
      .maybeSingle();
    if (!task) return fail('That task no longer exists or you do not have access to it.');

    const assigneeIds = [...new Set(parsed.value.assigneeIds)];

    // Verify the targets first — the delete below is not transactional with
    // the insert, so a bad id must be caught before any row is removed.
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id')
      .in('id', assigneeIds);
    if (!profiles || profiles.length !== assigneeIds.length) {
      return fail('One or more assignees could not be found.');
    }

    const { error: deleteError } = await supabase
      .from('task_assignments')
      .delete()
      .eq('task_id', taskId);
    if (deleteError) return fail(deleteError.message);

    const { error: insertError } = await supabase.from('task_assignments').insert(
      assigneeIds.map((profileId) => ({
        task_id: taskId,
        profile_id: profileId,
        assigned_by: user.id,
      })),
    );
    if (insertError) return fail(insertError.message);

    // First assignments promote a draft (see enums.ts).
    if (task.status === 'draft') {
      const { error } = await supabase.from('tasks').update({ status: 'assigned' }).eq('id', taskId);
      if (error) return fail(error.message);
    }

    revalidatePath('/tasks');
    revalidatePath(`/tasks/${taskId}`);
    return succeed(taskId);
  } catch (error) {
    return toFailure(error, 'Could not update the assignees.');
  }
}
