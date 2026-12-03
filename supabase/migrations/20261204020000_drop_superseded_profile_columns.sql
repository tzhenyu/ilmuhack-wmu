-- Remove superseded columns: registration_no (replaced by new/old_company_reg_no),
-- business_activities (replaced by business_nature jsonb), postcode
-- (superseded by *.post_code inside registered_address/business_address jsonb).
drop index if exists public.company_profiles_regno_key;

alter table public.company_profiles
  drop column if exists registration_no,
  drop column if exists registration_no_source,
  drop column if exists registration_no_source_date,
  drop column if exists business_activities,
  drop column if exists business_activities_source,
  drop column if exists business_activities_source_date,
  drop column if exists postcode,
  drop column if exists postcode_source,
  drop column if exists postcode_source_date;
