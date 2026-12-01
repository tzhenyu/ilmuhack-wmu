-- Company profiles assembled from SSM company profile PDFs (sections 1-4).
-- One row PER COMPANY (keyed by registration_no when available, else name).
-- Because facts can be scattered across multiple uploaded files, every value
-- carries its own provenance: *_source = the file that provided the value,
-- *_source_date = that file's document/print date (if stated).

create table if not exists public.company_profiles (
  id uuid primary key default gen_random_uuid(),
  -- The file-explorer folder this profile was built from (first path
  -- segment of the source files). Kept separate from company_name, which
  -- comes from the documents themselves and may differ from the folder.
  folder_name text not null,
  company_name text not null,
  registration_no text,

  -- Section 1: company information
  former_name text,
  name_change_date date,
  incorporation_date date,
  company_type text,
  status text,
  registered_address text,
  business_address text,
  postcode text,
  place_of_incorporation text,
  business_activities text[] default '{}',

  -- Section 2: capital information
  issued_capital_cash numeric,
  issued_capital_non_cash numeric,

  -- Section 3: directors & officers
  -- [{name, ic_no, position, appointed_date, source, source_date}]
  officers jsonb default '[]',

  -- Section 4: shareholders
  -- [{name, id_no, shares, source, source_date}]
  shareholders jsonb default '[]',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Provenance columns for every scalar value the parser can fill.
-- Each *_source is the storage object path of the source file within the
-- bucket (join to doc_contents on bucket+path for the raw text).
alter table public.company_profiles
  add column if not exists company_name_source text,
  add column if not exists company_name_source_date date,
  add column if not exists registration_no_source text,
  add column if not exists registration_no_source_date date,
  add column if not exists former_name_source text,
  add column if not exists former_name_source_date date,
  add column if not exists name_change_date_source text,
  add column if not exists name_change_date_source_date date,
  add column if not exists incorporation_date_source text,
  add column if not exists incorporation_date_source_date date,
  add column if not exists company_type_source text,
  add column if not exists company_type_source_date date,
  add column if not exists status_source text,
  add column if not exists status_source_date date,
  add column if not exists registered_address_source text,
  add column if not exists registered_address_source_date date,
  add column if not exists business_address_source text,
  add column if not exists business_address_source_date date,
  add column if not exists postcode_source text,
  add column if not exists postcode_source_date date,
  add column if not exists place_of_incorporation_source text,
  add column if not exists place_of_incorporation_source_date date,
  add column if not exists business_activities_source text,
  add column if not exists business_activities_source_date date,
  add column if not exists issued_capital_cash_source text,
  add column if not exists issued_capital_cash_source_date date,
  add column if not exists issued_capital_non_cash_source text,
  add column if not exists issued_capital_non_cash_source_date date;

-- Deduplication key: registration number when known, else the company name
-- (unique index only fires when registration_no is null).
create unique index if not exists company_profiles_regno_key
  on public.company_profiles (registration_no) where registration_no is not null;
create unique index if not exists company_profiles_name_key
  on public.company_profiles (lower(company_name)) where registration_no is null;

alter table public.company_profiles enable row level security;

create policy "authenticated read company_profiles"
  on public.company_profiles
  for select to authenticated
  using (true);

create policy "authenticated insert company_profiles"
  on public.company_profiles
  for insert to authenticated
  with check (true);

create policy "authenticated update company_profiles"
  on public.company_profiles
  for update to authenticated
  using (true);

create policy "authenticated delete company_profiles"
  on public.company_profiles
  for delete to authenticated
  using (true);
