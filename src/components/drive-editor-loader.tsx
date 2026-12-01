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
}: {
  docId: string;
  source: DocSource;
}) {
  return <DriveEditor docId={docId} source={source} />;
}
