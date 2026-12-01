import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Params = { params: Promise<{ docId: string }> };

/** GET: stream the stored DOCX bytes so SuperDoc can open it. */
export async function GET(request: Request, { params }: Params) {
  const { docId } = await params;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const bucket = new URL(request.url).searchParams.get("bucket") ?? "documents";
  const path = decodeURIComponent(docId);

  const { data: blob, error } = await supabase.storage
    .from(bucket)
    .download(path);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }

  return new NextResponse(blob, {
    headers: {
      "Content-Type": DOCX_MIME,
      "X-Doc-Name": encodeURIComponent(path.replace(/\.docx$/i, "")),
    },
  });
}

/** PUT: replace the stored document with the uploaded DOCX bytes. */
export async function PUT(request: Request, { params }: Params) {
  const { docId } = await params;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const bucket = new URL(request.url).searchParams.get("bucket") ?? "documents";
  const path = decodeURIComponent(docId);
  const body = await request.arrayBuffer();

  const { error } = await supabase.storage
    .from(bucket)
    .update(path, body, { contentType: DOCX_MIME });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}

/** DELETE: remove the document from the bucket. */
export async function DELETE(request: Request, { params }: Params) {
  const { docId } = await params;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const searchParams = new URL(request.url).searchParams;
  const bucket = searchParams.get("bucket") ?? "documents";
  // Paths with slashes (e.g. subfolder files, "name/.placeholder" folder
  // markers) don't survive URL path encoding in Next.js dynamic segments,
  // so a `path` query param takes precedence when given.
  const path = searchParams.get("path") ?? decodeURIComponent(docId);

  // For folders, also remove anything stored inside (recursive delete).
  const { data: children } = await supabase.storage.from(bucket).list(path);
  const childPaths = (children ?? []).map((child) => `${path}/${child.name}`);

  const targets = childPaths.length > 0 ? [...childPaths, path] : [path];
  const { error } = await supabase.storage.from(bucket).remove(targets);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Also remove the extracted-text rows (public.doc_contents) for everything
  // that was deleted, so no orphaned content is left behind.
  await supabase
    .from("doc_contents")
    .delete()
    .eq("bucket", bucket)
    .in(
      "path",
      targets.map((t) => t.replace(/\/\.placeholder$/, "")),
    );

  return NextResponse.json({ ok: true });
}
