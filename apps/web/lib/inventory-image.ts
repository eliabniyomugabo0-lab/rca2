/** Storage bucket holding inventory item photos (migration 00012). */
export const INVENTORY_IMAGE_BUCKET = 'inventory-images';

/**
 * Public URL for an inventory item photo, or null when the item has no
 * photo (or no Supabase URL is configured). The bucket is public-read, so
 * plain <Image>/thumbnail rendering needs no signed URLs.
 */
export function inventoryImageUrl(imagePath: string | null | undefined): string | null {
  if (!imagePath) return null;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/storage/v1/object/public/${INVENTORY_IMAGE_BUCKET}/${imagePath}`;
}
