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
  const searchParams = new URL(request.url).searchParams;
  const raw = searchParams.get("path") ?? decodeURIComponent(docId);
  const resolved = await resolveUserPath(supabase, raw);
  if (!resolved) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const bucket = searchParams.get("bucket") ?? "documents";
  const { uid, path } = resolved;
  if (!path.startsWith(`${uid}/`) || path === `${uid}/` || path.split("/").some(part => part === "." || part === "..")) return NextResponse.json({ error: "Invalid file path" }, { status: 400 });

  // Storage folders are virtual. Collect actual objects (including markers)
  // before removing anything; a failed listing must not be treated as empty.
  async function collectObjects(objectPath: string): Promise<string[]> {
    const entries: { name: string; metadata?: unknown }[] = [];
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await supabase.storage.from(bucket).list(objectPath, { limit: 100, offset });
      if (error) throw new Error(error.message);
      entries.push(...(data ?? []));
      if (!data || data.length < 100) break;
    }
    if (!entries.length) return [objectPath];
    const objects: string[] = [];
    for (const child of entries) {
      const childPath = `${objectPath}/${child.name}`;
      if (child.metadata) objects.push(childPath);
      else objects.push(...await collectObjects(childPath));
    }
    return objects;
  }
  let targets: string[];
  try {
    targets = await collectObjects(path);
    for (let offset = 0; offset < targets.length; offset += 100) {
      const { error } = await supabase.storage.from(bucket).remove(targets.slice(offset, offset + 100));
      if (error) throw new Error(error.message);
    }
  } catch (err) { return NextResponse.json({ error: err instanceof Error ? err.message : "Delete failed" }, { status: 500 }); }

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
