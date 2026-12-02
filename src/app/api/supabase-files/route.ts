import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { extractAndStore } from "@/lib/extract";

/**
 * CRUD for documents stored in Supabase Storage.
 * GET    ?folderId=<bucket>  — list files in the bucket
 * POST   { folderId, name, type: "file" | "folder" } — create a blank DOCX
 *        document or a folder (empty placeholder object "name/.placeholder")
 * POST   { folderId, action: "rename", id, name } — rename an object (or a
 *        whole folder, recursively) keeping it in the same parent folder
 * POST   { folderId, action: "move", id, targetPath } — move an object (or a
 *        whole folder, recursively) to targetPath ("" = bucket root)
 * POST   { folderId, action: "makeTemplate", id } — copy a document into the
 *        "template" folder of the same bucket (folder created if missing)
 * POST   { folderId, action: "createFromTemplate", id, name, path } — copy a
 *        template file into a new document (optionally inside a subfolder path)
 * POST   multipart/form-data { file, folderId?, path? } — upload an existing
 *        .docx or .pdf file (the only accepted types)
 */
const DEFAULT_BUCKET = "documents";
const BLANK_DOCX_BASE64 =
  "UEsDBBQAAAAIAAWCgV15bjPX6AAAAK0BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH1QyU7DMBD9FWuuKHHggBCK0wPLETiUDxjZk8SqN3nc0v49Tlt6QIXjzFv1+tXeO7GjzDYGBbdtB4KCjsaGScHn+rV5AMEFg0EXAyk4EMNq6NeHRCyqNrCCuZT0KCXrmTxyGxOFiowxeyz1zJNMqDc4kbzrunupYygUSlMWDxj6Zxpx64p42df3qUcmxyCeTsQlSwGm5KzGUnG5C+ZXSnNOaKvyyOHZJr6pBJBXExbk74Cz7r0Ok60h8YG5vKGvLPkVs5Em6q2vyvZ/mys94zhaTRf94pZy1MRcF/euvSAebfjpL49zD99QSwMEFAAAAAgABYKBXZv9N+qtAAAAKQEAAAsAAABfcmVscy8ucmVsc43POw7CMAwG4KtE3mlaBoRQ0y4IqSsqB7ASN61oHkrCo7cnAwNFDIy2f3+W6/ZpZnanECdnBVRFCYysdGqyWsClP232wGJCq3B2lgQsFKFt6jPNmPJKHCcfWTZsFDCm5A+cRzmSwVg4TzZPBhcMplwGzT3KK2ri27Lc8fBpwNpknRIQOlUB6xdP/9huGCZJRydvhmz6ceIrkWUMmpKAhwuKq3e7yCzwpuarF5sXUEsDBBQAAAAIAAWCgV2ZCVxZiwAAAK4AAAARAAAAd29yZC9kb2N1bWVudC54bWxFjUEOgjAQRa9CZi+DLowhFHaeQA9Q2xFI6EzTqSK3tyyMq5+Xn7zXDZ+wVG9KOgsbONYNVMRO/MyjgfvterhApdmyt4swGdhIYei7tfXiXoE4V0XA2q4Gppxji6huomC1lkhcvqekYHPBNOIqycckjlSLPyx4apozBjsz7MqH+G3fiH2HP8R/qv8CUEsBAhQDFAAAAAgABYKBXXluM9foAAAArQEAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAMUAAAACAAFgoFdm/036q0AAAApAQAACwAAAAAAAAAAAAAAgAEZAQAAX3JlbHMvLnJlbHNQSwECFAMUAAAACAAFgoFdmQlcWYsAAACuAAAAEQAAAAAAAAAAAAAAgAHvAQAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAMAAwC5AAAAqQIAAAAA";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_MIME = "application/pdf";
// Only these file types may be uploaded.
const ALLOWED_MIMES = new Set([DOCX_MIME, PDF_MIME]);

