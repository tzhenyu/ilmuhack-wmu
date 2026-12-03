-- mergeFact writes {key}_source / {key}_source_date for every scalar fact,
-- so the reg-no columns added in 20261203181020 need matching provenance
-- columns or the extract upsert fails on the schema cache.
alter table public.company_profiles
  add column if not exists new_company_reg_no_source text;
alter table public.company_profiles
  add column if not exists old_company_reg_no_source text;
alter table public.company_profiles
  add column if not exists business_nature_source text;
