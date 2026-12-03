-- Custom profile fields are global per user, not scoped to a company
-- folder (they show up in every document).
alter table public.custom_profile_fields
  alter column company drop not null;

-- Same label can't repeat per user (was user_id+company+label).
drop index if exists public.custom_profile_fields_unique_label;
create unique index if not exists custom_profile_fields_unique_label
  on public.custom_profile_fields (user_id, lower(label));
