import { NextResponse } from "next/server";
import { getGoogleAccessToken } from "@/lib/google/drive";

/** Lists editable Google Drive documents (DOCX files and native Google Docs). */
export async function GET() {
  const token = await getGoogleAccessToken();
  if (!token) {
    return NextResponse.json({ error: "Google Drive is not connected. Reconnect Google Drive and try again." }, { status: 401 });
  }

  const params = new URLSearchParams({
    pageSize: "25",
    orderBy: "modifiedTime desc",
    fields: "files(id,name,mimeType,modifiedTime,iconLink)",
    q: "trashed = false and (mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' or mimeType = 'application/vnd.google-apps.document')",
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    return NextResponse.json(
      { error: `Drive API error: ${res.status}` },
      { status: res.status },
    );
  }

  const data = await res.json();
  return NextResponse.json({ files: data.files ?? [] });
}
