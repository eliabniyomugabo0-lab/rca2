/**
 * Inventory management schemas (FR-05).
 *
 * Stock safety rules:
 *  - quantity changes MUST go through a transaction record;
 *  - `issuance`/`disposal` may never exceed available stock (checked in DB);
 *  - `adjustment` and `disposal` require authorisation (`requiresApproval`).
 */

import { z } from 'zod';
import {
  csvArraySchema,
  isoDateSchema,
  optionalTextSchema,
  paginationSchema,
  shortTextSchema,
  sortSchema,
  uuidSchema,
} from './common';

export const transactionTypeEnum = z.enum([
  'addition',
  'issuance',
  'return',
  'adjustment',
  'disposal',
]);

export const inventoryConditionEnum = z.enum([
  'excellent',
  'good',
  'fair',
  'poor',
  'unserviceable',
]);

export const createCategorySchema = z.object({
  name: z.string().trim().min(2, 'Category name must be at least 2 characters').max(60),
  code: z
    .string()
    .trim()
    .min(2)
    .max(12)
    .regex(/^[A-Z0-9_-]+$/, 'Code may only contain uppercase letters, numbers, - and _')
    .transform((v) => v.toUpperCase()),
  description: z.string().trim().max(500).optional().or(z.literal('')),
});
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const createItemSchema = z
  .object({
    name: shortTextSchema.max(120, 'Item name must be 120 characters or fewer'),
    code: z
      .string()
      .trim()
      .min(2, 'Item code must be at least 2 characters')
      .max(40)
      .regex(/^[A-Za-z0-9_-]+$/, 'Item code may only contain letters, numbers, - and _'),
    categoryId: uuidSchema.optional().or(z.literal('')),
    quantity: z.coerce.number().int().min(0, 'Quantity cannot be negative').default(0),
    unit: z.string().trim().min(1, 'Unit is required').max(20),
    minimumStock: z.coerce.number().int().min(0).default(0),
    condition: inventoryConditionEnum.default('good'),
    location: z.string().trim().max(120).optional().or(z.literal('')),
    notes: optionalTextSchema,
    /** Storage path in the `inventory-images` bucket (set by the form after upload). */
    imagePath: z.string().trim().max(300).optional().or(z.literal('')),
    // NOTE: low stock (quantity <= minimumStock) is an alert, not an error,
    // so no refinement is applied here.
  });
export type CreateItemInput = z.infer<typeof createItemSchema>;

export const updateItemSchema = z.object({
  name: shortTextSchema.max(120).optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  categoryId: uuidSchema.optional().or(z.literal('')),
  unit: z.string().trim().min(1).max(20).optional(),
  minimumStock: z.coerce.number().int().min(0).optional(),
  condition: inventoryConditionEnum.optional(),
  location: z.string().trim().max(120).optional().or(z.literal('')),
  notes: optionalTextSchema.optional(),
  /** Storage path in the `inventory-images` bucket; '' clears the photo. */
  imagePath: z.string().trim().max(300).optional().or(z.literal('')),
  isActive: z.boolean().optional(),
});
export type UpdateItemInput = z.infer<typeof updateItemSchema>;

/**
 * Record a stock movement. Negative quantities are never accepted —
 * direction is implied by `type`.
 */
export const createTransactionSchema = z
  .object({
    itemId: uuidSchema,
    type: transactionTypeEnum,
    quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1').max(100000),
    conditionAfter: inventoryConditionEnum.optional(),
    conditionBefore: inventoryConditionEnum.optional(),
    reference: z.string().trim().max(60).optional().or(z.literal('')),
    notes: optionalTextSchema,
    /** Required for types that consume stock. */
    recipientId: uuidSchema.optional().or(z.literal('')),
    requiresApproval: z.boolean().default(false),
  })
  .refine((v) => v.type !== 'adjustment' || v.notes, {
    message: 'Adjustments must include a reason in notes',
    path: ['notes'],
  })
  .refine((v) => v.type !== 'issuance' || !!v.recipientId, {
    message: 'Select the recipient for an issuance',
    path: ['recipientId'],
  });
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;

export const approveTransactionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export type ApproveTransactionInput = z.infer<typeof approveTransactionSchema>;

export const createStockRequestSchema = z.object({
  purpose: z.string().trim().min(3).max(2000),
  neededBy: isoDateSchema.optional().or(z.literal('')),
  items: z.array(z.object({
    itemId: uuidSchema,
    quantity: z.coerce.number().int().min(1).max(100000),
    notes: z.string().trim().max(500).optional().or(z.literal('')),
  })).min(1).max(50),
}).superRefine((request, context) => {
  const seen = new Set<string>();
  request.items.forEach((item, index) => {
    if (seen.has(item.itemId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'itemId'],
        message: 'Choose each item only once; combine its requested quantity.',
      });
    }
    seen.add(item.itemId);
  });
});
export type CreateStockRequestInput = z.infer<typeof createStockRequestSchema>;

export const decideStockRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
  approvedItems: z.array(z.object({
    requestItemId: uuidSchema,
    quantity: z.coerce.number().int().min(0).max(100000),
  })).max(50).default([]),
}).superRefine((decision, context) => {
  if (decision.decision === 'reject' && (decision.notes?.trim().length ?? 0) < 2) {
    context.addIssue({ code: 'custom', path: ['notes'], message: 'Give a reason for rejection.' });
  }
  if (decision.decision === 'approve' && !decision.approvedItems.some((item) => item.quantity > 0)) {
    context.addIssue({ code: 'custom', path: ['approvedItems'], message: 'Approve at least one unit.' });
  }
});
export type DecideStockRequestInput = z.infer<typeof decideStockRequestSchema>;

export const prepareStockIssueSchema = z.object({
  requestItemId: uuidSchema,
  quantity: z.coerce.number().int().min(1).max(100000),
});
export type PrepareStockIssueInput = z.infer<typeof prepareStockIssueSchema>;

export const cancelStockRequestSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});
export type CancelStockRequestInput = z.infer<typeof cancelStockRequestSchema>;

export const itemListQuerySchema = paginationSchema.merge(sortSchema).extend({
  search: z.string().trim().max(100).optional(),
  categoryId: uuidSchema.optional(),
  lowStock: z.coerce.boolean().optional(),
  condition: csvArraySchema,
  includeInactive: z.coerce.boolean().default(false),
});
export type ItemListQueryInput = z.infer<typeof itemListQuerySchema>;

export const transactionListQuerySchema = paginationSchema.merge(sortSchema).extend({
  itemId: uuidSchema.optional(),
  type: csvArraySchema,
  status: csvArraySchema,
  performedBy: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type TransactionListQueryInput = z.infer<typeof transactionListQuerySchema>;
