'use server';

/**
 * Inventory management server actions (FR-05).
 *
 * Stock safety rules enforced here (and again by the database):
 *  - quantity may only move through an `inventory_transactions` row, so item
 *    updates never touch `quantity`;
 *  - approved transactions are immutable — corrections are new transactions;
 *  - `adjustment` and `disposal` always enter the approval queue.
 *
 * Return type is a discriminated `ActionResult` so forms can render
 * alert banners and field-level errors without parsing exceptions.
 */

import { revalidatePath } from 'next/cache';
import { requiresApprovalByDefault, wouldGoNegative } from '@rca/shared';
import { requirePermission } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { ZodType } from 'zod';
import {
  approveTransactionSchema,
  cancelStockRequestSchema,
  createStockRequestSchema,
  decideStockRequestSchema,
  prepareStockIssueSchema,
  createItemSchema,
  createTransactionSchema,
  updateItemSchema,
  zodErrorDetails,
} from '@rca/validation';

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

/** Create an inventory item. */
export async function createItemAction(input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('inventory.manage');

    const parsed = validate(createItemSchema, input);
    if (!parsed.ok) return parsed.result;
    const values = parsed.value;

    const supabase = await createClient();
    const payload: Record<string, unknown> = {
      name: values.name,
      code: values.code,
      category_id: values.categoryId || null,
      // The quantity guard trigger only fires on UPDATE: creation seeds the
      // starting balance, every later movement must be a transaction row.
      quantity: values.quantity,
      unit: values.unit,
      minimum_stock: values.minimumStock,
      condition: values.condition,
      location: values.location || null,
      notes: values.notes || null,
    };
    if (values.imagePath) payload.image_path = values.imagePath;

    let { data, error } = await supabase
      .from('inventory_items')
      .insert(payload)
      .select('id')
      .single();

    // Pre-migration-00012 databases have no image_path column: retry without
    // the photo so the item is still created, and tell the user why the
    // photo was not saved.
    if (error && payload.image_path && /image_path/.test(error.message)) {
      delete payload.image_path;
      ({ data, error } = await supabase
        .from('inventory_items')
        .insert(payload)
        .select('id')
        .single());
      if (!error) {
        revalidatePath('/inventory');
        return fail(
          'Item created, but its photo could not be saved because database migration 00012 has not been applied yet. Apply the pending migrations, then edit the item to add the photo.',
        );
      }
    }

    if (error) {
      if (error.code === '23505') {
        return fail('An item with that code already exists.', {
          code: ['This item code is already in use.'],
        });
      }
      return fail(error.message || 'Could not create the item.');
    }

    revalidatePath('/inventory');
    return succeed(data?.id);
  } catch (error) {
    return toFailure(error, 'Could not create the inventory item. Please try again.');
  }
}

/** Update an item's descriptive fields. Quantity is never writable here. */
export async function updateItemAction(itemId: string, input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('inventory.manage');

    const parsed = validate(updateItemSchema, input);
    if (!parsed.ok) return parsed.result;
    const values = parsed.value;

    const payload: Record<string, unknown> = {};
    if (values.name !== undefined) payload.name = values.name;
    if (values.code !== undefined) payload.code = values.code;
    if (values.categoryId !== undefined) payload.category_id = values.categoryId || null;
    if (values.unit !== undefined) payload.unit = values.unit;
    if (values.minimumStock !== undefined) payload.minimum_stock = values.minimumStock;
    if (values.condition !== undefined) payload.condition = values.condition;
    if (values.location !== undefined) payload.location = values.location || null;
    if (values.notes !== undefined) payload.notes = values.notes || null;
    if (values.imagePath !== undefined) payload.image_path = values.imagePath || null;
    if (values.isActive !== undefined) payload.is_active = values.isActive;

    // `quantity` is deliberately absent — the database rejects direct stock
    // edits; record a movement instead.
    if (Object.keys(payload).length === 0) return succeed(itemId);

    const supabase = await createClient();
    let { data, error } = await supabase
      .from('inventory_items')
      .update(payload)
      .eq('id', itemId)
      .select('id')
      .single();

    // Pre-migration-00012 fallback (see createItemAction): save everything
    // except the photo, then explain why the photo was skipped.
    if (error && 'image_path' in payload && /image_path/.test(error.message)) {
      delete payload.image_path;
      if (Object.keys(payload).length === 0) {
        return fail(
          'The photo could not be saved because database migration 00012 has not been applied yet. Apply the pending migrations, then try again.',
        );
      }
      ({ data, error } = await supabase
        .from('inventory_items')
        .update(payload)
        .eq('id', itemId)
        .select('id')
        .single());
      if (!error) {
        revalidatePath('/inventory');
        revalidatePath(`/inventory/${itemId}`);
        return fail(
          'Changes saved, but the photo could not be saved because database migration 00012 has not been applied yet. Apply the pending migrations, then edit the item to add the photo.',
        );
      }
    }

    if (error) {
      if (error.code === 'PGRST116') return fail('That inventory item no longer exists.');
      if (error.code === '23505') {
        return fail('An item with that code already exists.', {
          code: ['This item code is already in use.'],
        });
      }
      return fail(error.message || 'Could not update the item.');
    }

    revalidatePath('/inventory');
    revalidatePath(`/inventory/${itemId}`);
    return succeed(data?.id);
  } catch (error) {
    return toFailure(error, 'Could not update the inventory item.');
  }
}

