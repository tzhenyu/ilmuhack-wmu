# DocEx: AI that auto-fills company secretary paperwork

## Introduction

DocEx reads a company's filings (SSM profiles, annual returns and similar PDFs and Word files), builds a structured company profile from them, and uses that profile to fill in Word templates. You stop retyping the same company details into every form.

Built for the [ILMUcode: Jom Bina](https://hackathon.ilmu.ai) hackathon during Build Week, 1–8 Dec 2026.

## Real user and problem statement

**Real user:** a manager at a company secretary agency, who generates company documents for clients and fills in the same company details every time.

> "[AI] auto retrieve data without typing manually." Would use it again "for ease of work."
> Could be better: "more options to select if the AI is confused which is correct."
>
> Feedback from our Real User, a manager at a company secretary agency.

**Problem:** a company secretary keeps the facts about each company (name, registration numbers, incorporation date, directors, share capital, addresses) scattered across many filings. Every new form or resolution means finding those facts again and retyping them into a Word template by hand. That is slow, and a single typo in a registration number or share amount means a wrong filing.

## Solution

| Feature | What it does |
| --- | --- |
| Upload or import | Add PDF and DOCX files, or pull files and whole folders from Google Drive. Folders map to companies, and re-importing skips files that already exist. |
| Company Info | An LLM extracts a profile from each document. Every value keeps a pointer to the file it came from, so you can check it. |
| Template field discovery | Open a DOCX template and the LLM finds the fields it asks for, such as `Nominal Value of Shares \| RM 1.00`, and matches them to profile values. Matched values are offered in the editor sidebar. |
| Word editor in the browser | Edit and save templates and generated documents without leaving the app. |
| Custom fields | Your own key/value fields, available in every document. |
## Stack

| Layer | Technology |
| --- | --- |
| Framework | Next.js 16 (App Router), React 19 |
| Styling | Tailwind CSS 4, shadcn/ui, Base UI |
| Database, auth, files | Supabase (Postgres, Auth, Storage) |
| AI | Vercel AI SDK with [Ilmu AI](https://docs.ilmu.ai) (`ilmu-mini-v3.3` for extraction and field discovery) |
| Document editing | SuperDoc (DOCX) |
| Text extraction | `unpdf` (PDF), `mammoth` (DOCX) |
| Integrations | Google Drive API |
| Tests | Vitest, Node test runner |

## Quick start

You need Node 20.9+, a [Supabase](https://supabase.com) project, and an [Ilmu AI](https://docs.ilmu.ai) API key.

1. Install and copy the env file:

   ```bash
   npm install
   cp .env.example .env
   ```

2. Fill in `.env`: `ILMU_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are required. The `GOOGLE_DRIVE_*` values are optional and keep Drive access alive between sessions.

3. Set up Supabase:
   - Create a private Storage bucket named `documents`.
   - Add a Storage policy so users can use their own `{uid}/` folder. I haven't run this SQL against a live project:

     ```sql
     create policy "own folder in documents"
       on storage.objects for all to authenticated
       using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text)
       with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
     ```

   - Run this SQL in the SQL editor, in this order:
     1. `supabase/doc_contents.sql`
     2. `supabase/migrations/company_profiles.sql`
     3. The dated files in `supabase/migrations/`, in filename order
   - Optional, for Drive import: enable the Google provider in Supabase Auth. DocEx asks for the `https://www.googleapis.com/auth/drive` scope.

4. Run it:

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) and sign in with email and password, Google, or **Continue as guest**. The guest button signs in as `test@example.com`, so create that user in Supabase first.

Tests: `npx vitest run`, and `node --test tests/drive-regression.cjs` for the offline Drive checks.

## Limitations

- Only PDF and DOCX files are accepted for upload.
- Extraction is LLM-based, so check extracted values against the source document before filing.
- Recent, Starred, Shared and Trash are placeholder views that reuse the bucket listing.
- Real User feedback to act on: when the AI is unsure which value is correct, show several options to pick from.
- The `company_changes` table exists, but no code uses it yet, so there are no change notifications.
- No license file yet.
