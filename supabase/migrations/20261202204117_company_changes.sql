-- Company change events detected by the LLM extraction pass (one row per
-- detected change). Folder names are pure UI — identity comes from the
-- documents, so events store what the DOCUMENT said, never the folder name.
create table if not exists public.company_changes (
  id uuid not null default gen_random_uuid() primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Company whose folder the source document lives in (first path segment
  -- after the uid) — display grouping only.
  company text not null,
  -- One of: name, address, directors, shareholders, capital, status, other
  change_type text not null default 'other',
  -- Human-readable summary: old state → new state
  old_value text,
  new_value text,
  -- Real calendar date (YYYY-MM-DD) the change takes effect, if stated
  effective_date date,
  -- Verbatim sentence from the document supporting the change
  quote text,
  -- Where the change was stated (doc_contents path, without uid prefix)
  source_path text not null,
  source_bucket text not null default 'documents',
  -- Notifications lifecycle: unread → read; dismissed rows never resurface
  status text not null default 'unread' check (status in ('unread', 'read', 'dismissed')),
  created_at timestamptz not null default now(),
  -- Same document + same type + same new value = same event (re-extraction
  -- doesn't duplicate notifications)
  unique (user_id, source_path, change_type, new_value)
);

create index company_changes_user_status on public.company_changes (user_id, status, created_at desc);

alter table public.company_changes enable row level security;

create policy "authenticated read company_changes"
  on public.company_changes for select to authenticated using (true);
create policy "authenticated insert company_changes"
  on public.company_changes for insert to authenticated with check (true);
create policy "authenticated update company_changes"
  on public.company_changes for update to authenticated using (true);
create policy "authenticated delete company_changes"
  on public.company_changes for delete to authenticated using (true);
