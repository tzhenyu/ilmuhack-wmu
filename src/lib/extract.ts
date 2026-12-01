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
  const buffer = Buffer.from(await file.arrayBuffer());
  console.log(
    `[extract] ${bucket}/${objectPath} (${file.type}, ${buffer.length} bytes) — extracting…`,
  );

  let content = "";
  try {
    if (file.type === "application/pdf") {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: true });
      content = text;
    } else {
      const mammoth = await import("mammoth");
      const { value } = await mammoth.extractRawText({ buffer });
      content = value;
    }
  } catch (err) {
    console.error(
      `[extract] FAILED for ${bucket}/${objectPath}:`,
      err instanceof Error ? err.message : err,
    );
    // The file itself is already stored — record the failure so the UI can
    // show it and extraction can be retried later.
    await upsertContent(supabase, bucket, objectPath, "", "failed");
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Text extraction failed",
    };
  }

  const { error } = await upsertContent(
    supabase,
    bucket,
    objectPath,
    content,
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

async function upsertContent(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  objectPath: string,
  content: string,
  status: "ready" | "failed",
) {
  // First path segment is the company folder (null for bucket-root files).
  const slashIndex = objectPath.indexOf("/");
  const company = slashIndex > 0 ? objectPath.slice(0, slashIndex) : null;
  return supabase.from("doc_contents").upsert(
    {
      bucket,
      path: objectPath,
      company,
      content,
      status,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "bucket,path" },
  );
}
