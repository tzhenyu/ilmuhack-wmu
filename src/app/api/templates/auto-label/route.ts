/**
 * LLM template-field detection.
 * POST /api/templates/auto-label   { id }  — object path of a DOCX in the
 * documents bucket (uid-prefixed or relative; the uid prefix is applied).
 *
 * Reads the stored DOCX, extracts its text with mammoth, and asks the LLM to
 * identify template fields — placeholders like "[Client Name]", "_____", or
 * blanks the user would fill in. Returns one entry per field with the exact
 * source text so the editor can locate and wrap it as a content control.
 */
import { NextResponse } from "next/server";
import { generateObject } from "ai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeWhitespace } from "@/lib/extract";
import { ilmuModels } from "@/lib/ai/provider";

const fieldSchema = z.object({
  tag: z
    .string()
    .describe("Short snake_case machine name, e.g. client_name, effective_date"),
  alias: z.string().describe("Human-readable label, e.g. Client Name"),
  // Exact text from the document to wrap as the field — must appear verbatim.
  placeholder: z
    .string()
    .describe("Exact verbatim text in the document that marks this field"),
  exampleValue: z
    .string()
    .nullable()
    .describe("A realistic example value that could fill this field"),
});

const schema = z.object({
  // Relevance gate: true only when the document reads like a fill-in template
  // (blanks, placeholders, repeated variable spots). A finished document is
  // not a template — return false and an empty list.
  is_template: z.boolean(),
  fields: z.array(fieldSchema),
});

const SYSTEM = `You detect TEMPLATE FIELDS in a document's plain text.
A template is a document designed to be reused with blanks filled in per
instance: bracketed placeholders like [Client Name] or {{date}}, underscore
blanks like "_______", or visibly variable spots (a company name, a date
line, a signature block, an amount).
For each distinct blank return:
- tag: short snake_case machine name (client_name, effective_date, amount…)
- alias: human-readable label ("Client Name")
- placeholder: the EXACT verbatim text from the document that marks the blank
  (copy it character-for-character, including brackets and underscores; keep
  it short — a phrase, not a whole sentence — so it can be found by literal
  substring search). If the document has no marker at a blank spot, choose
  the smallest text span the field's value should replace and quote that
  exactly. Do NOT invent text that isn't in the document.
- exampleValue: one realistic example of what would be filled in, null if
  nothing sensible.
Deduplicate: the same blank appearing several times is ONE field (its
placeholder will be wrapped at every occurrence).
Set is_template: false when the document has no blanks/placeholders at all
(an already-filled document), with an empty fields list. Never invent
placeholders that aren't in the text.`;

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
      schema,
      system: SYSTEM,
      prompt: [
        "--- DOCUMENT TEXT START ---",
        text.slice(0, 60_000),
        "--- DOCUMENT TEXT END ---",
      ].join("\n"),
    });

    // Verify each placeholder actually exists in the extracted text so the
    // editor's literal search can't fail on a hallucinated match.
    const fields = object.fields.filter((f) => text.includes(f.placeholder));
    return NextResponse.json({
      isTemplate: object.is_template,
      fields,
      skipped: object.fields.length - fields.length,
    });
  } catch (err) {
    console.error("[templates/auto-label]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Auto-label failed" },
      { status: 500 },
    );
  }
}