// Clients may pass ids/paths echoed back from GET (which include the uid
// prefix) or bare relative paths — strip the prefix, then always re-apply
// it so every storage operation lands inside the user's own folder.
function makeScope(uid: string) {
  return {
    rel: (p?: string | null) =>
      (p ?? "").replace(/^\/+|\/+$/g, "").replace(new RegExp(`^${uid}/`), ""),
    inUser: (p: string) => `${uid}/${p}`,
  };
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const uid = data.user.id;
  const { rel } = makeScope(uid);

  const { searchParams } = new URL(request.url);
  const bucket = searchParams.get("folderId") ?? DEFAULT_BUCKET;
  if (bucket === "root") {
    return NextResponse.json(
      { error: "folderId=root only applies to Drive; pass a bucket name" },
      { status: 400 },
    );
  }
  // Optional subfolder path inside the user's own folder, e.g. "Reports/2026".
  const path = rel(searchParams.get("path"));
  const prefix = `${uid}/${path ? `${path}/` : ""}`;

  const { data: files, error } = await supabase.storage
    .from(bucket)
    .list(`${uid}/${path}`, {
      limit: 100,
      sortBy: { column: "updated_at", order: "desc" },
    });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    // Short private cache: repeat navigations are served from the browser
    // cache, then revalidated in the background (stale-while-revalidate).
    headers: {
      "Cache-Control": "private, max-age=15, stale-while-revalidate=60",
    },
    files: (files ?? [])
      .filter(
      (file) =>
        !file.name.endsWith("/") &&
        file.name !== ".placeholder" &&
        // The "template" folder (used by makeTemplate) is only for the
        // templates UI, not the regular folder listing — hidden at the top
        // level; a user-named folder can't collide unless literally "template".
        !(path === "" && file.name === TEMPLATE_FOLDER),
    )
      .map((file) => ({
        // The id is the object path relative to the bucket (including any
        // subfolder prefix) — the download/update/delete routes prepend the
        // bucket, so this is the correct object path everywhere.
        id: `${prefix}${file.name}`,
        name: file.name,
        // An object without metadata is a folder (a "name/.placeholder"
        // marker created by POST with type "folder").
        isFolder: !file.metadata,
        mimeType: file.metadata?.mimetype ?? "",
        size: file.metadata?.size ?? null,
        modifiedTime: file.updated_at ?? file.created_at,
      })),
  });
}

// Folder where template copies are stored (inside the documents bucket).
const TEMPLATE_FOLDER = "template";

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const uid = data.user.id;
  const { rel, inUser } = makeScope(uid);
  const prefix = `${uid}/`;

  // Multipart upload: add an existing .docx or .pdf file.
  if (request.headers.get("content-type")?.includes("multipart/form-data")) {
    return handleUpload(request, supabase, uid);
  }

  const body = (await request.json().catch(() => null)) as {
    folderId?: string;
    name?: string;
    type?: "file" | "folder";
    path?: string;
    action?: "move" | "makeTemplate" | "createFromTemplate" | "rename";
    id?: string;
    targetPath?: string;
  } | null;
  const bucket = body?.folderId ?? DEFAULT_BUCKET;
  const rawName = body?.name?.trim() || "Untitled";
  // Optional subfolder path inside the user's own folder where the item is created.
  const basePath = rel(body?.path);

  if (body?.action === "rename") {
    return handleRename(supabase, bucket, uid, rel, inUser, body);
  }

  if (body?.action === "move") {
    return handleMove(supabase, bucket, uid, rel, inUser, body);
  }

  if (body?.action === "makeTemplate") {
    return handleMakeTemplate(supabase, bucket, uid, rel, inUser, body);
  }

  if (body?.action === "createFromTemplate") {
    return handleCreateFromTemplate(supabase, bucket, uid, rel, inUser, body);
  }

  if (body?.type === "folder") {
    const objectPath = `${prefix}${basePath ? `${basePath}/` : ""}${rawName}/.placeholder`;
    const { error } = await supabase.storage
      .from(bucket)
      .upload(objectPath, new Blob([]), { upsert: false });
    if (error) {
      const status = error.message.includes("exists") ? 409 : 500;
      return NextResponse.json({ error: error.message }, { status });
    }
    return NextResponse.json({ ok: true, id: rawName, name: rawName }, { status: 201 });
  }

  const name = `${prefix}${basePath ? `${basePath}/` : ""}${rawName.replace(/\.docx$/i, "")}.docx`;

  const bytes = Buffer.from(BLANK_DOCX_BASE64, "base64");
  const { error } = await supabase.storage
    .from(bucket)
    .upload(name, bytes, { contentType: DOCX_MIME, upsert: false });

  if (error) {
    const status = error.message.includes("exists") ? 409 : 500;
    return NextResponse.json({ error: error.message }, { status });
  }

  return NextResponse.json({ ok: true, id: name, name }, { status: 201 });
}

