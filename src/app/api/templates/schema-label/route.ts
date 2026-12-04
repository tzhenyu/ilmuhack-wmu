/**
 * Schema-driven template-field detection (company-agnostic).
 * POST /api/templates/schema-label   { id }  — object path of a DOCX in the
 * documents bucket (uid-prefixed or relative; the uid prefix is applied).
 *
 * Reads the stored DOCX, extracts its text with mammoth, and asks the LLM to
 * find the VALUE of each company-profile-schema field in the document — the
 * actual content (proper nouns: company/person names, registration numbers,
 * dates, amounts, address lines), never headings or field labels. No company
 * data is consulted: a filled document is labelled by meaning alone, so the
 * same template works for any company. Every returned span is verified
 * against the extracted text so the editor's literal search can't fail on a
 * hallucinated match. The client wraps each span occurrence as a tagged
 * content control (same contract as /api/templates/auto-label).
 */
import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeWhitespace } from "@/lib/extract";
import { ilmuModels } from "@/lib/ai/provider";

// Scalar schema fields offered as template fields, in display order (same
// list the editor sidebar uses). List-valued fields (officers, shareholders…)
// are excluded — filling replaces every occurrence with one value, so a tag
// must map to a single fact.
const PROFILE_KEYS = [
  "company_name",
  "former_name",
  "name_change_date",
  "new_company_reg_no",
  "old_company_reg_no",
  "incorporation_date",
  "company_type",
  "status",
  "registered_address",
  "business_address",
  "place_of_incorporation",
  "issued_capital_cash",
  "issued_capital_non_cash",
  "gst_no",
  "date_of_annual_return",
  "shares_fully_paid",
] as const;

const ALIASES: Record<string, string> = {
  company_name: "Company Name",
  former_name: "Former Name",
  name_change_date: "Name Change Date",
  new_company_reg_no: "Company Registration No.",
  old_company_reg_no: "Old Registration No.",
  incorporation_date: "Incorporation Date",
  company_type: "Company Type",
  status: "Status",
  registered_address: "Registered Address",
  business_address: "Business Address",
  place_of_incorporation: "Place of Incorporation",
  issued_capital_cash: "Issued Capital (Cash)",
  issued_capital_non_cash: "Issued Capital (Non-Cash)",
  gst_no: "GST / Tax No.",
  date_of_annual_return: "Date of Annual Return",
  shares_fully_paid: "Shares Fully Paid",
};

const spanSchema = z.object({
  tag: z.string(),
  placeholder: z
    .string()
    .describe(
      "The EXACT verbatim text from the document (character-for-character, including punctuation) that expresses this value. Do NOT invent text that isn't in the document.",
    ),
});

const llmSchema = z.object({
  fields: z.array(spanSchema),
});

// Tags the LLM may return — the schema's scalar fields only. Anything else
// (invented tags like nature_of_business_no) is rejected.
const KNOWN_TAGS: Set<string> = new Set(PROFILE_KEYS);

// A span that reads like a section heading/field label rather than a value:
// leading list/section numbers ("[1]", "1.", "(a)") or generic label words.
const HEADING_RE =
  /^\s*(\[\d+\]|\(\w+\)|\d+[\.\)]|\d+\s|section\s|part\s|item\s|no\.?\s)/i;
const LABEL_WORDS =
  /\b(nature of business|business nature|registered address|business address|company name|registration no|incorporation date|annual return|director|shareholder|auditor|beneficial owner|status|place of incorporation|company type|telephone|phone|fax|email|e-mail|webmail|website|postcode|post code|town|city|state|country|branch|branches|if any)\b/i;

function looksLikeHeadingOrLabel(span: string): boolean {
  return HEADING_RE.test(span) || LABEL_WORDS.test(span);
}

