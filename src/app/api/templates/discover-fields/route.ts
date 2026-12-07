/**
 * Open-ended template-field discovery.
 * POST /api/templates/discover-fields   { id }  — object path of a DOCX in
 * the documents bucket (uid-prefixed or relative; the uid prefix is applied).
 *
 * Unlike a closed-set schema-label route (the 16 company-profile schema
 * keys), this route lets the LLM propose ANY key/value pair the
 * document asks for — form rows like "Nominal Value of Shares | RM 1.00"
 * become fields with a snake_case tag derived from the row label.
 *
 * Input is doc_contents.content_html (mammoth HTML, tables intact) converted
 * with htmlToDiscoveryText so each table row arrives as "key | value" on one
 * line; falls back to a fresh mammoth conversion when no ready row exists.
 * Every returned placeholder is verified verbatim against the converted text
 * so the editor's literal search can't fail on a hallucinated match. The
 * client wraps each span as a tagged content control. */
import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeWhitespace } from "@/lib/extract";
import { htmlToDiscoveryText } from "@/lib/discover-text";
import { docexModels } from "@/lib/ai/provider";
import {
  LIST_PARENTS,
  PROFILE_KEY_ALLOWLIST,
  deterministicProfileFields,
  resolveProfileLink,
  serializeProfileForPrompt,
} from "@/lib/profile-links";

const fieldSchema = z.object({
  key: z
    .string()
    .describe(
      "snake_case name for the form field the document asks for, lowercase letters/digits/underscores only, e.g. nominal_share_value. Derive it from the row LABEL, never from the value.",
    ),
  alias: z
    .string()
    .describe("Human-readable label, e.g. 'Nominal Value of Shares'"),
  placeholder: z
    .string()
    .describe(
      "The EXACT verbatim text from the document (character-for-character) that this field's answer should replace. Usually the VALUE, but when a label sits on its own with an empty answer slot (e.g. a line reading 'DATE :'), quote the label line itself. Never invented text, never a section heading. For a multi-line block such as a name-and-address, join its lines with real newlines. At most 6 lines and 300 characters.",
    ),
  profile_key: z
    .string()
    .nullable()
    .describe(
      "The company_profiles column this field's answer should come from, so the app can autofill it: a scalar column name (one of the allowlist in the prompt) or 'parent.field' into a jsonb list, e.g. 'officers.ic_no' for a specific person's IC. Use null when the document's answer clearly won't come from the stored profile (e.g. the date of signing).",
    ),
  profile_hint: z
    .string()
    .nullable()
    .describe(
      "For a 'parent.field' profile_key: the NAME of the person/firm the answer belongs to (e.g. the officer the IC number describes), so the right list entry can be picked. Null otherwise.",
    ),
});

const llmSchema = z.object({ fields: z.array(fieldSchema) });

// A span that reads like a section heading/field label rather than a value:
// leading list/section numbers ("[1]", "(a)", "1."). Unlike the old
// schema-label route, this does NOT reject bare "\d+ " prefixes — real
// values start with numbers all the time in form documents
// ("06 JANUARY 2026", "12 Jalan …").
const HEADING_RE = /^\s*(\[\d+\]|\(\w+\)|\d+[\.\)])/;
const LABEL_WORDS =
  /\b(nature of business|business nature|registered address|business address|company name|registration no|incorporation date|annual return|shareholder|beneficial owner|place of incorporation|company type|telephone|phone|fax|email|e-mail|webmail|website|postcode|post code|town|city|state|country|branch|branches|if any)\b/i;

function looksLikeHeadingOrLabel(span: string): boolean {
  return HEADING_RE.test(span) || LABEL_WORDS.test(span);
}

