-- Extracted text for uploaded files, linked to storage.objects by
-- (bucket, path) — Storage rows are keyed by bucket+name, so that pair is the
-- natural join key and matches the ids used by the editor/delete routes.
create table if not exists public.doc_contents (
  bucket text not null,
  path text not null,
  -- Root folder of the file path inside the bucket, treated as the company
  -- name (null for files at the bucket root). Lets NER/query group documents
  -- per company without parsing the path.
  company text,
  content text not null default '',
  status text not null default 'ready' check (status in ('ready', 'failed')),
  updated_at timestamptz not null default now(),
  primary key (bucket, path)
);

alter table public.doc_contents enable row level security;

-- Authenticated users can read/manage extracted content for the files they
-- can access (matches the authenticated policy on the documents bucket).
create policy "authenticated read doc_contents"
  on public.doc_contents for select to authenticated using (true);
create policy "authenticated insert doc_contents"
  on public.doc_contents for insert to authenticated with check (true);
create policy "authenticated update doc_contents"
  on public.doc_contents for update to authenticated using (true);
create policy "authenticated delete doc_contents"
  on public.doc_contents for delete to authenticated using (true);
