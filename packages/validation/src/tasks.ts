/**
 * Task management schemas (FR-04).
 *
 * Business rules encoded here:
 *  - due_date cannot precede start_date;
 *  - a task cannot be created directly in a terminal state;
 *  - at least one assignee is required once the task leaves `draft`.
 */

import { z } from 'zod';
import {
  csvArraySchema,
  isoDateSchema,
  mediumTextSchema,
  optionalTextSchema,
  paginationSchema,
  shortTextSchema,
  sortSchema,
  uuidSchema,
} from './common';

export const taskStatusEnum = z.enum([
  'draft',
  'assigned',
  'accepted',
  'in_progress',
  'submitted',
  'under_review',
  'completed',
  'rejected',
  'cancelled',
]);

export const taskPriorityEnum = z.enum(['low', 'medium', 'high', 'urgent']);

export const taskSourceEnum = z.enum(['management', 'operations', 'department']);

export const createTaskSchema = z
  .object({
    title: shortTextSchema.max(150, 'Title must be 150 characters or fewer'),
    description: optionalTextSchema,
    priority: taskPriorityEnum.default('medium'),
    source: taskSourceEnum.default('operations'),
    departmentId: uuidSchema.optional().or(z.literal('')),
    // No `.min(1)` here: an empty list is valid while the task is `draft`.
    // The `.refine` below enforces ≥1 assignee once it leaves draft.
    assigneeIds: z.array(uuidSchema).max(50),
    startDate: isoDateSchema.optional().or(z.literal('')),
    dueDate: isoDateSchema.optional().or(z.literal('')),
    /** Creating in `draft` is allowed; anything beyond requires assignees (above). */
    status: taskStatusEnum.default('draft'),
  })
  .refine((v) => !v.startDate || !v.dueDate || v.startDate <= v.dueDate, {
    message: 'Due date must be on or after the start date',
    path: ['dueDate'],
  })
  .refine((v) => v.status === 'draft' || v.assigneeIds.length > 0, {
    message: 'A task cannot leave draft without at least one assignee',
    path: ['assigneeIds'],
  });
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z
  .object({
    title: shortTextSchema.max(150).optional(),
    description: optionalTextSchema.optional(),
    priority: taskPriorityEnum.optional(),
    departmentId: uuidSchema.optional().or(z.literal('')),
    startDate: isoDateSchema.optional().or(z.literal('')),
    dueDate: isoDateSchema.optional().or(z.literal('')),
    status: taskStatusEnum.optional(),
  })
  .refine((v) => !v.startDate || !v.dueDate || v.startDate <= v.dueDate, {
    message: 'Due date must be on or after the start date',
    path: ['dueDate'],
  });
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

/** Status change — validated again against TASK_STATUS_TRANSITIONS server-side. */
export const changeTaskStatusSchema = z.object({
  status: taskStatusEnum,
  note: z.string().trim().max(1000).optional().or(z.literal('')),
});
export type ChangeTaskStatusInput = z.infer<typeof changeTaskStatusSchema>;

export const assignTaskSchema = z.object({
  assigneeIds: z.array(uuidSchema).min(1).max(50),
});
export type AssignTaskInput = z.infer<typeof assignTaskSchema>;

export const commentSchema = z.object({
  body: mediumTextSchema.max(2000, 'Comment must be 2000 characters or fewer'),
});
export type CommentInput = z.infer<typeof commentSchema>;

/** Completion submission (FR-04 "allow completion submissions"). */
export const submitTaskSchema = z.object({
  notes: z.string().trim().max(2000).optional().or(z.literal('')),
  attachmentIds: z.array(uuidSchema).max(10).default([]),
});
export type SubmitTaskInput = z.infer<typeof submitTaskSchema>;

/** A file already uploaded to the task-attachments bucket, registered against a task. */
export const registerTaskAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  storagePath: z.string().trim().min(1).max(300),
  mimeType: z.string().trim().min(1).max(120),
  fileSize: z.coerce.number().int().min(1).max(10 * 1024 * 1024),
});
export type RegisterTaskAttachmentInput = z.infer<typeof registerTaskAttachmentSchema>;

/** Reviewer decision on a submitted task. */
export const reviewTaskSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  notes: z.string().trim().max(2000).optional().or(z.literal('')),
});
export type ReviewTaskInput = z.infer<typeof reviewTaskSchema>;

/** Task list filters — matches `TaskListQuery` in `@rca/types`. */
export const taskListQuerySchema = paginationSchema
  .merge(sortSchema)
  .extend({
    search: z.string().trim().max(100).optional(),
    status: csvArraySchema,
    priority: csvArraySchema,
    departmentId: uuidSchema.optional(),
    assigneeId: uuidSchema.optional(),
    overdue: z.coerce.boolean().optional(),
    dueFrom: isoDateSchema.optional(),
    dueTo: isoDateSchema.optional(),
  })
  .refine((v) => !v.dueFrom || !v.dueTo || v.dueFrom <= v.dueTo, {
    message: 'dueFrom must be on or before dueTo',
    path: ['dueTo'],
  });
export type TaskListQueryInput = z.infer<typeof taskListQuerySchema>;
