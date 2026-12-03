import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Params = { params: Promise<{ docId: string }> };

/**
 * Resolve the object path for the signed-in user: strip any uid prefix the
 * client echoed back, then force the user's own folder prefix on. This is
 * what enforces per-user isolation on top of the storage.objects RLS
 * policies ((storage.foldername(name))[1] = auth.uid()).
 */
async function resolveUserPath(supabase: Awaited<ReturnType<typeof createClient>>, raw: string) {
  const { data } = await supabase.auth.getUser();
  if (!data.user) return null;
  const uid = data.user.id;
  const path = raw
    .replace(/^\/+|\/+$/g, "")
    .replace(new RegExp(`^${uid}/`), "");
  return { uid, path: `${uid}/${path}` };
}

/** GET: stream the stored DOCX bytes so SuperDoc can open it. */
export async function GET(request: Request, { params }: Params) {
  const supabase = await createClient();
  const searchParams = new URL(request.url).searchParams;
  // Object paths contain slashes; Next.js mangles %2F in dynamic segments,
  // so a `path` query param takes precedence over the docId segment.
  const raw = searchParams.get("path") ?? decodeURIComponent((await params).docId);
  const resolved = await resolveUserPath(supabase, raw);
  if (!resolved) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const bucket = searchParams.get("bucket") ?? "documents";

  const { data: blob, error } = await supabase.storage
    .from(bucket)
    .download(resolved.path);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }

  // The bucket holds both DOCX and PDF uploads; infer the Content-Type from
  // the extension so browser previews (iframe PDF viewer) render correctly.
  const contentType = /\.pdf$/i.test(resolved.path)
    ? "application/pdf"
    : DOCX_MIME;

  return new NextResponse(blob, {
    headers: {
      "Content-Type": contentType,
      "X-Doc-Name": encodeURIComponent(
        resolved.path.replace(new RegExp(`^${resolved.uid}/`), "").replace(/\.docx$/i, ""),
      ),
    },
  });
}

/** PUT: replace the stored document with the uploaded DOCX bytes. */
export async function PUT(request: Request, { params }: Params) {
  const supabase = await createClient();
  const searchParams = new URL(request.url).searchParams;
  // Same as GET: `path` query param beats the dynamic segment (%2F mangling).
  const raw = searchParams.get("path") ?? decodeURIComponent((await params).docId);
  const resolved = await resolveUserPath(supabase, raw);
  if (!resolved) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const bucket = searchParams.get("bucket") ?? "documents";
  const body = await request.arrayBuffer();

  const { error } = await supabase.storage
    .from(bucket)
    .update(resolved.path, body, { contentType: DOCX_MIME });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}

/** DELETE: remove the document from the bucket. */
export async function DELETE(request: Request, { params }: Params) {
  const { docId } = await params;
  const supabase = await createClient();
  const resolved = await resolveUserPath(supabase, decodeURIComponent(docId));
  if (!resolved) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const searchParams = new URL(request.url).searchParams;
  const bucket = searchParams.get("bucket") ?? "documents";
  // The client may send the path via `?path=` (slashes don't survive Next.js
  // dynamic segments) or via the docId segment — resolveUserPath handles both
  // by re-prefixing the user's folder. The user folder itself is listed
  // directly below, so per-user RLS is enforced regardless of input form.
  const path = resolved.path;
  const { uid } = resolved;

  // For folders, also remove anything stored inside (recursive delete).
  const { data: children } = await supabase.storage.from(bucket).list(path);
  const childPaths = (children ?? []).map((child) => `${path}/${child.name}`);

  const targets = childPaths.length > 0 ? [...childPaths, path] : [path];
  const { error } = await supabase.storage.from(bucket).remove(targets);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Also remove the extracted-text rows (public.doc_contents) and any change
  // events sourced from the deleted paths, so no orphaned rows are left
  // behind and dismissed sources don't resurface in notifications.
  await supabase
    .from("doc_contents")
    .delete()
    .eq("bucket", bucket)
    .eq("user_id", uid)
    .in(
      "path",
      targets.map((t) => t.replace(new RegExp(`^${uid}/`), "").replace(/\/\.placeholder$/, "")),
    );

  await supabase
    .from("company_changes")
    .delete()
    .eq("user_id", uid)
    .in(
      "source_path",
      targets.map((t) => t.replace(new RegExp(`^${uid}/`), "").replace(/\/\.placeholder$/, "")),
    );

  return NextResponse.json({ ok: true });
}
