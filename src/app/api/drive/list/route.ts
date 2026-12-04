import { NextResponse } from "next/server";
import { getGoogleAccessToken } from "@/lib/google/drive";

const FOLDER_MIME = "application/vnd.google-apps.folder";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_MIME = "application/pdf";
const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";

/**
 * Lists Google Drive files for the signed-in user. When a folderId is given,
 * lists that folder's children; otherwise lists files in "My Drive".
 */
export async function GET(request: Request) {
  const token = await getGoogleAccessToken();
  if (!token) {
    return NextResponse.json({ error: "Google Drive is not connected. Reconnect Google Drive and try again." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const folderId = searchParams.get("folderId");
  if (folderId && !/^[a-zA-Z0-9_-]+$/.test(folderId)) return NextResponse.json({ error: "Invalid folder ID" }, { status: 400 });

  const q = folderId
    ? `'${folderId}' in parents and trashed = false`
    : "'root' in parents and trashed = false";
  const mimeFilter = `and (mimeType = '${FOLDER_MIME}' or mimeType = '${DOCX_MIME}' or mimeType = '${PDF_MIME}' or mimeType = '${GOOGLE_DOC_MIME}')`;

  const params = new URLSearchParams({
    pageSize: "100",
    orderBy: "folder,modifiedTime desc",
    fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime)",
    q: `${q} ${mimeFilter}`,
  });

  const files: { id: string; name: string; mimeType: string; size?: string | number | null; modifiedTime?: string | null }[] = [];
  do {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!res.ok) return NextResponse.json({ error: `Drive API error: ${res.status}` }, { status: res.status });
    const data = await res.json();
    files.push(...(data.files ?? []));
    if (data.nextPageToken) params.set("pageToken", data.nextPageToken);
    else params.delete("pageToken");
  } while (params.has("pageToken"));
  return NextResponse.json(
    {
      files: files.map((file: { id: string; name: string; mimeType: string; size?: string | number | null; modifiedTime?: string | null }) => ({
        ...file,
        isFolder: file.mimeType === FOLDER_MIME,
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
/**
 * POST { name } — create a folder in Drive. Takes an optional parentId
 * (defaults to "root") so folders can be created inside the current view.
 */
export async function POST(request: Request) {
  const token = await getGoogleAccessToken();
  if (!token) {
    return NextResponse.json({ error: "Google Drive is not connected. Reconnect Google Drive and try again." }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    name?: string;
    parentId?: string;
  } | null;
  const name = body?.name?.trim();
  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  const parentId = body?.parentId?.trim() || "root";

  const res = await fetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      parents: [parentId],
    }),
  });

  if (!res.ok) {
    const detail = await res.text();
    return NextResponse.json(
      { error: `Drive API error: ${res.status} ${detail}` },
      { status: res.status },
    );
  }

  const folder = await res.json();
  return NextResponse.json(
    { ok: true, id: folder.id, name: folder.name },
    { status: 201 },
  );
}
