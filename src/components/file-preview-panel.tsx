"use client";

import { useEffect, useRef, useState } from "react";
import { ensurePreview, isPdf } from "@/lib/preview-cache";
import type { DriveFile } from "@/lib/preview-types";

/**
 * Right-panel tab that previews a clicked file: PDFs via pdf.js rendered
 * onto white canvases (avoids the browser viewer's dark toolbar/gray
 * backdrop) and DOCX via docx-preview (real document layout). Data comes
 * from the shared preview cache, which is warmed in the background when a
 * folder listing loads.
 */
export function FilePreviewPanel({ file }: { file: DriveFile | null }) {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [pdfPages, setPdfPages] = useState<string[]>([]);
  const docxBufferRef = useRef<ArrayBuffer | null>(null);
  const docxContainerRef = useRef<HTMLDivElement>(null);
  const [docxReady, setDocxReady] = useState(false);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;

    setStatus("loading");
    setError(null);
    setPdfPages([]);
    setDocxReady(false);
    docxBufferRef.current = null;

    ensurePreview(file)
      .then(async (data) => {
        if (cancelled) return;
        if (data.kind === "pdf") {
          setPdfPages(data.pages);
        } else {
          // docx-preview renders synchronously into the container once the
          // (cached) bytes are here.
          docxBufferRef.current = data.buffer;
          setDocxReady(true);
          return;
        }
        setStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load preview");
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [file?.id, file?.modifiedTime]);

  // Render the DOCX (usually instantly, bytes are cached) once the container
  // exists and the buffer is set.
  useEffect(() => {
    if (!docxReady || !docxBufferRef.current || !docxContainerRef.current) return;
    let cancelled = false;
    const container = docxContainerRef.current;
    container.innerHTML = "";
    void import("docx-preview").then((docx) =>
      docx.renderAsync(
        docxBufferRef.current!,
        container,
        undefined,
        {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
        },
      ),
    ).then(() => {
      if (!cancelled) setStatus("ready");
    });
    return () => {
      cancelled = true;
    };
  }, [docxReady]);

  if (!file) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <p className="text-sm text-muted-foreground">
          Click a file to preview it here.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="truncate text-sm font-semibold" title={file.name}>
        {file.name}
      </p>
      {status === "loading" && (
        <p className="text-sm text-muted-foreground">Loading preview…</p>
      )}
      {status === "error" && (
        <p className="text-sm text-destructive">{error}</p>
      )}
      {status === "ready" && pdfPages.length > 0 && (
        <div className="pdf-preview min-h-0 flex-1 space-y-4 overflow-y-auto rounded-md border bg-white py-6">
          {pdfPages.map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={i}
              src={src}
              alt={`Page ${i + 1} of ${file.name}`}
              className="mx-auto block max-w-full px-4"
            />
          ))}
        </div>
      )}
      {status === "ready" && pdfPages.length === 0 && (
        <div
          ref={docxContainerRef}
          className="docx-preview-canvas min-h-0 flex-1 overflow-y-auto rounded-md border bg-muted/50"
        />
      )}
    </div>
  );
}
