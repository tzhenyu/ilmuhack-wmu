import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

type DocLink = {
  id: string;
  name: string;
  modifiedTime: string;
  source: "drive" | "supabase";
};

async function DocumentList() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  const files: DocLink[] = [];
  const errors: string[] = [];

  const { data: stored, error: supabaseError } = await supabase.storage
    .from("documents")
    .list("", { limit: 100, sortBy: { column: "updated_at", order: "desc" } });
  if (supabaseError) {
    errors.push(`Supabase Storage: ${supabaseError.message}`);
  } else {
    for (const file of stored ?? []) {
      if (file.name.endsWith("/")) continue;
      files.push({
        id: file.name,
        name: file.name,
        modifiedTime: file.updated_at ?? file.created_at ?? new Date().toISOString(),
        source: "supabase",
      });
    }
  }

  const token = (await supabase.auth.getSession()).data.session?.provider_token;
  if (token) {
    const params = new URLSearchParams({
      pageSize: "25",
      orderBy: "modifiedTime desc",
      fields: "files(id,name,mimeType,modifiedTime,iconLink)",
      q: "trashed = false and (mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' or mimeType = 'application/vnd.google-apps.document')",
    });
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const data = await res.json();
      for (const file of data.files ?? []) {
        files.push({ ...file, source: "drive" });
      }
    } else {
      errors.push(`Drive API error: ${res.status}`);
    }
  }

  files.sort(
    (a, b) =>
      new Date(b.modifiedTime).getTime() - new Date(a.modifiedTime).getTime(),
  );

  if (files.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        {errors.map((message) => (
          <p key={message} className="text-sm text-destructive">{message}</p>
        ))}
        <p className="text-sm text-muted-foreground">No documents found.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {files.map((file) => (
          <li key={`${file.source}-${file.id}`}>
            <Link
              href={
                file.source === "supabase"
                  ? `/editor/x?source=supabase&path=${encodeURIComponent(file.id)}`
                  : `/editor/${encodeURIComponent(file.id)}?source=${file.source}`
              }
              className="flex items-center justify-between rounded-lg border px-4 py-3 text-sm hover:bg-accent"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{file.name}</span>
                {file.source === "supabase" && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    Supabase
                  </span>
                )}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {new Date(file.modifiedTime).toLocaleString()}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function EditorIndexPage() {
  return (
    <div className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 p-8 font-sans">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Your documents</h1>
        <Link href="/" className="text-sm text-muted-foreground hover:underline">
          ← Home
        </Link>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading documents…</p>}>
        <DocumentList />
      </Suspense>
    </div>
  );
}
