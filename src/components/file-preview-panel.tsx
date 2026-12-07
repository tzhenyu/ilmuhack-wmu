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
  const [status, setStatus] = useState<"loading" | "rendering" | "ready" | "error">("loading");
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
          console.log("[preview] PDF ready, pages:", data.pages.length);
          setPdfPages(data.pages);
          setStatus("ready");
        } else {
          docxBufferRef.current = data.buffer;
          console.log("[preview] DOCX bytes cached:", data.buffer.byteLength);
          // Mount the container for the render effect; it flips to ready.
          setStatus("rendering");
          setDocxReady(true);
        }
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
  // exists and the buffer is set. The container mounts in "rendering" state,
  // and this effect flips status to "ready" when docx-preview finishes.
  useEffect(() => {
    if (!docxReady || !docxBufferRef.current || !docxContainerRef.current) return;
    let cancelled = false;
    const container = docxContainerRef.current;
    container.innerHTML = "";
    console.log("[preview] rendering DOCX, bytes:", docxBufferRef.current.byteLength);
    void import("docx-preview")
      .then((docx) =>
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
      )
      .then(() => {
        console.log("[preview] DOCX render done");
        if (cancelled) return;
        // docx-preview renders pages at their fixed Word width (21cm), which
        // overflows the narrower side panel and clips. Scale each page down
        // to fit the container (zoom keeps internal layout proportional).
        const page = container.querySelector<HTMLElement>(
          ".docx-wrapper > section.docx",
        );
        if (page && container.clientWidth > 0) {
          const scale = Math.min(
            1,
            (container.clientWidth - 24) / page.offsetWidth,
          );
          if (scale < 1) {
            container
              .querySelectorAll<HTMLElement>(".docx-wrapper > section.docx")
              .forEach((section) => {
                section.style.zoom = String(scale);
              });
            console.log("[preview] DOCX scaled to", scale.toFixed(2));
          }
        }
        if (!cancelled) setStatus("ready");
      })
      .catch((err) => {
        console.error("[preview] DOCX render failed:", err);
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to render DOCX");
          setStatus("error");
        }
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
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold" title={file.name}>
          {file.name}
        </p>
        <a
          href={`/api/supabase-files/x?path=${encodeURIComponent(file.id)}`}
          download={file.name}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium hover:bg-accent"
          title="Download file"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" x2="12" y1="15" y2="3" />
          </svg>
          Download
        </a>
      </div>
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
      {(status === "rendering" || (status === "ready" && pdfPages.length === 0)) && (
        <div
          ref={docxContainerRef}
          className="docx-preview-canvas flex min-h-0 flex-1 justify-center overflow-y-auto rounded-md border bg-muted/50 py-4 [&_.docx-wrapper]:bg-transparent"
        />
      )}
      {status === "rendering" && (
        <p className="text-sm text-muted-foreground">Rendering document…</p>
      )}
    </div>
  );
}
