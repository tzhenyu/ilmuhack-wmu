/**
 * Open-ended template-field discovery.
 * POST /api/templates/discover-fields   { id }  — object path of a DOCX in
 * the documents bucket (uid-prefixed or relative; the uid prefix is applied).
 *
 * Unlike /api/templates/schema-label (closed set: the 16 company-profile
 * schema keys), this route lets the LLM propose ANY key/value pair the
 * document asks for — form rows like "Nominal Value of Shares | RM 1.00"
 * become fields with a snake_case tag derived from the row label.
 *
 * Input is doc_contents.content_html (mammoth HTML, tables intact) converted
 * with htmlToDiscoveryText so each table row arrives as "key | value" on one
 * line; falls back to a fresh mammoth conversion when no ready row exists.
 * Every returned placeholder is verified verbatim against the converted text
 * so the editor's literal search can't fail on a hallucinated match. The
 * client wraps each span as a tagged content control (same contract as
 * /api/templates/schema-label).
 */
import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeWhitespace } from "@/lib/extract";
import { htmlToDiscoveryText } from "@/lib/discover-text";
import { ilmuModels } from "@/lib/ai/provider";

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
      "The EXACT verbatim VALUE text from the document (character-for-character) that this field's answer should replace. Never a heading, label or invented text; single line, well under 120 characters.",
    ),
});

const llmSchema = z.object({ fields: z.array(fieldSchema) });

// A span that reads like a section heading/field label rather than a value:
// leading list/section numbers ("[1]", "(a)", "1."). Unlike schema-label's
// version this does NOT reject bare "\d+ " prefixes — real values start with
// numbers all the time in form documents ("06 JANUARY 2026", "12 Jalan …").
const HEADING_RE = /^\s*(\[\d+\]|\(\w+\)|\d+[\.\)])/;
const LABEL_WORDS =
  /\b(nature of business|business nature|registered address|business address|company name|registration no|incorporation date|annual return|shareholder|beneficial owner|place of incorporation|company type|telephone|phone|fax|email|e-mail|webmail|website|postcode|post code|town|city|state|country|branch|branches|if any)\b/i;

function looksLikeHeadingOrLabel(span: string): boolean {
  return HEADING_RE.test(span) || LABEL_WORDS.test(span);
}

const LLM_SYSTEM = `You discover FORM FIELDS inside a document's plain text.
The text preserves table structure: each table row is one line whose cells
are joined by " | " — usually "key | value".
For every distinct form key the document asks for, return one entry:
- key: a snake_case field name derived from the row LABEL (e.g.
  "Nominal Value of Shares" -> nominal_share_value). lowercase letters,
  digits and underscores only. Never derive it from the value.
- alias: the human-readable label as the document prints it.
- placeholder: the EXACT verbatim VALUE from the document — the text that
  filling this field should replace.
Rules:
- Quote the value character-for-character, including punctuation and
  capitalisation. Never invent, complete or reformat text.
- Quote the VALUE only — never a heading, section title or field label.
  "[1] Nature of Business" is a heading; "Wholesale of construction
  materials" could be its value. Likewise "Telephone number", "Postcode",
  "State" are labels; "0128310727" or "SARAWAK" could be values.
- A row with a key but no value (empty cell, dashes, blank underscores) has
  no placeholder — omit it unless the document shows a real value somewhere.
- Precision beats coverage. Only return keys the document actually asks
  about, and only with a value you can actually locate. A wrong field
  corrupts the template; an omitted one costs nothing.
- Keep each placeholder single-line and short — a name, number or address
  line, never a whole sentence, never across a line break.
- Registration numbers need care: a document often prints the current
  registration number followed by the old one in parentheses, e.g.
  "202501026104 (1627517 M)". There, quote only "202501026104" for the
  current-number key; "1627517 M" is the old number — quote it (alone) for
  an old_registration_no key. Never quote the whole combined line.
- If two keys share the same value, return both (the caller decides).`;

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

  try {
    const { object } = await generateObject({
      model: ilmuModels.mini,
      schema: llmSchema,
      system: LLM_SYSTEM,
      prompt: [
        "--- DOCUMENT TEXT START ---",
        text.slice(0, 60_000),
        "--- DOCUMENT TEXT END ---",
      ].join("\n"),
    });

    // One span = one field, and one tag = one field: the same text can't be
    // the value of two fields, and a repeated key keeps its first suggestion.
    const usedSpans = new Set<string>();
    const usedTags = new Set<string>();
    const fields: { tag: string; alias: string; patterns: string[] }[] = [];
    for (const f of object.fields) {
      const tag = f.key.trim();
      // snake_case shape — invented camelCase/spaced tags would be unfillable.
      if (!/^[a-z][a-z0-9_]*$/.test(tag) || tag.length > 40) continue;
      // Single-line and short enough for the editor's query.match to find,
      // verbatim in the converted text, and not a heading/label.
      if (/\s{2,}|\n/.test(f.placeholder) || f.placeholder.length > 120) continue;
      if (looksLikeHeadingOrLabel(f.placeholder)) continue;
      if (!text.includes(f.placeholder)) continue;
      if (usedSpans.has(f.placeholder) || usedTags.has(tag)) continue;
      usedSpans.add(f.placeholder);
      usedTags.add(tag);
      const alias = f.alias.replace(/\s+/g, " ").trim() || tag;
      fields.push({ tag, alias, patterns: [f.placeholder] });
    }
    return NextResponse.json({
      isTemplate: fields.length > 0,
      fields,
      skipped: object.fields.length - fields.length,
    });
  } catch (err) {
    console.error("[templates/discover-fields]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Field discovery failed" },
      { status: 500 },
    );
  }
}
