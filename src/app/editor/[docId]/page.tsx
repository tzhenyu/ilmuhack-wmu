import { Suspense } from "react";
import { redirect } from "next/navigation";
import { DriveEditorLoader } from "@/components/drive-editor-loader";
import { createClient } from "@/lib/supabase/server";

type DocSource = "drive" | "supabase";

async function EditorWithAuth({
  params,
  searchParams,
}: {
  params: Promise<{ docId: string }>;
  searchParams: Promise<{ source?: string; template?: string }>;
}) {
  const { docId } = await params;
  const { source, template } = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return (
    <DriveEditorLoader
      docId={docId}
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
  searchParams: Promise<{ source?: string; template?: string }>;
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
