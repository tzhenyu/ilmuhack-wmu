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
import { extractionSchema } from "@/lib/extraction-schema";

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


type Extraction = z.infer<typeof extractionSchema>;

const SYSTEM = `You extract company profile facts from a single document's text.
First set is_profile_document: true if the document is ABOUT the company itself —
any SSM/registry filing, certificate, notice, or extract counts, even if it
states only one or two facts. Contracts, letters, invoices and other unrelated
documents are noise, set it to false and leave everything else null/empty.
Otherwise return each top-level field as {value, source} where source is the file
name/path given in the input header (copy it verbatim) and value is null when the
document does not state that fact.
Only report what the document itself says — never infer or guess. Each field's
description tells you exactly what belongs in it; when two fields look similar
(e.g. old vs new registration number, registered vs business address, officers
vs auditors) match the value to the field whose description fits it.
All dates are converted to YYYY-MM-DD; all amounts/counts are plain numbers
without currency symbols or commas.`;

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
// SSM tables use a literal "NONE" row to mean "nothing stated" — never
// store it as a person/entity. Checked at merge time because the LLM can
// still copy the row verbatim despite the schema instruction.
const isNoneRow = (name: string | null | undefined) =>
  /^\s*(null|unknown|none|nil|n\/a|-|—)?\s*$/i.test(name ?? "");

// SSM printouts write the registration number as new(old), e.g.
// "201101006232(934369-T)" or "202501026104 (1627517 M)". The LLM files the
// whole compound string under one field, or (worse) copies just the bracketed
// old number as the current one. Normalize every candidate the model emits,
// then classify by SSM format rules:
//   new format (2016+): 12 digits, e.g. 201101006232, 202501026104
//   old format (pre-2016): 7 digits + suffix, e.g. 934369-T, 1627517 M
function normalizeRegNo(raw: {
  value: unknown;
  source: string | null;
}): { new_company_reg_no: string | null; old_company_reg_no: string | null } {
  const NEW = /^\d{12}$/;
  const OLD = /^\d{6,7}[\s-]?[A-Z]$/i;
  const s = typeof raw.value === "string" ? raw.value.trim() : "";
  if (!s || isNoneRow(s)) return { new_company_reg_no: null, old_company_reg_no: null };
  const m = s.match(/^(.+?)\s*[({[]\s*([^)}\]]+?)\s*[)}\]]$/);
  if (!m) {
    if (NEW.test(s)) return { new_company_reg_no: s, old_company_reg_no: null };
    if (OLD.test(s)) return { new_company_reg_no: null, old_company_reg_no: s };
    // Unrecognizable — keep as the new number only if it looks like a bare ID.
    return /^[A-Z0-9-]{5,20}$/i.test(s) && s.includes("-")
      ? { new_company_reg_no: null, old_company_reg_no: s }
      : { new_company_reg_no: s, old_company_reg_no: null };
  }
  const a = m[1].trim();
  const b = m[2].trim();
  // New format is authoritative for the current number; the other part is old.
  if (NEW.test(a)) return { new_company_reg_no: a, old_company_reg_no: b };
  if (NEW.test(b)) return { new_company_reg_no: b, old_company_reg_no: a };
  return { new_company_reg_no: a, old_company_reg_no: b };
}

// Junk business-nature rows the LLM emits despite the schema instructions:
// echoed field descriptions from the extraction prompt ("Date when the
// company name was last changed…"), field names in the `no` slot
// ("name_change_date"), its own reasoning pasted into `source`, section
// headings ("PARTICULARS OF…"), table headers, and none-ish descriptions.
const SECTION_HEADING_RE =
  /^(particulars of|description of activities|nature of business\b.*:?\s*$)/i;

