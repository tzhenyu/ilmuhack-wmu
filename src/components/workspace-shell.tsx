"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { createClient } from "@/lib/supabase/browser";
import { ChatDemo } from "@/components/chat-demo";
import { CompanyChangesPanel } from "@/components/company-changes-panel";
import { CompanyInfoPanel } from "@/components/company-info-panel";
import { FilePreviewPanel } from "@/components/file-preview-panel";
import { NotificationBell } from "@/components/notification-bell";
import { ThreeDotMenu } from "@/components/three-dot-menu";
import { isPdf, warmPreviews } from "@/lib/preview-cache";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type DriveFile = {
  id: string;
  name: string;
  isFolder?: boolean;
  mimeType: string;
  size: string | number | null;
  modifiedTime: string | null;
};

type Folder = {
  key: "supabase" | "templates";
  label: string;
  api: string;
  listQuery: string;
  editable: boolean;
};

const SUPABASE_BUCKET = "documents";
// Object path of the templates folder inside the user's own folder — the
// destination for uploads made while the Templates tab is active.
const TEMPLATE_PATH = "template";

const FOLDERS: Folder[] = [
  {
    key: "supabase",
    label: "Supabase",
    api: "/api/supabase-files",
    listQuery: `folderId=${SUPABASE_BUCKET}`,
    editable: true,
  },
];

// Sidebar entry listing the "template" folder of the documents bucket.
const TEMPLATES: Folder = {
  key: "templates",
  label: "Templates",
  api: "/api/supabase-files",
  listQuery: `folderId=${SUPABASE_BUCKET}&path=template`,
  editable: false,
};

