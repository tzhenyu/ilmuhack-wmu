-- User-defined (manual) profile fields, kept apart from the LLM-extracted
-- company_profiles columns. One row per (user, company folder, label).
-- The editor's template-fields sidebar lists these as fillable fields.

create table if not exists public.custom_profile_fields (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Bare company folder name (matches company_profiles.folder_name usage).
  company text not null,
  label text not null,
  value text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Same label can't repeat for one company per user.
create unique index if not exists custom_profile_fields_unique_label
  on public.custom_profile_fields (user_id, company, lower(label));

alter table public.custom_profile_fields enable row level security;

create policy "authenticated read custom_profile_fields"
  on public.custom_profile_fields
  for select to authenticated
  using (true);

create policy "authenticated insert custom_profile_fields"
  on public.custom_profile_fields
  for insert to authenticated
  with check (true);

create policy "authenticated update custom_profile_fields"
  on public.custom_profile_fields
  for update to authenticated
  using (true);

create policy "authenticated delete custom_profile_fields"
  on public.custom_profile_fields
  for delete to authenticated
  using (true);
