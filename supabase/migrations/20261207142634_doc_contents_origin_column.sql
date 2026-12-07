-- Track where a document came from: 'upload' (uploaded or blank doc) or
-- 'generated' (copied from a template via createFromTemplate).
alter table public.doc_contents
  add column if not exists origin text not null default 'upload';

-- Backfill: template copies are named "From <template>" by createFromTemplate.
update public.doc_contents
set origin = 'generated'
where bucket = 'documents'
  and path ~ '(^|/)[Ff]rom .+\.docx$';
