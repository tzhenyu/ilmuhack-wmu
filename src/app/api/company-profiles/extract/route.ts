/**
 * LLM company-profile extraction.
 * POST /api/company-profiles/extract   { company }  — company name (first
 * path segment of doc_contents rows) or "*" for every company.
 *
 * Pulls all ready doc_contents rows for the company, asks the LLM to extract
 * company-profile facts (SSM sections 1-4) from each document separately,
 * and merges the facts into one company_profiles row per company. Every
 * stored value records which file (path) provided it and that file's date.
 */
import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { ilmuModels } from "@/lib/ai/provider";

const CHANGE_TYPES = [
  "name",
  "address",
  "directors",
  "shareholders",
  "capital",
  "status",
  "other",
] as const;

const changeSchema = z.object({
  // Relevance gate for change events: true only when the document states
  // that something about the company CHANGED (resolutions, filings, notices).
  // Ordinary profile documents (a registry extract that just states facts)
  // are not changes.
  has_changes: z.boolean(),
  changes: z.array(
    z.object({
      change_type: z.enum(CHANGE_TYPES),
      old_value: z.string().nullable(),
      new_value: z.string().nullable(),
      effective_date: z.string().nullable(),
      quote: z.string().nullable(),
    }),
  ),
});

const CHANGE_SYSTEM = `You detect company CHANGE events in a document's text.
Set has_changes: true ONLY if the document states that something about the
company itself changed or will change — e.g. name change resolutions, change of
registered address notices, appointment/resignation of directors, transfers of
shares, changes of issued capital, status changes (strike-off, conversion…).
A registry extract that merely states current facts is NOT a change, even if it
mentions a former name in passing — only report a change when a document's
purpose is to record or effect the change.
For each change return:
- change_type: one of name, address, directors, shareholders, capital, status, other
- old_value / new_value: short free-text states before and after (null if not stated)
- effective_date: the real calendar date the change takes effect, formatted
  YYYY-MM-DD (convert DD-MM-YYYY), null if not stated
- quote: the verbatim sentence from the document that states the change, null if unclear
Only report what the document itself says — never infer or guess.`;

const fact = <T extends z.ZodTypeAny>(schema: T) =>
  z.object({ value: schema.nullable(), source: z.string().nullable() });

const extractionSchema = z.object({
  // Relevance gate: true only when the document actually states company
  // profile facts (e.g. an SSM company profile, annual return, profile sheet).
  // Everything else (contracts, letters, receipts…) is noise — skip it.
  is_profile_document: z.boolean(),
  company_name: fact(z.string()),
  former_name: fact(z.string()),
  name_change_date: fact(z.string()),
  old_company_reg_no: fact(z.string()),
  new_company_reg_no: fact(z.string()),
  incorporation_date: fact(z.string()),
  company_type: fact(z.string()),
  status: fact(z.string()),
  registered_address: fact(z.string()),
  business_address: fact(z.string()),
  place_of_incorporation: fact(z.string()),
  issued_capital_cash: fact(z.number()),
  issued_capital_non_cash: fact(z.number()),
  gst_no: fact(z.string()),
  date_of_annual_return: fact(z.string()),
  shares_fully_paid: fact(z.number()),
  business_nature: z.array(
    z.object({
      no: z.string().nullable(),
      description: z.string(),
      source: z.string().nullable(),
    }),
  ),
  officers: z.array(
    z.object({
      name: z.string(),
      ic_no: z.string().nullable(),
      position: z.string().nullable(),
      appointed_date: z.string().nullable(),
      source: z.string().nullable(),
    }),
  ),
  shareholders: z.array(
    z.object({
      name: z.string(),
      id_no: z.string().nullable(),
      shares: z.number().nullable(),
      source: z.string().nullable(),
    }),
  ),
  auditors: z.array(
    z.object({
      firm_no: z.string().nullable(),
      name: z.string(),
      address: z.string().nullable(),
      source: z.string().nullable(),
    }),
  ),
  // BO annexure of an annual return: legal owner == BO when the natural
  // person holds shares directly.
  beneficial_owners: z.array(
    z.object({
      name: z.string(),
      nric: z.string().nullable(),
      nationality: z.string().nullable(),
      dob: z.string().nullable(),
      address: z.string().nullable(),
      position: z.string().nullable(),
      ownership_pct: z.number().nullable(),
      type: z.string().nullable(),
      criteria: z.string().nullable(),
      date_became_bo: z.string().nullable(),
      source: z.string().nullable(),
    }),
  ),
});