async function handleMove(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  uid: string,
  rel: (p?: string | null) => string,
  inUser: (p: string) => string,
  body: { id?: string; targetPath?: string },
) {
  const sourcePath = inUser(rel(body.id));
  const targetPath = rel(body.targetPath);
  if (!body.id?.trim()) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }
  const sourceName = sourcePath.split("/").pop() ?? sourcePath;
  const target = inUser(`${targetPath ? `${targetPath}/` : ""}${sourceName}`);

  if (target === sourcePath) {
    return NextResponse.json({ error: "Already in this folder" }, { status: 400 });
  }
  // Moving a folder into itself would corrupt the copy loop.
  if (target.startsWith(`${sourcePath}/`)) {
    return NextResponse.json(
      { error: "Cannot move a folder into itself" },
      { status: 400 },
    );
  }

  try {
    await copyObject(supabase, bucket, sourcePath, target);
    await removePath(supabase, bucket, sourcePath);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Move failed" },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, id: target, name: sourceName });
}

/**
 * Rename an object (or a folder's whole subtree) in place: copy to a sibling
 * path with the new name, delete the old one, and carry any doc_contents row
 * over so extracted text keeps working under the new path.
 */
async function handleRename(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  uid: string,
  rel: (p?: string | null) => string,
  inUser: (p: string) => string,
  body: { id?: string; name?: string },
) {
  const sourcePath = inUser(rel(body.id));
  const newName = body.name?.trim();
  if (!body.id?.trim() || !newName) {
    return NextResponse.json({ error: "Missing id or name" }, { status: 400 });
  }

  // Compute the parent from the RELATIVE path — sourcePath already carries
  // the uid prefix, and inUser() would prefix it a second time.
  const relSource = rel(body.id);
  const parentPath = relSource.split("/").slice(0, -1).join("/");
  // Keep a .docx extension on documents, like createFromTemplate does.
  const isDocx = sourcePath.toLowerCase().endsWith(".docx");
  const safeName = isDocx && !newName.toLowerCase().endsWith(".docx")
    ? `${newName}.docx`
    : newName;
  const target = inUser(`${parentPath ? `${parentPath}/` : ""}${safeName}`);

  if (target === sourcePath) {
    return NextResponse.json({ ok: true, id: target, name: safeName });
  }

  try {
    await copyObject(supabase, bucket, sourcePath, target);
    await removePath(supabase, bucket, sourcePath);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Rename failed" },
      { status: 500 },
    );
  }

  // Carry over the extracted-text row for the file itself (folders have no
  // row; any nested rows keep their old path and will re-extract on upload
  // semantics — a folder rename is rare enough to leave as-is).
  const oldRel = sourcePath.replace(`${uid}/`, "");
  const newRel = target.replace(`${uid}/`, "");
  await supabase
    .from("doc_contents")
    .update({ path: newRel })
    .eq("bucket", bucket)
    .eq("user_id", uid)
    .eq("path", oldRel);

  // Keep change-event source paths pointing at the renamed file too.
  await supabase
    .from("company_changes")
    .update({ source_path: newRel })
    .eq("user_id", uid)
    .eq("source_path", oldRel);

  return NextResponse.json({ ok: true, id: target, name: safeName });
}

/**
 * Copy a document into the "template" folder of the user's own folder. The
 * folder is created (via its .placeholder marker) on first use; an existing
 * file of the same name there is overwritten with the latest content.
 */
async function handleMakeTemplate(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  uid: string,
  rel: (p?: string | null) => string,
  inUser: (p: string) => string,
  body: { id?: string },
) {
  const sourcePath = inUser(rel(body.id));
  if (!body.id?.trim()) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }
  const sourceName = sourcePath.split("/").pop() ?? sourcePath;
  const targetPath = `${uid}/${TEMPLATE_FOLDER}/${sourceName}`;

  try {
    // Ensure the template folder exists (idempotent: upsert the marker).
    await supabase.storage
      .from(bucket)
      .upload(`${uid}/${TEMPLATE_FOLDER}/.placeholder`, new Blob([]), { upsert: true });
    await copyObject(supabase, bucket, sourcePath, targetPath);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Copy to templates failed" },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, id: targetPath, name: sourceName });
}