const LLM_SYSTEM = `You discover FORM FIELDS inside a document's plain text.
The text preserves table structure: each table row is one line whose cells
are joined by " | " — usually "key | value".
Documents come in two shapes, and you must handle BOTH:

1. FORM / TABLE documents: rows read "Label | Value". For every distinct
   form key, return one entry quoting the value.
2. LETTER documents (letters, notices, cover letters): there are no table
   rows, but the letter head and body still carry fillable slots:
   - the sender's name and address block at the very top (sender_name,
     sender_address). sender_name quotes ONLY the name line (e.g.
     "TING HIE PING"); sender_address quotes ONLY the address lines after
     it, down to the blank line (see the address rule below). Never quote
     the whole block as one field — the name and address are separate
     fields, even though they sit together. In a personal letter the top block IS the sender —
     even if the body later mentions the same person in another role
     ("I, <same name>, being a Secretary of …"), reuse sender_name rather
     than inventing a second field for the same identity,
   - a "DATE :" (or "Date:") line whose answer was left blank — quote the
     whole line "DATE :" as the placeholder for a date field,
   - the recipient block: the company name is the line containing a company
     suffix / registration number ("BESERMAS CORPORATION SDN. BHD.
     (516391-M)") — quote only that line for company_name (without the
     parenthesised old registration number; that is registration_number's
     value). "THE BOARD OF DIRECTORS," or "Dear Sir," is the ADDRESSEE /
     salutation, never the company name. The company's address lines under
     the name are registered_address (ONE multi-line field covering every
     address line, not just the first).
   - inline values in the body: "I, Ting Hie Ping ( IC NO. 581212-13-5360 )"
     yields receiver_name for the person's name and ic_no for the number;
     a stated new address yields a new_address field for that address text.

For every distinct form key the document asks for, return one entry:
- key: a snake_case field name derived from the LABEL (e.g.
  "Nominal Value of Shares" -> nominal_share_value; "DATE :" -> date;
  the recipient company block -> company_name). lowercase letters,
  digits and underscores only. Never derive it from the value.
- alias: the human-readable label as the document prints it.
- placeholder: the EXACT verbatim text from the document — the text that
  filling this field should replace. Character-for-character, including
  punctuation and capitalisation. Never invent, complete or reformat text.
Rules:
- Quote a VALUE when the document shows one ("Wholesale of construction
  materials", "0128310727"). Quote the LABEL LINE itself when the answer
  slot is empty ("DATE :" with nothing after it) — filling that field then
  replaces the label with the answer, which is what the user wants.
- An ADDRESS block (sender_address, registered_address, new_address) is
  ONE field covering ALL its consecutive address lines — typically 3 to 5
  lines (street, locality, postcode/state, country). The block ends at a
  blank line or a line that is not part of the address (a name, salutation,
  "ATTENTION:", "DATE :" etc. are NOT address lines). Join its lines with
  real newline characters, exactly as they appear, up to 6 lines / 300
  characters. NEVER stop at the first address line: "NO. 237, LOT 7894,
  2ND FLOOR," alone is incomplete — include "ASSYAKIRIN COMMERCE SQUARE,
  JALAN SULTAN ISKANDAR, 97000 BINTULU, SARAWAK." too.
- Quote the value text only — never a section heading. "[1] Nature of
  Business" is a heading; "Telephone number", "Postcode", "State" are
  labels; "SARAWAK" could be a value.
- A row with a key and an empty/dash/underscore cell has no placeholder —
  omit it (but an empty "DATE :" line IS fillable, see above).
- Precision beats coverage. Only return keys the document actually asks
  about, and only with a placeholder you can actually locate verbatim. A
  wrong field corrupts the template; an omitted one costs nothing.
- Keep single-line placeholders short — a name, number or address line,
  never a whole sentence.
- Registration numbers need care: a document often prints the current
  registration number followed by the old one in parentheses, e.g.
  "202501026104 (1627517 M)". There, quote only "202501026104" for the
  current-number key; "1627517 M" is the old number — quote it (alone) for
  an old_registration_no key. Never quote the whole combined line.
- If two keys share the same value, return both (the caller decides).`;

