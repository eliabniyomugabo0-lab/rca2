-- ===========================================================================
-- 00012_inventory_item_images.sql
-- Item photos so staff can recognise stock at a glance in the register,
-- alerts and item detail pages. Adds a nullable storage path on items and a
-- public-read bucket (`inventory-images`) whose writes require the
-- inventory.manage permission, mirroring the avatars bucket pattern (00002 /
-- 00003). The application tolerates the pre-migration schema: selects use
-- `*` and the approval/create paths fall back gracefully until this runs.
-- Apply after 00011 (migrations are forward-only, in filename order).
-- ===========================================================================

alter table public.inventory_items
  add column if not exists image_path text
  check (image_path is null or length(image_path) <= 300);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'inventory-images', 'inventory-images', true,
  5242880, -- 5 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

drop policy if exists inventory_images_public_read on storage.objects;
create policy inventory_images_public_read on storage.objects
  for select to public
  using (bucket_id = 'inventory-images');

drop policy if exists inventory_images_manage_write on storage.objects;
create policy inventory_images_manage_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'inventory-images'
    and coalesce(public.has_permission('inventory.manage'), false)
  );

drop policy if exists inventory_images_manage_update on storage.objects;
create policy inventory_images_manage_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'inventory-images'
    and coalesce(public.has_permission('inventory.manage'), false)
  )
  with check (
    bucket_id = 'inventory-images'
    and coalesce(public.has_permission('inventory.manage'), false)
  );

drop policy if exists inventory_images_manage_delete on storage.objects;
create policy inventory_images_manage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'inventory-images'
    and coalesce(public.has_permission('inventory.manage'), false)
  );