const LLM_SYSTEM = `You locate COMPANY PROFILE VALUES inside a document's plain text.
For each field tag given in the input, find where the document states that
field's value and quote the text span verbatim.
Rules:
- Quote character-for-character from the document, including punctuation and
  capitalisation. Never invent, complete or reformat text.
- Quote the VALUE itself only — the actual content (a proper noun: company or
  person name, a registration number, a date, an amount, an address line).
  NEVER quote a heading, section title or field label. "[1] Nature of Business"
  is a section heading, not the business nature's value — the value would be
  e.g. "Wholesale of construction materials". Likewise "Telephone number",
  "Email", "Postcode", "State" are labels; "0128310727" or "SARAWAK" could be
  values. If a field's spot in the document shows only a label with no content
  after it, omit that tag.
- Most fields will NOT be present in a typical document. That is normal —
  return only the fields you can actually locate, even if that is two or three
  or none. Do NOT force a match: never stretch a nearby label, heading or
  unrelated text into a field's value just to fill the list. Precision beats
  coverage; an omitted field costs nothing, a wrong one corrupts the template.
- Keep the span short — just the value itself (a name, a number, an address
  line), not the surrounding sentence. Never quote across a paragraph break;
  if a value is a multi-line address, quote only one line of it.
- Spans longer than ~120 characters cannot be used — keep every quote well
  under that.
- If the field's value does not appear in the document at all, omit that tag
  entirely.
- Registration numbers need care: a document often prints the current
  registration number followed by the old one in parentheses, e.g.
  "202501026104 (1627517 M)". There, quote only "202501026104" for
  new_company_reg_no; "1627517 M" is the old number — quote it (alone) for
  old_company_reg_no. Never quote the whole combined line for either tag.
- If two tags have the same value, return both (the caller decides).`;

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const uid = auth.user.id;

  const { id }: { id?: string } = await req.json().catch(() => ({}));
  const relPath = (id ?? "")
    .replace(/^\/+|\/+$/g, "")
    .replace(new RegExp(`^${uid}/`), "");
  if (!relPath.toLowerCase().endsWith(".docx")) {
    return NextResponse.json(
      { error: "Only .docx documents can be auto-labeled" },
      { status: 400 },
    );
  }
  const objectPath = `${uid}/${relPath}`;

  const { data: blob, error: downloadError } = await supabase.storage
    .from("documents")
    .download(objectPath);
  if (downloadError || !blob) {
    return NextResponse.json(
      { error: downloadError?.message ?? "Document not found" },
      { status: 404 },
    );
  }

  let text = "";
  try {
    const mammoth = await import("mammoth");
    const buffer = Buffer.from(await blob.arrayBuffer());
    const { value } = await mammoth.extractRawText({ buffer });
    text = normalizeWhitespace(value);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Text extraction failed" },
      { status: 500 },
    );
  }
  if (!text.trim()) {
    return NextResponse.json(
      { error: "The document has no extractable text" },
      { status: 400 },
    );
  }

  try {
    const { object } = await generateObject({
      model: ilmuModels.mini,
      schema: llmSchema,
      system: LLM_SYSTEM,
      prompt: [
        "--- FIELDS TO LOCATE ---",
        ...PROFILE_KEYS.map((key) => `${key}`),
        "--- DOCUMENT TEXT START ---",
        text.slice(0, 60_000),
        "--- DOCUMENT TEXT END ---",
      ].join("\n"),
    });

    // One span = one field: the same text can't be the value of two tags.
    const usedSpans = new Set<string>();
    const fields: { tag: string; alias: string; patterns: string[] }[] = [];
    for (const f of object.fields) {
      // Only schema tags — invented tags would be unfillable and confusing
      // in the sidebar.
      if (!KNOWN_TAGS.has(f.tag)) continue;
      // Single-line and short enough for the editor's query.match to find,
      // verbatim in the extracted text, and not a heading/label.
      if (/\s{2,}|\n/.test(f.placeholder) || f.placeholder.length > 120) continue;
      if (looksLikeHeadingOrLabel(f.placeholder)) continue;
      if (!text.includes(f.placeholder)) continue;
      if (usedSpans.has(f.placeholder)) continue;
      usedSpans.add(f.placeholder);
      fields.push({
        tag: f.tag,
        alias: ALIASES[f.tag] ?? f.tag,
        patterns: [f.placeholder],
      });
    }
    return NextResponse.json({
      isTemplate: fields.length > 0,
      fields,
      skipped: object.fields.length - fields.length,
    });
  } catch (err) {
    console.error("[templates/schema-label]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Auto-label failed" },
      { status: 500 },
    );
  }
}
