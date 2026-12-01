"use client";

import dynamic from "next/dynamic";

const DriveEditor = dynamic(() => import("@/components/drive-editor"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center">
      <span className="text-sm text-muted-foreground">Loading editor…</span>
    </div>
  ),
});

export type DocSource = "drive" | "supabase";

export function DriveEditorLoader({
  docId,
  source,
  isTemplate,
}: {
  docId: string;
  source: DocSource;
  isTemplate?: boolean;
}) {
  // Template-fields UI is reserved for documents opened from the Templates
  // folder. Detection uses the explicit flag from the listing links because
  // Next.js mangles %2F in dynamic route segments, making a `template/`
  // prefix check on docId unreliable.
  const isTemplateDoc =
    isTemplate ??
    (source === "supabase" && docId.startsWith("template/"));
  return <DriveEditor docId={docId} source={source} isTemplate={isTemplateDoc} />;
}
