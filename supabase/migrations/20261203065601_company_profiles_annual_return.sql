-- Extra columns for facts found on SSM annual returns (Section 68) that the
-- original SSM company-profile extract doesn't carry.
alter table public.company_profiles
  add column if not exists gst_no text,
  add column if not exists date_of_annual_return date,
  add column if not exists shares_fully_paid numeric,
  -- Beneficial owners from the BO annexure:
  -- [{name, nric, nationality, dob, address, position, ownership_pct,
  --   type, criteria, date_became_bo, source, source_date}]
  add column if not exists beneficial_owners jsonb default '[]',
  -- [{firm_no, name, address, source, source_date}]
  add column if not exists auditors jsonb default '[]';

alter table public.company_profiles
  add column if not exists gst_no_source text,
  add column if not exists gst_no_source_date date,
  add column if not exists date_of_annual_return_source text,
  add column if not exists date_of_annual_return_source_date date,
  add column if not exists shares_fully_paid_source text,
  add column if not exists shares_fully_paid_source_date date;