// Canonical tags are required even when no profile row exists (templates):
// a tag that IS a company_profiles column autofills in any company folder
// at fill time, so "registration_number" must be new_company_reg_no.
const CANONICAL_KEY_NAMES = [
  "- Canonical company facts MUST use these exact keys for `key` (not synonyms):",
  `  ${PROFILE_KEY_ALLOWLIST.join(", ")}.`,
  '  e.g. the current registration number -> "new_company_reg_no", the bracketed',
  '  old one -> "old_company_reg_no"; never invent "registration_number".',
  '  The recipient company\'s address block -> "registered_address" (one multi-line',
  '  field), never "company_address" or "new_address" — reserve "new_address" only',
  "  for an address the letter itself CHANGES to, not the company's printed address.",
  "- Company facts not covered by any column above keep a descriptive snake_case key.",
].join("\n");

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

  // Prefer the stored HTML from upload-time extraction; fall back to a fresh
  // mammoth conversion when the row is missing or failed.
  let html = "";
  const { data: row } = await supabase
    .from("doc_contents")
    .select("content_html, status")
    .eq("bucket", "documents")
    .eq("path", relPath)
    .eq("user_id", uid)
    .maybeSingle();

  if (row?.status === "ready" && row.content_html) {
    html = row.content_html;
  } else {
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
    try {
      const mammoth = await import("mammoth");
      const buffer = Buffer.from(await blob.arrayBuffer());
      const { value } = await mammoth.convertToHtml({ buffer });
      html = value;
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Text extraction failed" },
        { status: 500 },
      );
    }
  }

  const text = normalizeWhitespace(htmlToDiscoveryText(html));
  if (!text.trim()) {
    return NextResponse.json(
      { error: "The document has no extractable text" },
      { status: 400 },
    );
  }

  // Best-effort company profile for autofill links: the company folder is
  // the first path segment of the relative object path. No profile just
  // means every field returns profileValue: null.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const companyFolder =
    relPath
      .split("/")
      .filter(Boolean)
      .find((s) => !UUID_RE.test(s)) ?? null;
  let profileRow: Record<string, unknown> | null = null;
  if (companyFolder) {
    const { data } = await supabase
      .from("company_profiles")
      .select("*")
      .or(
        [
          `folder_name.eq.${companyFolder}`,
          `company_name.eq.${companyFolder}`,
          `new_company_reg_no.eq.${companyFolder}`,
        ].join(","),
      )
      .order("updated_at", { ascending: false })
      .limit(1);
    profileRow = (data?.[0] as Record<string, unknown> | undefined) ?? null;
  }

  const profileBlock = profileRow
    ? [
        "",
        "--- COMPANY PROFILE (stored facts for autofill links) ---",
        serializeProfileForPrompt(profileRow),
        "--- END COMPANY PROFILE ---",
      ].join("\n")
    : "";

  // Deterministic pass first: the profile's own values found verbatim in the
  // text become fields tagged with the exact column name, so the LLM can't
  // invent synonyms ("registration_number") that never autofill.
  const detFields = deterministicProfileFields(profileRow, text);
  const detNote =
    detFields.length > 0
      ? `The following fields were ALREADY detected directly from the stored company profile: ${detFields
          .map((f) => f.tag)
          .join(", ")}. Do NOT return fields for these keys or any synonym of them (e.g. "registration_number" when new_company_reg_no is already detected), and never invent a key for a value the profile already covers.`
      : "";

  const profileKeyHelp = profileRow
    ? `profile_key — autofill source in the stored company profile. Scalar columns: ${PROFILE_KEY_ALLOWLIST.join(", ")}. jsonb lists (link as parent.field): ${LIST_PARENTS.join(", ")} (e.g. "officers.ic_no" with profile_hint naming the officer). The company profile is printed below the document text.`
    : "profile_key — no company profile is available for this document; always return null.";

  try {
    const { object } = await generateObject({
      model: docexModels.mini,
      schema: llmSchema,
      system: LLM_SYSTEM,
      prompt: [
        "--- DOCUMENT TEXT START ---",
        text.slice(0, 60_000),
        "--- DOCUMENT TEXT END ---",
        profileBlock,
        "For each field also return profile_key (and profile_hint where the key targets a named person/firm):",
        profileKeyHelp,
        CANONICAL_KEY_NAMES,
        detNote,
      ]
        .filter(Boolean)
        .join("\n"),
    });

    // One span = one field, and one tag = one field: the same text can't be
    // the value of two fields, and a repeated key keeps its first suggestion.
    const usedSpans = new Set<string>(
      detFields.map((d) => d.patterns[0]),
    );
    const usedTags = new Set<string>(detFields.map((d) => d.tag));
    const llmFields: {
      tag: string;
      alias: string;
      patterns: string[];
      profileValue: string | null;
    }[] = [];
    for (const f of object.fields) {
      const tag = f.key.trim();
      // snake_case shape — invented camelCase/spaced tags would be unfillable.
      if (!/^[a-z][a-z0-9_]*$/.test(tag) || tag.length > 40) continue;
      const placeholder = f.placeholder.replace(/\r/g, "");
      const isBlock = placeholder.includes("\n");
      // Single-line spans stay short; multi-line blocks (name+address) get a
      // larger budget but are still capped so the editor's match can't choke.
      if (isBlock) {
        if (placeholder.split("\n").length > 6 || placeholder.length > 300)
          continue;
      } else {
        if (/\s{2,}/.test(placeholder) || placeholder.length > 120) continue;
      }
      // Verbatim in the converted text, and not a heading/label.
      if (looksLikeHeadingOrLabel(placeholder)) continue;
      if (!text.includes(placeholder)) continue;
      if (usedSpans.has(placeholder) || usedTags.has(tag)) continue;
      usedSpans.add(placeholder);
      usedTags.add(tag);
      const alias = f.alias.replace(/\s+/g, " ").trim() || tag;
      const profileValue = resolveProfileLink(profileRow, f.profile_key, f.profile_hint);
      llmFields.push({ tag, alias, patterns: [placeholder], profileValue });
    }
    // Deterministic profile fields lead; LLM fields only fill the gaps.
    const fields = [...detFields, ...llmFields];
    return NextResponse.json({
      isTemplate: fields.length > 0,
      fields,
      skipped: object.fields.length - llmFields.length,
    });
  } catch (err) {
    console.error("[templates/discover-fields]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Field discovery failed" },
      { status: 500 },
    );
  }
}