/**
 * Record a stock movement.
 *
 * The schema already rejects an issuance without a recipient and an
 * adjustment without notes; this action adds the stock pre-flight so an
 * over-issue is reported immediately instead of after the database rejects
 * the insert.
 */
export async function createTransactionAction(input: unknown): Promise<ActionResult> {
  try {
    const session = await requirePermission('inventory.transaction');

    const parsed = validate(createTransactionSchema, input);
    if (!parsed.ok) return parsed.result;
    const values = parsed.value;

    const supabase = await createClient();

    const { data: item, error: itemError } = await supabase
      .from('inventory_items')
      .select('id, name, quantity, unit, condition')
      .eq('id', values.itemId)
      .maybeSingle();

    if (itemError) return fail(itemError.message);
    if (!item) return fail('That inventory item no longer exists.');

    if (wouldGoNegative(item.quantity, values.type, values.quantity)) {
      return fail(
        `Insufficient stock for ${item.name}: ${item.quantity} ${item.unit} available, ` +
          `${values.quantity} requested.`,
      );
    }

    // Adjustments and disposals always need a second pair of eyes, whatever
    // the checkbox claimed (rule documented in @rca/validation).
    const needsApproval =
      values.requiresApproval || requiresApprovalByDefault(values.type);
    const status = needsApproval ? 'pending' : 'approved';

    // `inventory_transactions` has no recipient column, so the resolved
    // member is appended to the notes trail to keep issuances traceable.
    let notes = values.notes || null;
    if (values.type === 'issuance' && values.recipientId) {
      const { data: recipient } = await supabase
        .from('profiles')
        .select('first_name, last_name, email')
        .eq('id', values.recipientId)
        .maybeSingle();

      const described = recipient
        ? `${recipient.first_name} ${recipient.last_name} <${recipient.email}>`
        : values.recipientId;
      notes = notes ? `${notes}\nIssued to: ${described}` : `Issued to: ${described}`;
    }

    const { error } = await supabase.from('inventory_transactions').insert({
      item_id: values.itemId,
      type: values.type,
      quantity: values.quantity,
      // Captured server-side so history reflects the item as it was, not as
      // the form guessed it to be.
      condition_before: item.condition,
      condition_after: values.conditionAfter ?? null,
      status,
      reference: values.reference || null,
      notes,
      performed_by: session.id,
    });

    if (error) return fail(error.message || 'Could not record the movement.');

    revalidatePath('/inventory');
    revalidatePath(`/inventory/${values.itemId}`);
    return succeed();
  } catch (error) {
    return toFailure(error, 'Could not record the stock movement. Please try again.');
  }
}

/** Approve or reject a pending transaction (FR-05 approval queue). */
export async function approveTransactionAction(
  transactionId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const session = await requirePermission('inventory.approve');

    const parsed = validate(approveTransactionSchema, input);
    if (!parsed.ok) return parsed.result;
    const { decision, notes } = parsed.value;

    const supabase = await createClient();

    // `stock_request_item_id` arrived with migration 00010 (stock requests).
    // On projects still at the earlier schema the column does not exist and
    // the combined select fails outright, which would break every approval;
    // fall back to the core columns — every transaction is then treated as a
    // legacy one with no stock-request line (the stricter path below).
    let { data: transaction, error: readError } = await supabase
      .from('inventory_transactions')
      .select('id, status, item_id, notes, type, stock_request_item_id')
      .eq('id', transactionId)
      .maybeSingle();

    if (readError && /stock_request_item_id/.test(readError.message)) {
      const retry = await supabase
        .from('inventory_transactions')
        .select('id, status, item_id, notes, type')
        .eq('id', transactionId)
        .maybeSingle();
      transaction = retry.data as unknown as typeof transaction;
      readError = retry.error;
    }

    if (readError) return fail(readError.message);
    if (!transaction) return fail('That transaction no longer exists.');
    const stockRequestItemId =
      (transaction as { stock_request_item_id?: string | null }).stock_request_item_id ?? null;
    if (transaction.status !== 'pending') {
      return fail('This transaction has already been decided.');
    }
    if (transaction.type === 'issuance' && stockRequestItemId) {
      return fail(
        decision === 'approve'
          ? 'The named recipient must confirm receipt of a prepared request issue.'
          : 'The stock officer who prepared this issue must cancel it with a reason.',
      );
    }
    if (
      decision === 'approve' &&
      transaction.type === 'issuance' &&
      !stockRequestItemId
    ) {
      return fail('This legacy issue has no approved stock request. Reject it and create a stock request instead.');
    }

    const payload: Record<string, unknown> = {
      status: decision === 'approve' ? 'approved' : 'rejected',
    };
    if (decision === 'approve') payload.approved_by = session.id;

    const review = notes?.trim();
    if (review) {
      payload.notes = transaction.notes
        ? `${transaction.notes}\nReview: ${review}`
        : `Review: ${review}`;
    }

    // The pending guard is repeated as a filter: two approvers must never
    // race the same row (the second read then sees a decided transaction).
    const { data, error } = await supabase
      .from('inventory_transactions')
      .update(payload)
      .eq('id', transactionId)
      .eq('status', 'pending')
      .select('id');

    if (error) return fail(error.message || 'Could not save the decision.');
    if (!data || data.length === 0) {
      return fail('This transaction has already been decided.');
    }

    revalidatePath('/inventory');
    revalidatePath(`/inventory/${transaction.item_id}`);
    return succeed(transaction.id);
  } catch (error) {
    return toFailure(error, 'Could not decide the transaction. Please try again.');
  }
}

