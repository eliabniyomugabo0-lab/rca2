-- Restrict signature-profile creation to the server-side enrollment action.
revoke insert on public.staff_signature_profiles from public, anon, authenticated;
drop policy if exists signature_profiles_insert on public.staff_signature_profiles;
grant insert on public.staff_signature_profiles to service_role;

-- Signature profile department identity is immutable; prevent FK-driven SET NULL.
alter table public.staff_signature_profiles
  drop constraint if exists staff_signature_profiles_department_id_fkey;

alter table public.staff_signature_profiles
  add constraint staff_signature_profiles_department_id_fkey
  foreign key (department_id)
  references public.departments (id)
  on delete restrict;
