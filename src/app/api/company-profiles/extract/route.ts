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

const fact = <T extends z.ZodTypeAny>(schema: T) =>
  z.object({ value: schema.nullable(), source: z.string().nullable() });

const extractionSchema = z.object({
  company_name: fact(z.string()),
  former_name: fact(z.string()),
  name_change_date: fact(z.string()),
  registration_no: fact(z.string()),
  incorporation_date: fact(z.string()),
  company_type: fact(z.string()),
  status: fact(z.string()),
  registered_address: fact(z.string()),
  business_address: fact(z.string()),
  postcode: fact(z.string()),
  place_of_incorporation: fact(z.string()),
  business_activities: fact(z.array(z.string())),
  issued_capital_cash: fact(z.number()),
  issued_capital_non_cash: fact(z.number()),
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
});

type Extraction = z.infer<typeof extractionSchema>;

const SYSTEM = `You extract company profile facts from a single document's text.
Return each top-level field as {value, source} where source is the file name/path
given in the input header (copy it verbatim) and value is null when the document
does not state that fact. Dates: keep the format used in the document. Only report
what the document itself says — never infer or guess.`;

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

async function extractForCompany(
  supabase: Awaited<ReturnType<typeof createClient>>,
  company: string,
) {
  const { data: docs, error } = await supabase
    .from("doc_contents")
    .select("bucket, path, content, status, updated_at")
    .eq("company", company)
    .eq("status", "ready");
  if (error) throw new Error(error.message);

  const profile: Record<string, unknown> = {
    company_name: company,
    officers: [],
    shareholders: [],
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

    for (const key of Object.keys(extractionSchema.shape) as (keyof Extraction)[]) {
      if (key === "officers" || key === "shareholders") continue;
      mergeFact(profile, key, object[key] as { value: unknown; source: string | null });
    }
    if (object.officers.length) {
      profile.officers = [...(profile.officers as []), ...object.officers];
    }
    if (object.shareholders.length) {
      profile.shareholders = [...(profile.shareholders as []), ...object.shareholders];
    }
    if (!regNo && object.registration_no.value) regNo = object.registration_no.value;
    processed.push(doc.path);
  }

  if (regNo) profile.registration_no = regNo;

  // ON CONFLICT can't use the partial unique indexes in the migration, so
  // find the existing row explicitly (by reg. no. when known, else by name)
  // and update it, or insert a new one.
  let existing: { id: string } | null = null;
  if (regNo) {
    const { data } = await supabase
      .from("company_profiles")
      .select("id")
      .eq("registration_no", regNo)
      .limit(1);
    existing = data?.[0] ?? null;
  }
  if (!existing) {
    const { data } = await supabase
      .from("company_profiles")
      .select("id")
      .ilike("company_name", company)
      .limit(1);
    existing = data?.[0] ?? null;
  }

  const { error: upsertError } = existing
    ? await supabase.from("company_profiles").update(profile).eq("id", existing.id)
    : await supabase.from("company_profiles").insert(profile);
  if (upsertError) throw new Error(upsertError.message);

  return { company, processed: processed.length };
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const { company }: { company?: string } = await req.json().catch(() => ({}));
  if (!company) {
    return NextResponse.json(
      { error: "Pass { company: \"<folder name>\" } or \"*\" for all companies" },
      { status: 400 },
    );
  }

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
        results.push(await extractForCompany(supabase, name));
      }
      return NextResponse.json({ results });
    }
    return NextResponse.json(await extractForCompany(supabase, company));
  } catch (err) {
    console.error("[company-profiles/extract]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Extraction failed" },
      { status: 500 },
    );
  }
}