export async function createStockRequestAction(input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('inventory.request.create');
    const parsed = validate(createStockRequestSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc('create_inventory_stock_request', {
      p_purpose: parsed.value.purpose,
      p_needed_by: parsed.value.neededBy || null,
      p_department_id: null,
      p_items: parsed.value.items.map((item) => ({
        item_id: item.itemId,
        variant_id: null,
        quantity: item.quantity,
        notes: item.notes || null,
      })),
    });
    if (error) return fail(error.message || 'Could not submit the stock request.');

    revalidatePath('/inventory');
    revalidatePath('/inventory/requests');
    return succeed(String(data));
  } catch (error) {
    return toFailure(error, 'Could not submit the stock request.');
  }
}

export async function decideStockRequestAction(
  requestId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    await requirePermission('inventory.approve');
    const parsed = validate(decideStockRequestSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { error } = await supabase.rpc('decide_inventory_stock_request', {
      p_request_id: requestId,
      p_decision: parsed.value.decision,
      p_notes: parsed.value.notes || null,
      p_approved_items: parsed.value.approvedItems.map((item) => ({
        request_item_id: item.requestItemId,
        quantity: item.quantity,
      })),
    });
    if (error) return fail(error.message || 'Could not decide the stock request.');

    revalidatePath('/inventory');
    revalidatePath('/inventory/requests');
    return succeed(requestId);
  } catch (error) {
    return toFailure(error, 'Could not decide the stock request.');
  }
}

export async function prepareStockIssueAction(input: unknown): Promise<ActionResult> {
  try {
    await requirePermission('inventory.transaction');
    const parsed = validate(prepareStockIssueSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc('prepare_inventory_stock_issue', {
      p_request_item_id: parsed.value.requestItemId,
      p_quantity: parsed.value.quantity,
    });
    if (error) return fail(error.message || 'Could not prepare the issue.');

    revalidatePath('/inventory');
    revalidatePath('/inventory/requests');
    return succeed(String(data));
  } catch (error) {
    return toFailure(error, 'Could not prepare the stock issue.');
  }
}

export async function confirmStockReceiptAction(transactionId: string): Promise<ActionResult> {
  try {
    await requirePermission('inventory.view');
    const supabase = await createClient();
    const { error } = await supabase.rpc('confirm_inventory_stock_receipt', {
      p_transaction_id: transactionId,
    });
    if (error) return fail(error.message || 'Could not confirm receipt.');

    revalidatePath('/inventory');
    revalidatePath('/inventory/requests');
    return succeed(transactionId);
  } catch (error) {
    return toFailure(error, 'Could not confirm receipt.');
  }
}

export async function cancelPreparedStockIssueAction(
  transactionId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    await requirePermission('inventory.transaction');
    const parsed = validate(cancelStockRequestSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { error } = await supabase.rpc('cancel_inventory_prepared_issue', {
      p_transaction_id: transactionId,
      p_reason: parsed.value.reason,
    });
    if (error) return fail(error.message || 'Could not cancel the prepared issue.');

    revalidatePath('/inventory');
    revalidatePath('/inventory/requests');
    return succeed(transactionId);
  } catch (error) {
    return toFailure(error, 'Could not cancel the prepared issue.');
  }
}

export async function cancelStockRequestAction(
  requestId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    await requirePermission('inventory.request.create');
    const parsed = validate(cancelStockRequestSchema, input);
    if (!parsed.ok) return parsed.result;

    const supabase = await createClient();
    const { error } = await supabase.rpc('cancel_inventory_stock_request', {
      p_request_id: requestId,
      p_reason: parsed.value.reason,
    });
    if (error) return fail(error.message || 'Could not cancel the stock request.');

    revalidatePath('/inventory');
    revalidatePath('/inventory/requests');
    return succeed(requestId);
  } catch (error) {
    return toFailure(error, 'Could not cancel the stock request.');
  }
}
