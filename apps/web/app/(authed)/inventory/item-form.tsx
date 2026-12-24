'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, ImagePlus, Package } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input, Select, Textarea } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { INVENTORY_CONDITION_LABELS } from '@rca/shared';
import { INVENTORY_CONDITIONS, type InventoryItem } from '@rca/types';
import {
  createItemSchema,
  updateItemSchema,
  type CreateItemInput,
  type UpdateItemInput,
} from '@rca/validation';
import { createClient } from '@/lib/supabase/client';
import { INVENTORY_IMAGE_BUCKET, inventoryImageUrl } from '@/lib/inventory-image';
import { createItemAction, updateItemAction, type ActionResult } from './actions';

export interface CategoryOption {
  id: string;
  name: string;
}

/**
 * Create / edit inventory item form (FR-05).
 *
 * Validation runs client-side for immediate feedback and again inside the
 * server action — the server copy is the one that counts. Quantity appears
 * only when creating: after that stock moves exclusively through recorded
 * movements (the database enforces it).
 */
export function InventoryForm({
  mode,
  item,
  categories,
  onDone,
  onCancel,
}: {
  mode: 'create' | 'edit';
  item?: InventoryItem;
  categories: CategoryOption[];
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverDetails, setServerDetails] = useState<Record<string, string[]> | undefined>(
    undefined,
  );
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(() =>
    item?.image_path ? inventoryImageUrl(item.image_path) : null,
  );
  const [removeImage, setRemoveImage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const pickImage = (file: File | null) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setServerError('Item photo must be a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setServerError('Item photo must be 5 MB or smaller.');
      return;
    }
    setServerError(null);
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
    setRemoveImage(false);
  };

  const clearImage = () => {
    setImageFile(null);
    setImagePreview(null);
    setRemoveImage(true);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const uploadImageIfNeeded = async (): Promise<string | undefined> => {
    if (!imageFile) return undefined;
    const ext = imageFile.type === 'image/png' ? 'png' : imageFile.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `items/${crypto.randomUUID()}.${ext}`;
    const supabase = createClient();
    const { error } = await supabase.storage
      .from(INVENTORY_IMAGE_BUCKET)
      .upload(path, imageFile, { contentType: imageFile.type });
    if (error) {
      throw new Error(
        /bucket/i.test(error.message)
          ? 'Photo storage is not set up yet (migration 00012 pending). Apply the pending migrations, then try again.'
          : error.message,
      );
    }
    return path;
  };

  const isEdit = mode === 'edit' && item;

  const createForm = useForm<z.input<typeof createItemSchema>, any, CreateItemInput>({
    resolver: zodResolver(createItemSchema),
    defaultValues: {
      name: '',
      code: '',
      categoryId: '',
      quantity: 0,
      unit: '',
      minimumStock: 0,
      condition: 'good',
      location: '',
      notes: '',
    },
  });

  const editForm = useForm<z.input<typeof updateItemSchema>, any, UpdateItemInput>({
    resolver: zodResolver(updateItemSchema),
    defaultValues: {
      name: item?.name ?? '',
      code: item?.code ?? '',
      categoryId: item?.category_id ?? '',
      unit: item?.unit ?? '',
      minimumStock: item?.minimum_stock ?? 0,
      condition: item?.condition ?? 'good',
      location: item?.location ?? '',
      notes: item?.notes ?? '',
      isActive: item?.is_active ?? true,
    },
  });

  /** Server-side field errors are merged over the client-side messages. */
  const errorFor = (key: string, client?: string): string | undefined =>
    client ?? serverDetails?.[key]?.[0];
  const hasError = (key: string, client?: unknown): boolean =>
    !!client || !!serverDetails?.[key];

  const handleResult = (result: ActionResult) => {
    if (!result.ok) {
      setServerError(result.error?.message ?? 'Something went wrong.');
      setServerDetails(result.error?.details);
      return false;
    }
    setServerError(null);
    setServerDetails(undefined);
    onDone?.();
    router.refresh();
    return true;
  };

  const onCreateSubmit = async (values: CreateItemInput) => {
    try {
      const uploadedPath = await uploadImageIfNeeded();
      handleResult(await createItemAction({ ...values, imagePath: uploadedPath ?? '' }));
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Photo upload failed.');
    }
  };

  const onEditSubmit = async (values: UpdateItemInput) => {
    if (!item) return;
    try {
      const uploadedPath = await uploadImageIfNeeded();
      handleResult(
        await updateItemAction(item.id, {
          ...values,
          imagePath: uploadedPath ?? (removeImage ? '' : undefined),
        }),
      );
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Photo upload failed.');
    }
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

  const categoryField = (form: typeof createForm | typeof editForm) => {
    // Create/edit useForm instances don't share a value type, so their
    // register signatures don't unify — narrow to the create form's (both
    // schemas declare `categoryId`).
    const register = form.register as typeof createForm.register;
    return (
      <Field
        id="categoryId"
        label="Category"
        error={errorFor('categoryId', form.formState.errors.categoryId?.message)}
      >
        <Select id="categoryId" {...register('categoryId')}>
          <option value="">No category</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </Select>
      </Field>
    );
  };

  const imagePicker = (
    <Field
      id="itemImage"
      label="Item photo (optional)"
      hint="JPEG, PNG or WebP up to 5 MB — helps staff recognise the item at a glance"
    >
      <div className="flex items-center gap-3">
        <span className="relative flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted">
          {imagePreview ? (
            <Image src={imagePreview} alt="Item photo preview" fill sizes="112px" className="object-cover" />
          ) : (
            <Package className="h-7 w-7 text-muted-foreground" aria-hidden />
          )}
        </span>
        <span className="flex flex-col items-start gap-1.5">
          <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus className="h-4 w-4" aria-hidden />
            {imagePreview ? 'Change photo' : 'Choose photo'}
          </Button>
          {imagePreview && (
            <Button type="button" variant="ghost" size="sm" onClick={clearImage}>
              Remove photo
            </Button>
          )}
        </span>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          aria-label="Upload item photo"
          onChange={(e) => pickImage(e.target.files?.[0] ?? null)}
        />
      </div>
    </Field>
  );

  if (isEdit) {
    return (
      <form onSubmit={editForm.handleSubmit(onEditSubmit)} noValidate className="space-y-4">
        {errorBanner}

        <p className="rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-muted-foreground">
          Stock quantity is changed by recording a movement, not by editing the item.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="name" label="Item name" error={errorFor('name', editForm.formState.errors.name?.message)} required>
            <Input
              id="name"
              invalid={hasError('name', editForm.formState.errors.name)}
              {...editForm.register('name')}
            />
          </Field>
          <Field id="code" label="Item code" error={errorFor('code', editForm.formState.errors.code?.message)} required>
            <Input
              id="code"
              placeholder="e.g. KG-001"
              invalid={hasError('code', editForm.formState.errors.code)}
              {...editForm.register('code')}
            />
          </Field>
          {categoryField(editForm)}
          <Field id="unit" label="Unit" error={errorFor('unit', editForm.formState.errors.unit?.message)} required>
            <Input
              id="unit"
              placeholder="e.g. ball, kit bag"
              invalid={hasError('unit', editForm.formState.errors.unit)}
              {...editForm.register('unit')}
            />
          </Field>
          <Field
            id="minimumStock"
            label="Minimum stock"
            hint="Low-stock alerts start at this level"
            error={errorFor('minimumStock', editForm.formState.errors.minimumStock?.message)}
          >
            <Input
              id="minimumStock"
              type="number"
              min={0}
              step={1}
              invalid={hasError('minimumStock', editForm.formState.errors.minimumStock)}
              {...editForm.register('minimumStock')}
            />
          </Field>
          <Field id="condition" label="Condition" error={errorFor('condition', editForm.formState.errors.condition?.message)}>
            <Select id="condition" {...editForm.register('condition')}>
              {INVENTORY_CONDITIONS.map((condition) => (
                <option key={condition} value={condition}>
                  {INVENTORY_CONDITION_LABELS[condition]}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="location" label="Location" error={errorFor('location', editForm.formState.errors.location?.message)}>
            <Input id="location" placeholder="e.g. Store room A" {...editForm.register('location')} />
          </Field>
        </div>

        {imagePicker}

        <Field id="notes" label="Notes" error={errorFor('notes', editForm.formState.errors.notes?.message)}>
          <Textarea id="notes" rows={3} placeholder="Anything worth remembering about this item" {...editForm.register('notes')} />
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
        <Field id="name" label="Item name" error={errorFor('name', createForm.formState.errors.name?.message)} required>
          <Input
            id="name"
            invalid={hasError('name', createForm.formState.errors.name)}
            {...createForm.register('name')}
          />
        </Field>
        <Field id="code" label="Item code" error={errorFor('code', createForm.formState.errors.code?.message)} required>
          <Input
            id="code"
            placeholder="e.g. KG-001"
            invalid={hasError('code', createForm.formState.errors.code)}
            {...createForm.register('code')}
          />
        </Field>
        {categoryField(createForm)}
        <Field id="quantity" label="Opening quantity" error={errorFor('quantity', createForm.formState.errors.quantity?.message)}>
          <Input
            id="quantity"
            type="number"
            min={0}
            step={1}
            invalid={hasError('quantity', createForm.formState.errors.quantity)}
            {...createForm.register('quantity')}
          />
        </Field>
        <Field id="unit" label="Unit" error={errorFor('unit', createForm.formState.errors.unit?.message)} required>
          <Input
            id="unit"
            placeholder="e.g. ball, kit bag"
            invalid={hasError('unit', createForm.formState.errors.unit)}
            {...createForm.register('unit')}
          />
        </Field>
        <Field
          id="minimumStock"
          label="Minimum stock"
          hint="Low-stock alerts start at this level"
          error={errorFor('minimumStock', createForm.formState.errors.minimumStock?.message)}
        >
          <Input
            id="minimumStock"
            type="number"
            min={0}
            step={1}
            invalid={hasError('minimumStock', createForm.formState.errors.minimumStock)}
            {...createForm.register('minimumStock')}
          />
        </Field>
        <Field id="condition" label="Condition" error={errorFor('condition', createForm.formState.errors.condition?.message)}>
          <Select id="condition" {...createForm.register('condition')}>
            {INVENTORY_CONDITIONS.map((condition) => (
              <option key={condition} value={condition}>
                {INVENTORY_CONDITION_LABELS[condition]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="location" label="Location" error={errorFor('location', createForm.formState.errors.location?.message)}>
          <Input id="location" placeholder="e.g. Store room A" {...createForm.register('location')} />
        </Field>
      </div>

      {imagePicker}

      <Field id="notes" label="Notes" error={errorFor('notes', createForm.formState.errors.notes?.message)}>
        <Textarea id="notes" rows={3} placeholder="Anything worth remembering about this item" {...createForm.register('notes')} />
      </Field>

      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" loading={createForm.formState.isSubmitting}>
          Create item
        </Button>
      </div>
    </form>
  );
}