function cleanBusinessNature(rows: Extraction["business_nature"]): Extraction["business_nature"] {
  const schemaText = Object.entries(extractionSchema.shape)
    .map(([key, f]) => key + " " + f.description)
    .join(" | ")
    .toLowerCase();
  return (rows ?? []).filter((n) => {
    const desc = (n.description ?? "").trim();
    if (!desc || isNoneRow(desc)) return false;
    if (SECTION_HEADING_RE.test(desc)) return false;
    // `no` holding a schema field key, or source holding reasoning — both
    // signs of a row echoing the extraction instructions rather than the
    // document; drop rows whose description appears in the schema text.
    if (/^[a-z_]+$/.test(n.no ?? "")) return false;
    if (desc.length > 40 && schemaText.includes(desc.toLowerCase())) return false;
    return true;
  });
}

// Names from a declaration/lodger block are filing metadata, not auditors —
// the LLM sometimes copies them into the auditors list when the document has
// no auditors section. Drop any auditor whose name matches a person named in
// the document as director/officer/declarer/lodger.
function dropPhantomAuditors(
  auditors: { name: string | null; [k: string]: unknown }[],
  knownPersons: { name: string | null }[],
) {
  const personNames = new Set(
    knownPersons.map((o) => (o.name ?? "").trim().toLowerCase()).filter(Boolean),
  );
  return auditors.filter((a) => {
    const n = (a.name ?? "").trim().toLowerCase();
    return n && !personNames.has(n);
  });
}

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

// Prefer the structured HTML representation (headings, tables) written at
// upload time; fall back to flat text for rows extracted before it existed.
const docText = (doc: { content: string | null; content_html: string | null }) =>
  doc.content_html?.trim() ? doc.content_html : doc.content;

