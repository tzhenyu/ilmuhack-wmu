import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getGoogleAccessToken } from "@/lib/google/drive";
import { extractAndStore } from "@/lib/extract";

const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_MIME = "application/pdf";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

/**
 * POST: copy Google Drive documents into the Supabase "documents" bucket.
 * Body:
 *   { docId }                  — sync one document at the user's bucket root
 *   { folderId, path?, name? } — import a Drive folder as a Supabase folder
 *                                named `name` (or "Imported Folder") inside
 *                                `path`, mirroring its subfolder structure
 *                                ("name/.placeholder" markers like Add Folder)
 *   no body                    — sync every editable document at the Drive root
 * Files already present in the bucket (same name at the same path) are
 * skipped, so this is safe to run repeatedly. All paths land inside the
 * signed-in user's own "{uid}/" prefix.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const token = await getGoogleAccessToken();
  if (!token) {
    return NextResponse.json({ error: "No Google token in session" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    docId?: string;
    folderId?: string;
    path?: string;
    name?: string;
  } | null;
  const uid = data.user.id;
  // Every storage operation lands inside the user's own "{uid}/" prefix.
  const prefix = `${uid}/`;

  // Names already in the bucket, so re-syncs don't duplicate or overwrite.
  const { data: existing } = await supabase.storage
    .from("documents")
    .list(prefix, { limit: 1000 });
  const existingNames = new Set((existing ?? []).map((f) => f.name));

  let synced = 0;
  let skipped = 0;
  const errors: string[] = [];

  async function driveList(q: string) {
    const params = new URLSearchParams({
      pageSize: "100",
      orderBy: "modifiedTime desc",
      fields: "files(id,name,mimeType)",
      q,
    });
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Drive API error: ${res.status}`);
    return ((await res.json()).files ?? []) as Array<{
      id: string;
      name: string;
      mimeType: string;
    }>;
  }

  async function uploadDoc(
    name: string,
    mimeType: string,
    id: string,
    destPath: string,
  ) {
    // Google Docs export as DOCX; everything else keeps its extension.
    const isGoogleDoc = mimeType === GOOGLE_DOC_MIME;
    const fileName = isGoogleDoc
      ? `${name.replace(/\.docx$/i, "")}.docx`
      : name;
    const contentType = isGoogleDoc ? DOCX_MIME : mimeType;
    const target = `${prefix}${destPath ? `${destPath}/${fileName}` : fileName}`;
    if (existingNames.has(target)) {
      skipped++;
      return;
    }

    const idToken = encodeURIComponent(id);
    const url = isGoogleDoc
      ? `https://www.googleapis.com/drive/v3/files/${idToken}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`
      : `https://www.googleapis.com/drive/v3/files/${idToken}?alt=media`;

    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      errors.push(`${target}: download failed (${res.status})`);
      return;
    }

    const bytes = await res.arrayBuffer();
    const { error } = await supabase.storage
      .from("documents")
      .upload(target, bytes, { contentType, upsert: false });
    if (error) {
      errors.push(`${target}: upload failed (${error.message})`);
      return;
    }
    existingNames.add(target);
    synced++;

    // Extract text into doc_contents so profile extraction can see Drive
    // imports too. Extraction failure doesn't lose the stored file.
    const file = new File([bytes], fileName, { type: contentType });
    const extract = await extractAndStore(supabase, "documents", target, file);
    if (!extract.ok) {
      console.error(
        `[drive/sync] extraction failed for ${target}: ${extract.error}`,
      );
    }
  }

  try {
    if (body?.docId) {
      // Single document: fetch its metadata, then upload at the bucket root
      // (or under `path` if the row lived inside a Drive subfolder).
      const idToken = encodeURIComponent(body.docId);
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${idToken}?fields=name,mimeType`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!metaRes.ok) throw new Error(`Drive metadata error: ${metaRes.status}`);
      const meta = await metaRes.json();
      await uploadDoc(meta.name, meta.mimeType, body.docId, "");
    } else if (body?.folderId) {
      // Folder import: the Drive folder itself becomes a Supabase folder
      // (marker + children) inside the user's scope, under `path` if given.
      const basePath = body.path?.replace(/^\/+|\/+$/g, "") ?? "";
      const rootName = body.name?.trim() || "Imported Folder";
      const rootDest = basePath ? `${basePath}/${rootName}` : rootName;
      const rootMarker = `${prefix}${rootDest}/.placeholder`;
      if (!existingNames.has(`${rootDest}/.placeholder`)) {
        const { error } = await supabase.storage
          .from("documents")
          .upload(rootMarker, new Blob([]), { upsert: false });
        if (error && !error.message.includes("exists")) {
          throw new Error(`Folder create failed: ${error.message}`);
        }
        existingNames.add(`${rootDest}/.placeholder`);
      }

      // Walk the Drive folder recursively, mirroring its structure.
      const queue: Array<{ id: string; dest: string }> = [
        { id: body.folderId, dest: rootDest },
      ];
      while (queue.length > 0) {
        const { id, dest } = queue.shift()!;
        const children = await driveList(
          `trashed = false and '${id.replace(/'/g, "\\'")}' in parents`,
        );
        for (const child of children) {
          if (child.mimeType === DRIVE_FOLDER_MIME) {
            const childDest = dest ? `${dest}/${child.name}` : child.name;
            const marker = `${prefix}${childDest}/.placeholder`;
            if (!existingNames.has(marker) && !existingNames.has(childDest)) {
              const { error } = await supabase.storage
                .from("documents")
                .upload(marker, new Blob([]), { upsert: false });
              if (error && !error.message.includes("exists")) {
                errors.push(`${childDest}: folder create failed (${error.message})`);
                continue;
              }
              existingNames.add(marker);
            }
            queue.push({ id: child.id, dest: childDest });
          } else if (
            child.mimeType === DOCX_MIME ||
            child.mimeType === PDF_MIME ||
            child.mimeType === GOOGLE_DOC_MIME
          ) {
            await uploadDoc(child.name, child.mimeType, child.id, dest);
          }
        }
      }
    } else {
      // No body: sync every editable document in the user's Drive root list.
      const files = await driveList(
        "trashed = false and (mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' or mimeType = 'application/vnd.google-apps.document')",
      );
      for (const file of files) {
        await uploadDoc(file.name, file.mimeType, file.id, "");
      }
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Sync failed" },
      { status: 500 },
    );
  }

  return NextResponse.json({ synced, skipped, errors });
}
