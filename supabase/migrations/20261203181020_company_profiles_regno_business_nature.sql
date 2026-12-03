alter table public.company_profiles
  add column if not exists new_company_reg_no text,
  add column if not exists old_company_reg_no text,
  add column if not exists business_nature jsonb default '[]'::jsonb;
