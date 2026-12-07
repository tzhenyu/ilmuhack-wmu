/**
 * Text extraction for uploaded files, keyed by the same object path used in
 * Storage. Content lives in the public.doc_contents table (one row per
 * bucket+path); rows are re-extractable on demand via status = "failed".
 */
import { createClient } from "@/lib/supabase/server";

export type ExtractResult = { ok: true } | { ok: false; error: string };

export async function extractAndStore(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  objectPath: string,
  file: File,
): Promise<ExtractResult> {
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return { ok: false, error: "Not signed in" };
  }
  const uid = data.user.id;
  const buffer = Buffer.from(await file.arrayBuffer());
  console.log(
    `[extract] ${bucket}/${objectPath} (${file.type}, ${buffer.length} bytes) — extracting…`,
  );

  let content = "";
  let contentHtml = "";
  try {
    if (file.type === "application/pdf") {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: true });
      content = normalizeWhitespace(text);
      contentHtml = paragraphsToHtml(content);
    } else {
      const extracted = await extractDocxBuffer(buffer);
      content = extracted.content;
      contentHtml = extracted.contentHtml;
    }
  } catch (err) {
    console.error(
      `[extract] FAILED for ${bucket}/${objectPath}:`,
      err instanceof Error ? err.message : err,
    );
    // The file itself is already stored — record the failure so the UI can
    // show it and extraction can be retried later.
    await upsertContent(supabase, uid, bucket, objectPath, "", "", "failed");
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Text extraction failed",
    };
  }

  const { error } = await upsertContent(
    supabase,
    uid,
    bucket,
    objectPath,
    content,
    contentHtml,
    "ready",
  );
  if (error) {
    console.error(`[extract] DB upsert failed for ${bucket}/${objectPath}:`, error.message);
    return { ok: false, error: error.message };
  }
  console.log(
    `[extract] ✓ ${bucket}/${objectPath} → doc_contents row saved (${content.length} chars)`,
  );
  return { ok: true };
}

// Extract text/HTML from already-downloaded DOCX bytes (headers included —
// mammoth only reads the body, headers live in word/header*.xml). Shared by
// upload extraction and template copies, which have no File to wrap.
export async function extractDocxBuffer(buffer: Buffer): Promise<{
  content: string;
  contentHtml: string;
}> {
  const mammoth = await import("mammoth");
  const [{ value }, { value: html }] = await Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml({ buffer }),
  ]);
  const headers = await extractDocxHeaders(buffer);
  const content = normalizeWhitespace(headers ? `${headers}\n\n${value}` : value);
  const headerHtml = headers
    ? headers
        .split("\n")
        .map((h) => `<p>${escapeHtml(h)}</p>`)
        .join("\n")
    : "";
  return { content, contentHtml: headerHtml ? `${headerHtml}\n${html}` : html };
}

// Document content is untrusted; escape it so the stored HTML can never
// become live markup if it's ever rendered. LLM-only use doesn't need this,
// but content_html is one dangerouslySetInnerHTML away from stored XSS.
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Splits normalized flat text on blank lines into <p> blocks — PDFs have no
// HTML source in unpdf, so this is their structured representation.
export function paragraphsToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join("\n");
}

// Collapses runs of blank lines and spaces so one paragraph = one line, at
// most one blank line between paragraphs. Keeps token count for the LLM low
// without changing the readable text itself.
export function normalizeWhitespace(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Headers in a DOCX are separate XML parts (word/header*.xml); pull their
// <w:t> runs out and join them, deduped, since they repeat on every page.
async function extractDocxHeaders(buffer: Buffer): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files)
    .filter((n) => /^word\/header\d*\.xml$/.test(n))
    .sort();
  const parts: string[] = [];
  for (const name of names) {
    const xml = await zip.files[name].async("string");
    const text = [...xml.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)]
      .map((m) => m[1])
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text && !parts.includes(text)) parts.push(text);
  }
  return parts.join("\n");
}

export async function upsertContent(
  supabase: Awaited<ReturnType<typeof createClient>>,
  uid: string,
  bucket: string,
  objectPath: string,
  content: string,
  contentHtml: string,
  status: "ready" | "failed",
  origin: "upload" | "generated" = "upload",
) {
  // First path segment after the user folder is the company folder (null for
  // user-folder-root files). Object paths are prefixed `${uid}/…`.
  const withoutUser = objectPath.replace(new RegExp(`^${uid}/`), "");
  const slashIndex = withoutUser.indexOf("/");
  const company = slashIndex > 0 ? withoutUser.slice(0, slashIndex) : null;
  return supabase.from("doc_contents").upsert(
    {
      bucket,
      path: withoutUser,
      user_id: uid,
      company,
      content,
      content_html: contentHtml || null,
      status,
      origin,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "bucket,path" },
  );
}