type Extraction = z.infer<typeof extractionSchema>;

const SYSTEM = `You extract company profile facts from a single document's text.
First set is_profile_document: true if the document is ABOUT the company itself —
any SSM/registry filing, certificate, notice, or extract (registration application,
notice of registration, certificate of incorporation, annual return, change-of-address
notice, profile sheet) counts, even if it states only one or two facts. Contracts,
letters, invoices and other unrelated documents are noise, set it to false and leave
everything else null/empty.
Otherwise return each top-level field as {value, source} where source is the file
name/path given in the input header (copy it verbatim) and value is null when the
document does not state that fact.
Types: *_date fields must be a real calendar date formatted YYYY-MM-DD (convert
DD-MM-YYYY); issued_capital_* must be a plain number (no currency symbols or text);
old_company_reg_no / new_company_reg_no are the old and current company
registration numbers as stated on the document (use whichever the document
gives; null when not stated).
business_nature is the list of stated business activities — one entry per
activity, with its code/number in "no" and the description in "description".
gst_no is the GST / tax registration number stated on the document (return
null for "NIL" — do not return the string "NIL" as a value).
date_of_annual_return is the date the annual return was made/lodged (only
annual returns state this).
shares_fully_paid is the number of shares issued as fully paid (annual
returns, Section B).
auditors is the audit firm for the current financial year (annual returns,
Section D) — one entry per firm.
beneficial_owners come from the beneficial-ownership annexure of an annual
return — one entry per BO row, ownership_pct as a plain number, criteria as
the letters given (e.g. "A & B"), date_became_bo as YYYY-MM-DD.
Only report what the document itself says — never infer or guess.`;

const DATE_KEYS = new Set([
  "name_change_date",
  "incorporation_date",
  "date_of_annual_return",
]);
const NUMBER_KEYS = new Set([
  "issued_capital_cash",
  "issued_capital_non_cash",
  "shares_fully_paid",
]);

function parseDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  // Accept ISO or DD-MM-YYYY / DD/MM-YYYY; reject anything else
  // (e.g. "to be changed") rather than letting the DB reject the row.
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  const parts = iso ?? dmy;
  const [d1, d2, d3] = parts ? [parts[1], parts[2], parts[3]] : [null, null, null];
  // ISO order is Y-M-D; DMY order is D-M-Y.
  const y = iso ? d1 : d3;
  const mo = d2;
  const d = iso ? d3 : d1;
  if (!y || !mo || !d) return null;
  const mm = mo.padStart(2, "0");
  const dd = d.padStart(2, "0");
  const date = new Date(`${y}-${mm}-${dd}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return `${y}-${mm}-${dd}`;
}

function parseNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value.replace(/[^0-9.\-]/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

// Coerce each fact to the column type; nulls out anything that doesn't parse
// (the DB would reject e.g. date columns getting "to be changed").
function sanitizeFact(
  key: string,
  f: { value: unknown; source: string | null },
): { value: unknown; source: string | null } {
  if (f.value == null) return { value: null, source: null };
  if (DATE_KEYS.has(key)) return { value: parseDate(f.value), source: f.source };
  if (NUMBER_KEYS.has(key)) return { value: parseNumber(f.value), source: f.source };
  return f;
}

function buildPrompt(fileName: string, docDate: string | null, text: string) {
  return [
    `Source file: ${fileName}`,
    docDate ? `File date (modified): ${docDate}` : null,
    "--- DOCUMENT TEXT START ---",
    text.slice(0, 60_000),
    "--- DOCUMENT TEXT END ---",
  ]
    .filter(Boolean)
    .join("\n");
}

// Merge one document's extraction into the accumulated profile. First writer
// wins unless the new value fills a previously-null field — a simple
// deterministic rule; can be upgraded to "most recent source wins" later.
function mergeFact(
  acc: Record<string, unknown>,
  key: string,
  f: { value: unknown; source: string | null },
) {
  if (f.value == null || (Array.isArray(f.value) && f.value.length === 0)) return;
  if (acc[key] == null) {
    acc[key] = f.value;
    acc[`${key}_source`] = f.source;
  }
}

function extractCompanyFromPath(path: string) {
  const idx = path.indexOf("/");
  return idx > 0 ? path.slice(0, idx) : null;
}

async function detectChanges(
  supabase: Awaited<ReturnType<typeof createClient>>,
  uid: string,
  company: string,
  docs: { bucket: string; path: string; content: string | null; updated_at: string }[],
) {
  let detected = 0;
  for (const doc of docs) {
    if (!doc.content?.trim()) continue;
    try {
      const { object } = await generateObject({
        model: ilmuModels.mini,
        schema: changeSchema,
        system: CHANGE_SYSTEM,
        prompt: buildPrompt(doc.path, doc.updated_at, doc.content),
      });
      if (!object.has_changes) continue;

      for (const change of object.changes) {
        const effective = parseDate(change.effective_date);
        // (user_id, source_path, change_type, new_value) unique — re-running
        // extraction over the same document doesn't duplicate notifications.
        const { error } = await supabase.from("company_changes").upsert(
          {
            user_id: uid,
            company,
            change_type: change.change_type,
            old_value: change.old_value,
            new_value: change.new_value,
            effective_date: effective,
            quote: change.quote,
            source_path: doc.path,
            source_bucket: doc.bucket,
          },
          { onConflict: "user_id,source_path,change_type,new_value" },
        );
        if (error) {
          console.error("[company-changes] upsert failed:", error.message);
          continue;
        }
        detected += 1;
      }
    } catch (err) {
      // Change detection is best-effort — a failure here must not abort the
      // profile extraction.
      console.error(
        `[company-changes] detection failed for ${doc.path}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return detected;
}