async function detectChanges(
  supabase: Awaited<ReturnType<typeof createClient>>,
  uid: string,
  company: string,
  docs: {
    bucket: string;
    path: string;
    content: string | null;
    content_html: string | null;
    updated_at: string;
  }[],
) {
  let detected = 0;
  for (const doc of docs) {
    const text = docText(doc);
    if (!text?.trim()) continue;
    try {
      const { object } = await generateObject({
        model: ilmuModels.mini,
        schema: changeSchema,
        system: CHANGE_SYSTEM,
        prompt: buildPrompt(doc.path, doc.updated_at, text),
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
    .select("bucket, path, content, content_html, status, updated_at")
    .eq("company", company)
    .eq("status", "ready")
    // Newest first so first-writer-wins (mergeFact) keeps the LATEST
    // document's value per field — a Section 46 address change beats the
    // Section 14 incorporation address.
    .order("updated_at", { ascending: false });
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
  const processed: string[] = [];

  for (const doc of docs ?? []) {
    const text = docText(doc);
    if (!text?.trim()) continue;
    const { object } = await generateObject({
      model: ilmuModels.mini,
      schema: extractionSchema,
      system: SYSTEM,
      prompt: buildPrompt(doc.path, doc.updated_at, text),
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
        key === "is_profile_document" ||
        // Normalized across all documents below instead of merging raw.
        key === "old_company_reg_no" ||
        key === "new_company_reg_no"
      ) {
        continue;
      }
      mergeFact(profile, key, sanitizeFact(key, object[key]));
    }
    // Normalize SSM registration numbers per document; finalize after the
    // loop so a 12-digit new-format number from ANY document beats the
    // misread bracket contents from another (first-writer-wins kept bad
    // single-document reads).
    for (const key of ["old_company_reg_no", "new_company_reg_no"] as const) {
      if (object[key]?.value == null) continue;
      const norm = normalizeRegNo(object[key]!);
      const src = object[key]!.source;
      if (norm.new_company_reg_no)
        mergeFact(profile, "new_company_reg_no", { value: norm.new_company_reg_no, source: src });
      if (norm.old_company_reg_no)
        mergeFact(profile, "old_company_reg_no", { value: norm.old_company_reg_no, source: src });
    }
    const officers = object.officers.filter((o) => !isNoneRow(o.name));
    if (officers.length) {
      profile.officers = [
        ...(profile.officers as never[]),
        ...officers.map((o) => ({
          ...o,
          appointed_date: parseDate(o.appointed_date),
        })),
      ];
    }
    const shareholders = object.shareholders.filter((s) => !isNoneRow(s.name));
    if (shareholders.length) {
      profile.shareholders = [
        ...(profile.shareholders as never[]),
        ...shareholders.map((s) => ({
          ...s,
          shares: parseNumber(s.shares),
        })),
      ];
    }
    const auditors = dropPhantomAuditors(
      object.auditors.filter((a) => !isNoneRow(a.name)),
      [...(profile.officers as never[]), ...object.officers],
    );
    if (auditors.length) {
      profile.auditors = [
        ...(profile.auditors as never[]),
        ...auditors.map((a) => ({ ...a, source: a.source ?? doc.path })),
      ];
    }
    const bos = object.beneficial_owners.filter((b) => !isNoneRow(b.name));
    if (bos.length) {
      profile.beneficial_owners = [
        ...(profile.beneficial_owners as never[]),
        ...bos.map((b) => ({
          ...b,
          dob: parseDate(b.dob),
          ownership_pct: parseNumber(b.ownership_pct),
          date_became_bo: parseDate(b.date_became_bo),
          source: b.source ?? doc.path,
        })),
      ];
    }
    const businessNature = cleanBusinessNature(object.business_nature);
    if (businessNature.length) {
      profile.business_nature = [
        ...((profile.business_nature as never[]) ?? []),
        ...businessNature.map((n) => ({ ...n, source: n.source ?? doc.path })),
      ];
    }
    processed.push(doc.path);
  }

  if (!profile.company_name) {
    // No document stated the name — fall back to the folder name.
    profile.company_name = company;
    delete profile.company_name_source;
    delete profile.company_name_source_date;
  }

  // Final reg-no sanity pass: the current number must be the 12-digit
  // new-format one when any document saw such a value; the old-format
  // number (7 digits + letter) never belongs in the new slot. Corrects
  // runs where the model copied bracket contents as the current number.
  {
    const NEW = /^\d{12}$/;
    const OLD = /^\d{6,7}[\s-]?[A-Z]$/i;
    const cur = profile.new_company_reg_no as string | null;
    const old = profile.old_company_reg_no as string | null;
    if (cur && !NEW.test(cur) && OLD.test(cur) && old && NEW.test(old)) {
      profile.new_company_reg_no = old;
      profile.old_company_reg_no = cur;
    } else if (cur && OLD.test(cur) && !old) {
      profile.old_company_reg_no = cur;
      profile.new_company_reg_no = null;
    }
  }

  // Address line splitting: extraction returns the address as one verbatim
  // string (array fields proved unreliable on run-on PDF rows — the model
  // collapsed them to the last fragment). Split it into 2-4 logical lines
  // (building, street, postcode/town/state) so template _line_N tags can map
  // 1:1. Best-effort: on any failure keep the flat string.
  for (const key of ["registered_address", "business_address"] as const) {
    const flat = profile[key];
    if (typeof flat !== "string" || !flat.trim() || flat.includes("\n")) continue;
    try {
      const { object } = await generateObject({
        model: ilmuModels.mini,
        schema: z.object({
          lines: z.array(z.string()).max(6).describe(
            'The address split into 2-4 logical lines: [building/unit lines..., street/area line, "postcode town state"]. Verbatim wording, same address.',
          ),
        }),
        prompt: `Split this Malaysian address into its logical lines:\n\n${flat}`,
      });
      if (object.lines.length >= 2) profile[key] = object.lines;
    } catch (err) {
      console.error(
        `[extract] address line-split failed for ${company}/${key}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // One profile row per folder (folder = identity, not the reg. no.): find
  // the row for this folder and update it, or insert a new one. Two folders
  // holding the same company's documents intentionally get separate rows.
  // updated_at is bumped manually (no DB trigger) so GET's ordering reflects
  // freshness.
  const facts = { ...profile, folder_name: company, updated_at: new Date().toISOString() };
  const { data: existingRows, error: lookupError } = await supabase
    .from("company_profiles")
    .select("id")
    .eq("folder_name", company)
    .limit(1);
  if (lookupError) throw new Error(lookupError.message);
  const existing = existingRows?.[0] ?? null;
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
