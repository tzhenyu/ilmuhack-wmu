import type { DriveFile } from "./preview-types";

export type PreviewData =
  | { kind: "pdf"; pages: string[] }
  | { kind: "docx"; buffer: ArrayBuffer };

type CacheEntry = {
  promise: Promise<PreviewData>;
};

// Session-lifetime cache: file path + modifiedTime → fetched/rendered
// preview data. ModifiedTime keys mean an edited (re-uploaded) document
// gets a fresh entry automatically; memory is freed on page reload.
const cache = new Map<string, CacheEntry>();

const MAX_CONCURRENT_WARM = 2;
let warming = 0;
const warmQueue: (() => void)[] = [];

function acquireWarmSlot(): Promise<void> {
  if (warming < MAX_CONCURRENT_WARM) {
    warming++;
    return Promise.resolve();
  }
  return new Promise((resolve) => warmQueue.push(() => {
    warming++;
    resolve();
  }));
}

function releaseWarmSlot() {
  warming--;
  warmQueue.shift()?.();
}

export function isPdf(file: Pick<DriveFile, "name" | "mimeType">) {
  return file.mimeType === "application/pdf" || /\.pdf$/i.test(file.name);
}

function cacheKey(file: DriveFile) {
  return `${file.id}|${file.modifiedTime ?? ""}`;
}

async function fetchAndRender(file: DriveFile): Promise<PreviewData> {
  const res = await fetch(
    `/api/supabase-files/x?path=${encodeURIComponent(file.id)}`,
  );
  if (!res.ok) throw new Error(`Failed to load file: ${res.status}`);
  const buffer = await res.arrayBuffer();

  if (isPdf(file)) {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    const doc = await pdfjs.getDocument({ data: buffer }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({
        canvas,
        canvasContext: canvas.getContext("2d")!,
        viewport,
      }).promise;
      pages.push(canvas.toDataURL("image/png"));
    }
    return { kind: "pdf", pages };
  }
  return { kind: "docx", buffer };
}

/**
 * Get (or start) the preview data for a file. Concurrent callers share one
 * in-flight promise; results are cached per path+modifiedTime.
 */
export function ensurePreview(file: DriveFile): Promise<PreviewData> {
  const key = cacheKey(file);
  const existing = cache.get(key);
  if (existing) return existing.promise;
  const entry: CacheEntry = {
    promise: fetchAndRender(file).catch((err) => {
      cache.delete(key);
      throw err;
    }),
  };
  cache.set(key, entry);
  return entry.promise;
}

/**
 * Warm the cache for a batch of files (the current folder listing) in the
 * background, with bounded concurrency so the app stays responsive.
 */
export function warmPreviews(files: DriveFile[]) {
  for (const file of files) {
    if (file.isFolder || cache.has(cacheKey(file))) continue;
    void acquireWarmSlot()
      .then(() => ensurePreview(file))
      .catch(() => {
        // Ignore warm-up failures; the click path will surface the error.
      })
      .finally(releaseWarmSlot);
  }
}

/** Drop everything (used when signing out or debugging). */
export function clearPreviewCache() {
  cache.clear();
}
