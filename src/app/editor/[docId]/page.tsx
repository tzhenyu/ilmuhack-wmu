import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { DriveEditorLoader } from "@/components/drive-editor-loader";
import { createClient } from "@/lib/supabase/server";

async function EditorWithAuth({
  params,
  searchParams,
}: {
  params: Promise<{ docId: string }>;
  searchParams: Promise<{ source?: string; template?: string; path?: string }>;
}) {
  // Authentication and editor rendering require an actual incoming request.
  await connection();

  // Object paths contain slashes; Next.js mangles %2F in dynamic segments,
  // so the listing links pass the path via the `path` query param instead.
  const { docId } = await params;
  const { source, template, path } = await searchParams;
  const resolvedDocId = path ?? docId;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return (
    <DriveEditorLoader
      docId={resolvedDocId}
      source={source === "supabase" ? "supabase" : "drive"}
      isTemplate={template === "1" || undefined}
    />
  );
}

export default function EditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ docId: string }>;
  searchParams: Promise<{ source?: string; template?: string; path?: string }>;
}) {
  return (
    <div className="h-screen">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <span className="text-sm text-muted-foreground">Loading editor…</span>
          </div>
        }
      >
        <EditorWithAuth params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
