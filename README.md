# DocEx: AI that auto-fills company secretary paperwork

## Introduction

DocEx reads a company's filings (SSM profiles, annual returns and similar PDFs and Word files), builds a structured company profile from them, and uses that profile to fill in Word templates. You stop retyping the same company details into every form.

Built for the [ILMUcode: Jom Bina](https://hackathon.ilmu.ai) hackathon during Build Week, 1–8 Dec 2026.

### Try it

- Demo video: <https://www.youtube.com/watch?v=VWGrofyKRjo>
- Live app: <https://ilmuhack-wmu.vercel.app/>
- Repo: <https://github.com/tzhenyu/ilmuhack-wmu>
- Test login: click **Continue as guest** for a sample workspace, or sign in with your own email and password. Please don't use Google sign-in on the live app.

### Team: Wangsa Maju University

| Member | Role |
| --- | --- |
| Tan Zhen Yu | Backend and database development |
| Mohamed Mahir bin Habibullah | Frontend design development |
| Chieng Yuan Jye | Document sample preparation and user requirement gathering |
| Kong Hui Xin | Demo video preparation and testimonial interview preparation |

## Real user and problem statement

**Real user:** a manager at a company secretary agency, who generates company documents for clients and fills in the same company details every time.

> "[AI] auto retrieve data without typing manually." Would use it again "for ease of work."
> Could be better: "more options to select if the AI is confused which is correct."
>
> Feedback from our Real User, a manager at a company secretary agency ([screenshot](https://kommodo.ai/i/XTg5SINjYBL83ZSB6pOw)).

Every Sdn Bhd needs a licensed company secretary. The job is keeping each client's latest details up to date and generating documents from them. For example, when a company changes its business address, the secretary produces a resolution for every current director to sign: the new address, one option line chosen for the situation, and a signature block listing whoever is a director. Their ask ([problem statement](https://kommodo.ai/i/zUj0flCTCUR0MqrCJyUP)): a system that keeps every client's latest data and produces a Word file they only adjust slightly, one page for the boss to sign.

**Problem:** a company secretary keeps the facts about each company (name, registration numbers, incorporation date, directors, share capital, addresses) scattered across many filings. Every new form or resolution means finding those facts again and retyping them into a Word template by hand. That is slow, and a single typo in a registration number or share amount means a wrong filing.

## Solution

| Feature | What it does |
| --- | --- |
| Upload or import | Add PDF and DOCX files, or pull files and whole folders from Google Drive. Folders map to companies, and re-importing skips files that already exist. |
| Company Info | An LLM extracts a profile from each document. Every value keeps a pointer to the file it came from, so you can check it. |
| Template field discovery | Open a DOCX template and the LLM finds the fields it asks for, such as `Nominal Value of Shares \| RM 1.00`, and matches them to profile values. Matched values are offered in the editor sidebar. |
| Word editor in the browser | Edit and save templates and generated documents without leaving the app, then download the finished DOCX. |
| Custom fields | Your own key/value fields, available in every document. |
| Guided tour | A walkthrough that takes new users through the whole flow. |

### What makes it different

- **A niche problem.** Company secretary paperwork, built around Malaysian SSM filings.
- **No template tagging.** The LLM reads an ordinary DOCX and finds its fields itself.
- **Every value shows its source file**, so the secretary can check it before filing.
- **No made-up links.** A template field can only link to a known profile field, so a guess never fills a wrong value.
- **SSM quirks handled.** In `201101006232(934369-T)`, the bracketed part is the old registration number, and it is stored separately.
- **Noise filtered out.** Contracts, letters and invoices never feed the profile.

## How it works

Autofill is two separate pipelines that meet at one table:

**autofill = company extraction (what the company's facts are) + field detection (where a template wants them)**

```mermaid
flowchart LR
    subgraph A["1. Company extraction (per company folder)"]
        direction TB
        A1[PDF / DOCX filings] --> A2[Text + HTML<br/>unpdf / mammoth]
        A2 --> A3[(doc_contents)]
        A3 --> A4[LLM per document<br/>extractionSchema]
        A4 --> A5[Clean + merge]
    end
    subgraph B["2. Field detection (per template)"]
        direction TB
        B1[DOCX template] --> B2[Text, one line<br/>per table row]
        B2 --> B3[Exact match against<br/>profile values]
        B2 --> B4[LLM finds the<br/>remaining fields]
        B3 --> B5[Verify + dedupe]
        B4 --> B5
    end
    A5 --> P[(company_profiles)]
    P -. profile for the same folder .-> B3
    P -. profile_key links .-> B4
    B5 --> C[Tagged content controls<br/>in the editor]
    P --> D[Autofill]
    C --> D
    D --> E[Filled document]
```

### 1. Company extraction

Code: `src/app/api/company-profiles/extract/route.ts`, `src/lib/extraction-schema.ts`.

1. On upload, each file is converted to text and to HTML (tables kept) and stored in `doc_contents`. PDFs go through `unpdf`, DOCX through `mammoth`.
2. A company is one folder. The extract route reads every `ready` document in that folder, newest first.
3. For each document the LLM returns structured output (`generateObject`) matching `extractionSchema`. Every field is `{ value, source }`, so each value points back to the file it came from.
4. A relevance gate, `is_profile_document`, drops documents that aren't about the company, such as contracts and invoices.
5. Code cleans what the LLM returns before it is saved:
   - Dates become `YYYY-MM-DD`, and amounts become plain numbers. Anything that doesn't parse becomes `null`.
   - SSM prints registration numbers as `new(old)`, for example `201101006232(934369-T)`. The code splits them by format: 12 digits is the current number, and 7 digits plus a letter is the old one.
   - Rows like `NONE`, section headings and echoed prompt text are removed. Auditors who are really the filing's declarants are removed too.
6. Merge rule: the newest document wins. A scalar field is only set if it is still empty, so a later address change beats the incorporation address. Lists such as officers and shareholders are appended.
7. The result is saved as one `company_profiles` row per folder. Addresses are split into lines with a second small LLM call so each line can be filled on its own.

### 2. Field detection

Code: `src/app/api/templates/discover-fields/route.ts`, `src/lib/discover-text.ts`, `src/lib/profile-links.ts`.

A template has no placeholders. Field detection finds the places that should be filled.

1. The template is converted to text. Each table row becomes one line, `Label | Value`, so the label and value stay together.
2. **Deterministic pass.** Each profile value is searched for in the text, ignoring line breaks and commas. A match becomes a field tagged with the exact profile column name, such as `new_company_reg_no`. No LLM is involved, so the tag cannot be misspelled.
3. **LLM pass.** The LLM finds the remaining fields and returns, for each one:
   - `key` and `alias`: the field name and its readable label.
   - `placeholder`: the exact text in the document that the answer should replace. For an empty `DATE :` line, that is the label itself.
   - `profile_key`: which profile column or list entry (for example `officers.ic_no`, with `profile_hint` naming the person) the answer should come from. This is null when the answer won't come from the profile, such as a signing date.
4. **Verification.** An LLM suggestion is kept only if all of these hold. A wrong field corrupts the template, so the code drops doubtful ones.
   - The tag is `snake_case`.
   - The placeholder appears word for word in the document text.
   - The placeholder is not a heading or a label.
   - The span and the tag are not already used by another field.
5. `resolveProfileLink` turns each `profile_key` into the real value from the profile. Unknown keys resolve to `null`, so a made-up link never fills in a wrong value.
6. In the browser, each placeholder is found in the document and wrapped as a tagged content control. An address block becomes one control per line (`tag_line_1`, `tag_line_2`, …).

### 3. Autofill

Code: `fillAllFields` and `suggestionFor` in `src/components/drive-editor.tsx`.

When a copy of a template is opened, every field that has a stored value is filled in one pass. The template itself is never touched. For each field, the first source that has a value wins:

```mermaid
flowchart TD
    F[Field with a tag] --> S1{Link made during<br/>field detection?}
    S1 -- yes --> V[Fill the control]
    S1 -- no --> S2{Tag equals a<br/>profile column?}
    S2 -- yes --> V
    S2 -- no --> S3{Matches a custom<br/>field label?}
    S3 -- yes --> V
    S3 -- no --> S4{Tag contains<br/>'date' or 'address'?}
    S4 -- yes --> V2[Today's date, or the<br/>registered address line]
    S4 -- no --> N[Leave empty for the user]
    V2 --> V
```

The "Fill all" button in the sidebar runs the same pass, and you can change any single field by hand.

**Why two pipelines:** extraction runs once per company and is slow and costly. Detection runs once per template. After that, filling a new document for any company is just a lookup with no LLM call.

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

## Next

- **Chatbot that creates documents.** Ask in plain words, for example "change the business address for this company and make the resolution for all directors". The chatbot picks the template, creates the document and fills in the values from the company profile.

## Limitations

- Only PDF and DOCX files are accepted for upload. Only text-based PDFs are read, so scanned PDFs need OCR, which isn't built yet.
- Extraction is LLM-based, so the AI can misread a document. Check extracted values against the source document before filing.
- It extracts a fixed set of facts, built around Malaysian SSM filings.
- It fills DOCX templates only.
- So far it has been tried by one real user.
- Recent, Starred, Shared and Trash are placeholder views that reuse the bucket listing.
- Real User feedback to act on: when the AI is unsure which value is correct, show several options to pick from.
- The `company_changes` table exists, but no code uses it yet, so there are no change notifications.
- No license file yet.
