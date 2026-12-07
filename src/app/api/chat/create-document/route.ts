import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { validateCreateProposal, type ProposalData } from "@/lib/chat-create";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * POST /api/chat/create-document — create a document from a template after
 * the user confirmed the chat proposal card. Body: ProposalData.
 * Returns { ok: true, path } with the new doc's relative object path.
 */
export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const uid = auth.user.id;

  const body = (await req.json().catch(() => null)) as ProposalData | null;
  const check = body && validateCreateProposal(body);
  if (!body || !check?.ok) {
    return NextResponse.json(
      { error: check?.error ?? "Invalid proposal" },
      { status: 400 },
    );
  }

  // The folder must actually exist in the user's bucket — a model-invented
  // folder name fails here instead of silently creating at root.
  const { data: entries, error: listError } = await supabase.storage
    .from("documents")
    .list(`${uid}/`, { limit: 100 });
  if (listError) return NextResponse.json({ error: listError.message }, { status: 500 });
  const folderExists = (entries ?? []).some((e) => e.name === body.folderPath);
  if (!folderExists) return NextResponse.json({ error: "Folder not found" }, { status: 404 });

  const templatePath = `${uid}/${body.templatePath}`;
  const rawName = body.docName.replace(/\.docx$/i, "");
  const target = `${uid}/${body.folderPath}/${rawName}.docx`;

  // Copy template → new doc (same copy semantics as createFromTemplate).
  const { data: blob, error: dlError } = await supabase.storage
    .from("documents")
    .download(templatePath);
  if (dlError || !blob)
    return NextResponse.json({ error: "Template not found" }, { status: 404 });

  const { error: upError } = await supabase.storage
    .from("documents")
    .upload(target, blob, { contentType: DOCX_MIME, upsert: false });
  if (upError) {
    const status = upError.message.includes("exists") ? 409 : 500;
    return NextResponse.json({ error: upError.message }, { status });
  }

  // Extract the copy's text so discovery/fill routes work on it (best-effort,
  // mirrors createFromTemplate).
  try {
    const { extractDocxBuffer, upsertContent } = await import("@/lib/extract");
    const { content, contentHtml } = await extractDocxBuffer(
      Buffer.from(await blob.arrayBuffer()),
    );
    await upsertContent(
      supabase,
      uid,
      "documents",
      `${body.folderPath}/${rawName}.docx`,
      content,
      contentHtml,
      "ready",
    );
  } catch (err) {
    console.error(
      "[chat/create-document] extraction failed for",
      target,
      err instanceof Error ? err.message : err,
    );
  }

  return NextResponse.json(
    { ok: true, path: `${body.folderPath}/${rawName}.docx` },
    { status: 201 },
  );
}
