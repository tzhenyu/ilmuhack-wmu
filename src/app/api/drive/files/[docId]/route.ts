import { NextResponse } from "next/server";
import { getGoogleAccessToken } from "@/lib/google/drive";

const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function paramsToken(docId: string) {
  return encodeURIComponent(docId);
}

/** GET: fetch the document's bytes as DOCX so SuperDoc can open it. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ docId: string }> },
) {
  const { docId } = await params;
  const token = await getGoogleAccessToken();
  if (!token) {
    return NextResponse.json({ error: "Google Drive is not connected. Reconnect Google Drive and try again." }, { status: 401 });
  }

  // Export native Google Docs to DOCX; fetch real .docx files directly.
  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${paramsToken(docId)}?fields=name,mimeType`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!metaRes.ok) {
    return NextResponse.json(
      { error: `Drive metadata error: ${metaRes.status}` },
      { status: metaRes.status },
    );
  }
  const meta = await metaRes.json();

  const url =
    meta.mimeType === GOOGLE_DOC_MIME
      ? `https://www.googleapis.com/drive/v3/files/${paramsToken(docId)}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`
      : `https://www.googleapis.com/drive/v3/files/${paramsToken(docId)}?alt=media`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    return NextResponse.json(
      { error: `Drive download error: ${res.status}` },
      { status: res.status },
    );
  }

  return new NextResponse(res.body, {
    headers: {
      "Content-Type": DOCX_MIME,
      "Content-Disposition": `inline; filename="${encodeURIComponent(meta.name ?? "document")}.docx"`,
      "X-Doc-Name": encodeURIComponent(meta.name ?? "document"),
    },
  });
}

/** PUT: replace the Drive file's content with the uploaded DOCX bytes. */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ docId: string }> },
) {
  const { docId } = await params;
  const token = await getGoogleAccessToken();
  if (!token) {
    return NextResponse.json({ error: "Google Drive is not connected. Reconnect Google Drive and try again." }, { status: 401 });
  }

  const body = await request.arrayBuffer();
  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${paramsToken(docId)}?uploadType=media`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": DOCX_MIME,
      },
      body,
    },
  );

  if (!res.ok) {
    return NextResponse.json(
      { error: `Drive upload error: ${res.status}` },
      { status: res.status },
    );
  }

  return NextResponse.json({ ok: true });
}