async function extractForCompany(
  supabase: Awaited<ReturnType<typeof createClient>>,
  uid: string,
  company: string,
) {
  const { data: docs, error } = await supabase
    .from("doc_contents")
    .select("bucket, path, content, status, updated_at")
    .eq("company", company)
    .eq("status", "ready");
  if (error) throw new Error(error.message);

  // company_name starts null so the extracted name (from the file) wins;
  // the folder name is only a fallback if no document states it.
  const profile: Record<string, unknown> = {
    folder_name: company,
    company_name: null,
    officers: [],
    shareholders: [],
    auditors: [],
    beneficial_owners: [],
  };
  let regNo: string | null = null;
  const processed: string[] = [];

  for (const doc of docs ?? []) {
    if (!doc.content?.trim()) continue;
    const { object } = await generateObject({
      model: ilmuModels.mini,
      schema: extractionSchema,
      system: SYSTEM,
      prompt: buildPrompt(doc.path, doc.updated_at, doc.content),
    });

    // Noise gate: skip documents that aren't profile documents at all.
    if (!object.is_profile_document) continue;

    for (const key of Object.keys(extractionSchema.shape) as (keyof Extraction)[]) {
      if (
        key === "officers" ||
        key === "shareholders" ||
        key === "auditors" ||
        key === "beneficial_owners" ||
        key === "business_nature" ||
        key === "is_profile_document"
      ) {
        continue;
      }
      mergeFact(profile, key, sanitizeFact(key, object[key]));
    }
    if (object.officers.length) {
      profile.officers = [
        ...(profile.officers as never[]),
        ...object.officers.map((o) => ({
          ...o,
          appointed_date: parseDate(o.appointed_date),
        })),
      ];
    }
    if (object.shareholders.length) {
      profile.shareholders = [
        ...(profile.shareholders as never[]),
        ...object.shareholders.map((s) => ({
          ...s,
          shares: parseNumber(s.shares),
        })),
      ];
    }
    if (object.auditors.length) {
      profile.auditors = [
        ...(profile.auditors as never[]),
        ...object.auditors.map((a) => ({ ...a, source: a.source ?? doc.path })),
      ];
    }
    if (object.beneficial_owners.length) {
      profile.beneficial_owners = [
        ...(profile.beneficial_owners as never[]),
        ...object.beneficial_owners.map((b) => ({
          ...b,
          dob: parseDate(b.dob),
          ownership_pct: parseNumber(b.ownership_pct),
          date_became_bo: parseDate(b.date_became_bo),
          source: b.source ?? doc.path,
        })),
      ];
    }
    if (object.business_nature?.length) {
      profile.business_nature = [
        ...((profile.business_nature as never[]) ?? []),
        ...object.business_nature.map((n) => ({ ...n, source: n.source ?? doc.path })),
      ];
    }
    if (!regNo && object.new_company_reg_no.value) regNo = object.new_company_reg_no.value;
    processed.push(doc.path);
  }

  if (regNo) profile.new_company_reg_no = regNo;
  if (!profile.company_name) {
    // No document stated the name — fall back to the folder name.
    profile.company_name = company;
    delete profile.company_name_source;
    delete profile.company_name_source_date;
  }

  // ON CONFLICT can't use the partial unique indexes in the migration, so
  // find the existing row explicitly (by reg. no. when known, else by name)
  // and update it, or insert a new one.
  let existing: { id: string } | null = null;
  if (regNo) {
    const { data } = await supabase
      .from("company_profiles")
      .select("id")
      .eq("new_company_reg_no", regNo)
      .limit(1);
    existing = data?.[0] ?? null;
  }
  if (!existing) {
    const { data } = await supabase
      .from("company_profiles")
      .select("id")
      .eq("folder_name", company)
      .limit(1);
    existing = data?.[0] ?? null;
  }

  // The folder that just ran extraction claims the row (folder names are UI
  // labels, not identity — identity is the registration no.), and updated_at
  // is bumped manually (no DB trigger) so GET's ordering reflects freshness.
  const facts = { ...profile, folder_name: company, updated_at: new Date().toISOString() };
  const { error: upsertError } = existing
    ? await supabase.from("company_profiles").update(facts).eq("id", existing.id)
    : await supabase.from("company_profiles").insert(profile);
  if (upsertError) throw new Error(upsertError.message);

  const changesDetected = await detectChanges(supabase, uid, company, docs ?? []);

  return { company, processed: processed.length, changesDetected };
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const { company: rawCompany }: { company?: string } = await req.json().catch(() => ({}));
  if (!rawCompany) {
    return NextResponse.json(
      { error: "Pass { company: \"<folder name>\" } or \"*\" for all companies" },
      { status: 400 },
    );
  }
  // The UI may pass the folder id echoed from the file listing, which now
  // includes the user-folder prefix ("{uid}/company ab"). doc_contents rows
  // store the bare first segment after the uid, so strip it.
  const uid = auth.user.id;
  const company =
    rawCompany === "*"
      ? "*"
      : rawCompany.replace(/^\/+|\/+$/g, "").replace(new RegExp(`^${uid}/`), "");

  try {
    if (company === "*") {
      const { data: companies, error } = await supabase
        .from("doc_contents")
        .select("company")
        .eq("status", "ready")
        .not("company", "is", null);
      if (error) throw new Error(error.message);
      const names = [...new Set((companies ?? []).map((r) => r.company!))];
      const results = [];
      for (const name of names) {
        results.push(await extractForCompany(supabase, uid, name));
      }
      return NextResponse.json({ results });
    }
    return NextResponse.json(await extractForCompany(supabase, uid, company));
  } catch (err) {
    console.error("[company-profiles/extract]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Extraction failed" },
      { status: 500 },
    );
  }
}