function formatSize(size: string | number | null) {
  if (size == null) return "—";
  const bytes = Number(size);
  if (Number.isNaN(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} kb`;
  return `${(kb / 1024).toFixed(1)} Mb`;
}

function formatDate(date: string | null) {
  if (!date) return "—";
  return new Date(date).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function WorkspaceShell() {
  const router = useRouter();
  const { mutate: mutateGlobal } = useSWRConfig();
  const [activeFolder, setActiveFolder] = useState<Folder>(FOLDERS[0]);
  // Errors from mutations (create/rename/delete/upload/…) — listing errors
  // come from SWR separately.
  const [mutationError, setMutationError] = useState<string | null>(null);
  // Width of the right info panel as a percentage of the window, resizable
  // by dragging its left edge. Defaults to a 60:40 split with the file area.
  const [panelWidth, setPanelWidth] = useState(40);
  const panelResizing = useRef(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<"file" | "folder" | null>(null);
  // Current subfolder (per tab) and ancestor stack for "back" navigation.
  const [subfolder, setSubfolder] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [folderPath, setFolderPath] = useState<{ id: string; name: string }[]>([]);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // Row pending deletion confirmation; the dialog opens instead of deleting directly.
  const [deleteTarget, setDeleteTarget] = useState<DriveFile | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  // "New from Template" dialog state.
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  // "Add from Google Drive" dialog state: browse Drive folders and import one
  // into the Supabase documents bucket via /api/drive/sync.
  const [driveDialogOpen, setDriveDialogOpen] = useState(false);
  const [driveFolders, setDriveFolders] = useState<DriveFile[] | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveSelected, setDriveSelected] = useState<DriveFile | null>(null);
  const [importing, setImporting] = useState(false);
  const [templates, setTemplates] = useState<DriveFile[] | null>(null);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<DriveFile | null>(null);
  const [templateDocName, setTemplateDocName] = useState("");
  const [creatingFromTemplate, setCreatingFromTemplate] = useState(false);
  // Drag-and-drop move: id of the folder row currently hovered as a drop target.
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  // Right-panel tab: company info, change history, chat, or file preview.
  const [panelTab, setPanelTab] = useState<"info" | "changes" | "chat" | "preview">("info");
  // File shown in the Preview tab; set by clicking a file row.
  const [previewFile, setPreviewFile] = useState<DriveFile | null>(null);
  // Id of the row last clicked, for a subtle selected highlight.
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Drive import requires a Google-linked identity (Drive scope is granted
  // only through Google OAuth), so detect it once on mount.
  const [googleLinked, setGoogleLinked] = useState(false);

  // Cache key for the current folder listing. SWR keeps the previous list on
  // screen during navigation/refetch and caches per folder+path, so repeated
  // navigations render instantly from cache.
  const listKey =
    activeFolder.key === "templates"
      ? `${TEMPLATES.api}?${TEMPLATES.listQuery}`
      : subfolder
        ? `${activeFolder.api}?${activeFolder.listQuery}&path=${encodeURIComponent(subfolder.id)}`
        : `${activeFolder.api}?${activeFolder.listQuery}`;

  const {
    data: listData,
    error: listError,
    isLoading: loading,
    mutate: mutateFiles,
  } = useSWR<{ files: DriveFile[] }>(listKey, async (url: string) => {
    const res = await fetch(url);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
    return data;
  });
  const files = listData?.files ?? null;
  // Mutation errors (create/rename/delete/upload/…) shown alongside the SWR
  // listing error.
  const error = [
    listError instanceof Error ? listError.message : null,
    mutationError,
  ].find(Boolean) ?? null;
  // After any mutation, revalidate the current listing in the background
  // (cached data stays visible meanwhile).
  const refreshFiles = useCallback(() => {
    void mutateFiles();
  }, [mutateFiles]);

  useEffect(() => {
    const supabase = createClient();
    // getSession reads the local session without a network round-trip.
    supabase.auth
      .getSession()
      .then(({ data }) => {
        const identities = data.session?.user?.identities ?? [];
        setGoogleLinked(identities.some((i) => i.provider === "google"));
      })
      .catch(() => setGoogleLinked(false));
  }, []);

  // Switching sidebar tabs resets the breadcrumb; SWR keeps the per-path
  // cache so revisiting a folder renders instantly. Keyed on the tab only —
  // subfolder navigation mutates that same state, so it must not re-trigger.
  const [lastFolderKey, setLastFolderKey] = useState(activeFolder.key);
  useEffect(() => {
    if (lastFolderKey === activeFolder.key) return;
    setLastFolderKey(activeFolder.key);
    setSubfolder(null);
    setFolderPath([]);
    setSelectedFileId(null);
  }, [activeFolder.key, lastFolderKey]);

  // Right-panel resize: dragging the divider sets the width from the pointer
  // position relative to the window's right edge, clamped to sane bounds.
  useEffect(() => {
    function handleMove(event: MouseEvent) {
      if (!panelResizing.current) return;
      setPanelWidth(
        Math.min(Math.max(((window.innerWidth - event.clientX) / window.innerWidth) * 100, 15), 70),
      );
    }
    function handleUp() {
      panelResizing.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, []);

  async function handleCreate(type: "file" | "folder") {
    if (creating) return;
    const name =
      type === "folder"
        ? window.prompt("Folder name")
        : window.prompt("Document name", "Untitled");
    if (!name || !name.trim()) return;
    setCreating(type);
    setMutationError(null);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          name: name.trim(),
          type,
          path: activeFolder.key === "supabase" ? (subfolder?.id ?? "") : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Create failed: ${res.status}`);
      refreshFiles();
      if (type === "file") {
        router.push(`/editor/x?source=supabase&path=${encodeURIComponent(data.id)}`);
      }
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to create document");
    } finally {
      setCreating(null);
    }
  }

  async function openDriveDialog() {
    setDriveDialogOpen(true);
    setDriveLoading(true);
    setMutationError(null);
    setDriveFolders(null);
    setDriveSelected(null);
    try {
      const res = await fetch("/api/drive/list?folderId=root");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
      setDriveFolders(
        (data.files ?? []).filter((file: DriveFile) => file.isFolder),
      );
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to load Drive folders");
      setDriveFolders([]);
    } finally {
      setDriveLoading(false);
    }
  }

  // Import the selected Drive folder (recursively) into the documents bucket,
  // under the current subfolder if one is open.
  async function handleImportFromDrive() {
    if (!driveSelected || importing) return;
    setImporting(true);
    setMutationError(null);
    try {
      const res = await fetch("/api/drive/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: driveSelected.id,
          name: driveSelected.name,
          path: subfolder?.id ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Import failed: ${res.status}`);
      setDriveDialogOpen(false);
      const parts = [`${data.synced} synced`, `${data.skipped} already present`];
      if (data.errors?.length) parts.push(`${data.errors.length} failed`);
      window.alert(
        `Imported "${driveSelected.name}" from Google Drive: ${parts.join(", ")}.`,
      );
      refreshFiles();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to import from Drive");
    } finally {
      setImporting(false);
    }
  }

  async function openTemplateDialog() {
    setTemplateDialogOpen(true);
    setTemplatesLoading(true);
    setMutationError(null);
    setTemplates(null);
    setSelectedTemplate(null);
    setTemplateDocName("");
    try {
      const res = await fetch(`${TEMPLATES.api}?${TEMPLATES.listQuery}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
      const list = (data.files ?? []).filter(
        (file: DriveFile) => !file.isFolder,
      );
      setTemplates(list);
      if (list.length > 0) {
        setSelectedTemplate(list[0]);
        setTemplateDocName(`From ${list[0].name.replace(/\.docx$/i, "")}`);
      }
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to load templates");
      setTemplates([]);
    } finally {
      setTemplatesLoading(false);
    }
  }

  async function handleCreateFromTemplate() {
    if (!selectedTemplate || creatingFromTemplate) return;
    setCreatingFromTemplate(true);
    setMutationError(null);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          action: "createFromTemplate",
          id: selectedTemplate.id,
          name: templateDocName.trim() || "Untitled",
          path: activeFolder.key === "supabase" ? (subfolder?.id ?? "") : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Create failed: ${res.status}`);
      setTemplateDialogOpen(false);
      if (activeFolder.key === "supabase") {
        refreshFiles();
      }
      router.push(`/editor/x?source=supabase&path=${encodeURIComponent(data.id)}`);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to create from template");
    } finally {
      setCreatingFromTemplate(false);
    }
  }

  async function handleUpload(files: FileList | null) {
    if (!files?.length || uploading) return;
    setUploading(true);
    setMutationError(null);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append("file", file);
        form.append("folderId", SUPABASE_BUCKET);
        // Templates tab uploads land in the "template" folder so they show
        // up in the Templates listing; other tabs use the open subfolder.
        form.append(
          "path",
          activeFolder.key === "templates"
            ? TEMPLATE_PATH
            : (subfolder?.id ?? ""),
        );
        const res = await fetch("/api/supabase-files", { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `Upload failed: ${res.status}`);
      }
      refreshFiles();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to upload document");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  // Runs LLM profile extraction (sections 1-4) over all doc_contents rows of
  // the current folder's company, merging facts into company_profiles.
  async function handleExtractProfile() {
    if (extracting) return;
    const company = activeFolder.key === "supabase" ? (subfolder?.id ?? null) : null;
    if (!company) {
      window.alert(
        "Open a company subfolder first — extraction runs on one company's files at a time.",
      );
      return;
    }
    setExtracting(true);
    setMutationError(null);
    try {
      const res = await fetch("/api/company-profiles/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Extraction failed: ${res.status}`);
      // The profile and the change notifications just changed — refetch both.
      void mutateGlobal(
        (key) =>
          typeof key === "string" &&
          (key.startsWith("/api/company-profiles?company=") ||
            key.startsWith("/api/company-changes")),
        undefined,
        { revalidate: true },
      );
      window.alert(
        `Profile extraction done: ${data.processed} file(s) processed for "${company}"` +
          (typeof data.changesDetected === "number"
            ? `, ${data.changesDetected} change(s) detected.`
            : "."),
      );
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Profile extraction failed");
    } finally {
      setExtracting(false);
    }
  }

  async function handleDelete(file: DriveFile) {
    if (deletingId) return;
    setDeleteTarget(null);
    setDeletingId(file.id);
    setMutationError(null);
    try {
      // Send the object path as a query param: folder markers like
      // "name/.placeholder" contain a slash that doesn't survive being
      // encoded into a Next.js dynamic route segment.
      const res = await fetch(
        `/api/supabase-files/${encodeURIComponent(file.id)}?path=${encodeURIComponent(
          file.isFolder ? `${file.id}/.placeholder` : file.id,
        )}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Delete failed: ${res.status}`);
      refreshFiles();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to delete document");
    } finally {
      setDeletingId(null);
    }
  }

  async function handleDownload(file: DriveFile) {
    if (activeFolder.key !== "supabase") return;
    setMutationError(null);
    try {
      // Same endpoint the editor uses to read bytes; ?path= avoids the
      // Next.js %2F dynamic-segment mangling for uid-prefixed paths.
      const res = await fetch(
        `/api/supabase-files/x?path=${encodeURIComponent(file.id)}`,
      );
      if (!res.ok) throw new Error(`Download failed: ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to download document");
    }
  }

  async function handleRename(file: DriveFile) {
    if (renamingId) return;
    const name = window.prompt("Rename to", file.name);
    if (!name || !name.trim() || name.trim() === file.name) return;
    setRenamingId(file.id);
    setMutationError(null);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          action: "rename",
          id: file.id,
          name: name.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Rename failed: ${res.status}`);
      refreshFiles();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to rename document");
    } finally {
      setRenamingId(null);
    }
  }

  async function handleSyncToSupabase(payload: {
    docId?: string;
    folderId?: string;
    path?: string;
  }) {
    if (syncing) return;
    setSyncing("bulk");
    setMutationError(null);
    try {
      const res = await fetch("/api/drive/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Sync failed: ${res.status}`);
      const parts = [`${data.synced} synced`, `${data.skipped} already present`];
      if (data.errors?.length) parts.push(`${data.errors.length} failed`);
      window.alert(`Drive → Supabase sync: ${parts.join(", ")}.`);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to sync documents");
    } finally {
      setSyncing(null);
    }
  }

  async function handleMove(file: DriveFile, targetFolder: DriveFile | null) {
    // targetFolder null = move to the current listing's parent/root.
    if (activeFolder.key !== "supabase" || deletingId) return;
    const sourcePath = file.id;
    // Supabase child ids are path-prefixed by the list API; the destination
    // path is the target folder's id ("" for root).
    const targetPath = targetFolder?.id ?? "";
    const currentPrefix = subfolder?.id ? `${subfolder.id}/` : "";
    if ((targetPath ? `${targetPath}/` : currentPrefix) === sourcePath) return;
    setMutationError(null);
    setDropTargetId(null);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          action: "move",
          id: sourcePath,
          targetPath,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Move failed: ${res.status}`);
      refreshFiles();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Failed to move document");
    }
  }

  const visible = (files ?? []).filter((file) =>
    file.name.toLowerCase().includes(query.toLowerCase()),
  );

  // Warm the preview cache for the visible files in the background so
  // clicking a row renders (near-)instantly. Bounded concurrency inside.
  useEffect(() => {
    if (visible.length === 0) return;
    const handle = window.setTimeout(() => warmPreviews(visible), 400);
    return () => window.clearTimeout(handle);
  }, [listKey, query, files]);

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-56 shrink-0 flex-col gap-1 border-r p-2">
        <div className="flex gap-1">
          <Button
            variant="default"
            size="sm"
            className="flex-1 justify-center"
            onClick={() => handleCreate("file")}
            disabled={creating !== null}
          >
            {creating === "file" ? "Creating…" : "Add New"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1 justify-center"
            onClick={() => handleCreate("folder")}
            disabled={creating !== null}
          >
            {creating === "folder" ? "Creating…" : "Add Folder"}
          </Button>
        </div>
        {activeFolder.key === "supabase" && subfolder && (
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-center"
            onClick={openTemplateDialog}
            disabled={creatingFromTemplate}
          >
            ⭐ New from Template
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-center"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          title="Upload a .docx or .pdf file"
        >
          {uploading ? "Uploading…" : "Upload Document"}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          multiple
          className="hidden"
          onChange={(event) => handleUpload(event.target.files)}
        />
        {activeFolder.key === "supabase" && subfolder && (
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-center"
            onClick={handleExtractProfile}
            disabled={extracting}
            title="Extract company profile facts (sections 1-4) from this folder's files"
          >
            {extracting ? "Extracting…" : "Extract Profile"}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-center"
          onClick={openDriveDialog}
          disabled={importing || !googleLinked}
          title={
            googleLinked
              ? undefined
              : "Sign in with Google to import from Google Drive"
          }
        >
          {importing ? "Importing…" : "Add from Google Drive"}
        </Button>
        {FOLDERS.map((folder) => (
          <button
            key={folder.key}
            type="button"
            onClick={() => setActiveFolder(folder)}
            className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
              folder.key === activeFolder.key
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <span aria-hidden>📁</span>
            {folder.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setActiveFolder(TEMPLATES)}
          className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
            activeFolder.key === "templates"
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
        >
          <span aria-hidden>⭐</span>
          Templates
        </button>
      </aside>
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget && deletingId === null) {
              setDeleteTarget(null);
            }
          }}
        >
          <div
            className="w-full max-w-sm rounded-lg border bg-card shadow-lg"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm delete"
          >
            <div className="border-b px-4 py-3 text-sm font-semibold">
              Delete {deleteTarget.isFolder ? "folder" : "file"}
            </div>
            <div className="px-4 py-3 text-sm">
              Delete <span className="font-medium">{deleteTarget.name}</span>
              {deleteTarget.isFolder
                ? " and everything inside it? This cannot be undone."
                : "? This cannot be undone."}
            </div>
            <div className="flex justify-end gap-2 px-4 pb-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingId !== null}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => handleDelete(deleteTarget)}
                disabled={deletingId !== null}
              >
                {deletingId === deleteTarget.id ? "Deleting…" : "Delete"}
              </Button>
            </div>
          </div>
        </div>
      )}
      {templateDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget && !creatingFromTemplate) {
              setTemplateDialogOpen(false);
            }
          }}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-lg border bg-card shadow-lg"
            role="dialog"
            aria-modal="true"
            aria-label="New document from template"
          >
            <div className="flex items-center justify-between border-b px-4 py-3">
              <span className="text-sm font-semibold">New document from template</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={() => setTemplateDialogOpen(false)}
                disabled={creatingFromTemplate}
              >
                ✕
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-3">
              {templatesLoading && (
                <p className="text-sm text-muted-foreground">Loading templates…</p>
              )}
              {!templatesLoading && (templates ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No templates yet. Upload documents while the Templates tab is
                  open to add one.
                </p>
              )}
              {!templatesLoading &&
                (templates ?? []).map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm ${
                      selectedTemplate?.id === template.id
                        ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                        : "hover:bg-muted"
                    }`}
                    onClick={() => setSelectedTemplate(template)}
                  >
                    <span aria-hidden>⭐</span>
                    <span className="truncate">{template.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {formatDate(template.modifiedTime)}
                    </span>
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2 border-t px-4 py-3">
              <div className="flex-1">
                <Input
                  value={templateDocName}
                  onChange={(event) => setTemplateDocName(event.target.value)}
                  placeholder="Document name"
                  disabled={creatingFromTemplate}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleCreateFromTemplate();
                  }}
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTemplateDialogOpen(false)}
                disabled={creatingFromTemplate}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleCreateFromTemplate}
                disabled={!selectedTemplate || creatingFromTemplate}
              >
                {creatingFromTemplate ? "Creating…" : "Create"}
              </Button>
            </div>
          </div>
        </div>
      )}
      {driveDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget && !importing) {
              setDriveDialogOpen(false);
            }
          }}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-lg border bg-card shadow-lg"
            role="dialog"
            aria-modal="true"
            aria-label="Add folder from Google Drive"
          >
            <div className="flex items-center justify-between border-b px-4 py-3">
              <span className="text-sm font-semibold">
                Add folder from Google Drive
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={() => setDriveDialogOpen(false)}
                disabled={importing}
              >
                ✕
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-3">
              <p className="mb-2 text-xs text-muted-foreground">
                Pick a Drive folder — it and its documents (DOCX, PDF, Google
                Docs) will be copied into
                {subfolder ? ` "${subfolder.name}"` : " Supabase"}, subfolders
                included.
              </p>
              {driveLoading && (
                <p className="text-sm text-muted-foreground">Loading Drive folders…</p>
              )}
              {!driveLoading && (driveFolders ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No folders found in your Google Drive root.
                </p>
              )}
              {!driveLoading &&
                (driveFolders ?? []).map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm ${
                      driveSelected?.id === folder.id
                        ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                        : "hover:bg-muted"
                    }`}
                    onClick={() => setDriveSelected(folder)}
                  >
                    <span aria-hidden>📁</span>
                    <span className="truncate">{folder.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {formatDate(folder.modifiedTime)}
                    </span>
                  </button>
                ))}
            </div>
            <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDriveDialogOpen(false)}
                disabled={importing}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleImportFromDrive}
                disabled={!driveSelected || importing}
              >
                {importing ? "Importing…" : "Import"}
              </Button>
            </div>
          </div>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col gap-3 p-3">
        <div className="flex min-h-0 flex-1 flex-col rounded-lg border bg-card">
          <div className="flex items-center gap-3 border-b px-4 py-3">
            <span className="text-sm font-semibold">Files</span>
            <div className="max-w-sm flex-1">
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search"
                className="h-8"
              />
            </div>
            <span className="text-sm text-muted-foreground">
              {subfolder?.name ?? activeFolder.label}
            </span>
            <NotificationBell />
            {subfolder && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const next = folderPath.slice(0, -1);
                  const parent = next[next.length - 1] ?? null;
                  setFolderPath(next);
                  setSubfolder(parent);
                  refreshFiles();
                }}
                disabled={loading}
              >
                ← Back
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={refreshFiles}
              disabled={loading}
            >
              Refresh
            </Button>
          </div>
          <div className="grid grid-cols-[1fr_100px_120px_70px] border-b bg-muted/50 px-4 py-2 text-sm font-medium">
            <span>Name</span>
            <span>Size</span>
            <span>Date</span>
            <span />
          </div>
          <div className="flex-1 overflow-y-auto">
            {loading && (
              <p className="px-4 py-3 text-sm text-muted-foreground">Loading files…</p>
            )}
            {error && <p className="px-4 py-3 text-sm text-destructive">{error}</p>}
            {!loading && !error && visible.length === 0 && (
              <p className="px-4 py-3 text-sm text-muted-foreground">No files found.</p>
            )}
            {visible.map((file) =>
              file.isFolder && activeFolder.editable ? (
                <div
                  key={file.id}
                  className={`group grid grid-cols-[1fr_100px_120px_70px] items-center border-b px-4 py-2 text-sm ${
                    dropTargetId === file.id
                      ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                      : selectedFileId === file.id
                        ? "bg-primary/10 hover:bg-primary/20"
                        : "hover:bg-muted/50"
                  }`}
                  onClick={() => setSelectedFileId(file.id)}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTargetId(file.id);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
                    setDropTargetId((current) => (current === file.id ? null : current));
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const draggedId = event.dataTransfer.getData("text/plain");
                    setDropTargetId(null);
                    const dragged = (files ?? []).find((f) => f.id === draggedId);
                    if (dragged && dragged.id !== file.id) handleMove(dragged, file);
                  }}
                >
                  <button
                    type="button"
                    className="flex items-center gap-1 truncate text-left hover:underline"
                    title={`Double-click to open folder ${file.name}`}
                    onDoubleClick={() => {
                      const next = [
                        ...folderPath,
                        ...(subfolder ? [subfolder] : []),
                      ];
                      setFolderPath(next);
                      // Drive navigates by folder id; Supabase by path
                      // (the list API prefixes the path onto child ids).
                      setSubfolder({ id: file.id, name: file.name });
                      setSelectedFileId(null);
                    }}
                  >
                    <span aria-hidden>📁 </span>
                    {file.name}
                  </button>
                  <span className="text-muted-foreground">{formatSize(file.size)}</span>
                  <span className="text-muted-foreground">
                    {formatDate(file.modifiedTime)}
                  </span>
                  <ThreeDotMenu
                    onBusyChange={(busy) =>
                      setDeletingId(busy ? file.id : null)
                    }
                    options={[
                      {
                        label: "Rename",
                        disabled:
                          deletingId !== null || renamingId !== null,
                        onClick: () => handleRename(file),
                      },
                      {
                        label: "Delete",
                        disabled:
                          deletingId !== null || renamingId !== null,
                        onClick: () => setDeleteTarget(file),
                      },
                    ]}
                  />
                </div>
              ) : activeFolder.editable ? (
                <div
                  key={file.id}
                  className={`group grid grid-cols-[1fr_100px_120px_70px] items-center border-b px-4 py-2 text-sm ${
                    selectedFileId === file.id
                      ? "bg-primary/10 hover:bg-primary/20"
                      : "hover:bg-muted/50"
                  }`}
                  draggable
                  onClick={() => {
                    setSelectedFileId(file.id);
                    setPreviewFile(file);
                    setPanelTab("preview");
                  }}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", file.id);
                  }}
                >
                  <button
                    type="button"
                    className="truncate text-left hover:underline"
                    title={
                      isPdf(file)
                        ? `Preview ${file.name}`
                        : `Double-click to open ${file.name} in editor`
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      setSelectedFileId(file.id);
                      setPreviewFile(file);
                      setPanelTab("preview");
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      router.push(
                        `/editor/x?source=supabase&path=${encodeURIComponent(file.id)}`,
                      );
                    }}
                  >
                    {file.name}
                  </button>
                  <span className="text-muted-foreground">{formatSize(file.size)}</span>
                  <span className="text-muted-foreground">
                    {formatDate(file.modifiedTime)}
                  </span>
                  <ThreeDotMenu
                    onBusyChange={(busy) => setDeletingId(busy ? file.id : null)}
                    options={[
                      {
                        label: "Download",
                        disabled: deletingId !== null || renamingId !== null,
                        onClick: () => handleDownload(file),
                      },
                      {
                        label: "Rename",
                        disabled:
                          deletingId !== null || renamingId !== null,
                        onClick: () => handleRename(file),
                      },
                      {
                        label:
                          deletingId === file.id ? "Deleting…" : "Delete",
                        disabled:
                          deletingId !== null || renamingId !== null,
                        onClick: () => setDeleteTarget(file),
                      },
                    ]}
                  />
                </div>
              ) : activeFolder.key === "templates" ? (
                <div
                  key={file.id}
                  className={`grid grid-cols-[1fr_100px_120px_70px] items-center border-b px-4 py-2 text-sm ${
                    selectedFileId === file.id
                      ? "bg-primary/10 hover:bg-primary/20"
                      : "hover:bg-muted/50"
                  }`}
                  onClick={() => {
                    setSelectedFileId(file.id);
                    setPreviewFile(file);
                    setPanelTab("preview");
                  }}
                >
                  <button
                    type="button"
                    className="truncate text-left hover:underline"
                    title={`Double-click to open ${file.name} in editor`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setSelectedFileId(file.id);
                      setPreviewFile(file);
                      setPanelTab("preview");
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      router.push(
                        `/editor/x?source=supabase&template=1&path=${encodeURIComponent(file.id)}`,
                      );
                    }}
                  >
                    <span aria-hidden>⭐ </span>
                    {file.name}
                  </button>
                  <span className="text-muted-foreground">{formatSize(file.size)}</span>
                  <span className="text-muted-foreground">
                    {formatDate(file.modifiedTime)}
                  </span>
                  <ThreeDotMenu
                    onBusyChange={(busy) => setDeletingId(busy ? file.id : null)}
                    options={[
                      {
                        label: "Download",
                        disabled: deletingId !== null || renamingId !== null,
                        onClick: () => handleDownload(file),
                      },
                      {
                        label: "Rename",
                        disabled:
                          deletingId !== null || renamingId !== null,
                        onClick: () => handleRename(file),
                      },
                      {
                        label: deletingId === file.id ? "Deleting…" : "Delete",
                        disabled: deletingId !== null || renamingId !== null,
                        onClick: () => setDeleteTarget(file),
                      },
                    ]}
                  />
                </div>
              ) : null
            )}
          </div>
        </div>
      </main>
      <div
        className="hidden w-1 shrink-0 cursor-col-resize bg-border hover:bg-primary/40 xl:block"
        title="Drag to resize"
        onMouseDown={() => {
          panelResizing.current = true;
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
        }}
      />
      <aside
        className="hidden shrink-0 flex-col border-l p-3 xl:flex"
        style={{ width: `${panelWidth}%` }}
      >
        <div className="mb-3 flex gap-1 rounded-lg border p-1">
          {(["info", "changes", "chat", "preview"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setPanelTab(tab)}
              className={`flex-1 rounded-md px-2 py-1 text-xs font-medium ${
                panelTab === tab
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {tab === "info"
                ? "Company Info"
                : tab === "changes"
                  ? "Changes"
                  : tab === "preview"
                    ? "Preview"
                    : "Chat"}
            </button>
          ))}
        </div>
        {panelTab === "info" && (
          <CompanyInfoPanel
            company={activeFolder.key === "supabase" ? (subfolder?.id ?? null) : null}
          />
        )}
        {panelTab === "changes" && (
          <CompanyChangesPanel
            company={activeFolder.key === "supabase" ? (subfolder?.id ?? null) : null}
          />
        )}
        {panelTab === "chat" && <ChatDemo />}
        {panelTab === "preview" && <FilePreviewPanel file={previewFile} />}
      </aside>
    </div>
  );
}