/**
 * Copy a template file from the user's "template" folder into a new document
 * under the same user folder, with ".docx" appended if the name implied it.
 */
async function handleCreateFromTemplate(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  uid: string,
  rel: (p?: string | null) => string,
  inUser: (p: string) => string,
  body: { id?: string; name?: string; path?: string },
) {
  const templatePath = inUser(rel(body.id));
  if (!body.id?.trim() || !templatePath.startsWith(`${uid}/${TEMPLATE_FOLDER}/`)) {
    return NextResponse.json(
      { error: "id must be a template object path" },
      { status: 400 },
    );
  }
  const templateName = templatePath.split("/").pop() ?? templatePath;
  const basePath = rel(body.path);
  const rawName = body.name?.trim() || `From ${templateName}`;
  const target = inUser(`${basePath ? `${basePath}/` : ""}${
    rawName.replace(/\.docx$/i, "")
  }.docx`);

  try {
    await copyObject(supabase, bucket, templatePath, target);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Copy from template failed" },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, id: target, name: target }, { status: 201 });
}

/** Recursively copy an object (or a folder's whole subtree) to a new path. */
async function copyObject(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  from: string,
  to: string,
) {
  const { data: entries } = await supabase.storage.from(bucket).list(from);
  if (entries && entries.length > 0) {
    // A folder: copy children first, then the marker.
    for (const entry of entries) {
      await copyObject(supabase, bucket, `${from}/${entry.name}`, `${to}/${entry.name}`);
    }
    return;
  }

  const { data: blob, error } = await supabase.storage.from(bucket).download(from);
  if (error) throw new Error(error.message);
  const { error: uploadError } = await supabase.storage.from(bucket).upload(to, blob, {
    upsert: true,
  });
  if (uploadError) throw new Error(uploadError.message);
}

/** Remove an object plus anything stored inside it. */
async function removePath(
  supabase: Awaited<ReturnType<typeof createClient>>,
  bucket: string,
  path: string,
) {
  const { data: children } = await supabase.storage.from(bucket).list(path);
  const childPaths = (children ?? []).map((child) => `${path}/${child.name}`);
  const targets = childPaths.length > 0 ? [...childPaths, path] : [path];
  const { error } = await supabase.storage.from(bucket).remove(targets);
  if (error) throw new Error(error.message);
}

async function handleUpload(
  request: Request,
  supabase: Awaited<ReturnType<typeof createClient>>,
  uid: string,
) {
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  if (!ALLOWED_MIMES.has(file.type)) {
    return NextResponse.json(
      { error: "Only .docx and .pdf files can be uploaded" },
      { status: 415 },
    );
  }

  const bucket = (form?.get("folderId") as string | null) ?? DEFAULT_BUCKET;
  const basePath = (form?.get("path") as string | null)
    ?.replace(/^\/+|\/+$/g, "")
    .replace(new RegExp(`^${uid}/`), "") ?? "";
  const objectPath = `${uid}/${basePath ? `${basePath}/` : ""}${file.name}`;
  console.log(`[upload] ${file.name} → ${bucket}/${objectPath} (${file.type}, ${file.size} bytes)`);

  const { error } = await supabase.storage.from(bucket).upload(objectPath, file, {
    contentType: file.type,
    upsert: false,
  });
  if (error) {
    const status = error.message.includes("exists") ? 409 : 500;
    console.error(`[upload] FAILED: ${error.message}`);
    return NextResponse.json({ error: error.message }, { status });
  }
  console.log(`[upload] ✓ stored ${bucket}/${objectPath}`);

  // Extract text into public.doc_contents (same request, server-side). The
  // file is already stored, so an extraction failure only degrades the
  // response — it doesn't lose the upload.
  const extract = await extractAndStore(supabase, bucket, objectPath, file);

  return NextResponse.json(
    {
      ok: true,
      id: objectPath,
      name: file.name,
      extraction: extract.ok ? "ready" : "failed",
      extractionError: extract.ok ? undefined : extract.error,
    },
    { status: 201 },
  );
}
