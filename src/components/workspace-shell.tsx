"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { createClient } from "@/lib/supabase/browser";
import { ChatDemo } from "@/components/chat-demo";
import { CompanyChangesPanel } from "@/components/company-changes-panel";
import { CompanyInfoPanel } from "@/components/company-info-panel";
import { FilePreviewPanel } from "@/components/file-preview-panel";
import { NotificationBell } from "@/components/notification-bell";
import { isPdf, warmPreviews } from "@/lib/preview-cache";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  MenuDropdownButton,
  MenuItem,
  MenuLabel,
  MenuSeparator,
} from "@/components/ui/menu";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { cn } from "cn";
import {
  ChevronRight,
  ChevronsLeft,
  Cloud,
  Download,
  FileText,
  Files,
  FilePlus2,
  Folder,
  FolderPlus,
  FolderOpen,
  Grid2x2,
  History,
  LayoutList,
  PanelRightOpen,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";

type SortKey = "name" | "size" | "modifiedTime";
type SortDir = "asc" | "desc";
type ViewMode = "list" | "grid";
type SectionKey =
  | "documents"
  | "recent"
  | "starred"
  | "shared"
  | "trash"
  | "folders"
  | "templates";

type DriveFile = {
  id: string;
  name: string;
  isFolder?: boolean;
  mimeType: string;
  size: string | number | null;
  modifiedTime: string | null;
};

const SUPABASE_BUCKET = "documents";
const TEMPLATE_PATH = "template";

// Sidebar sections. Only Documents / Templates / Folders are backed by real
// listings today; Recent/Starred/Shared/Trash reuse the bucket listing and
// are filtered client-side (recent = most recent 10 non-folder files).
type NavSection = {
  key: SectionKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  hint: string;
};

const WORKSPACE_SECTIONS: NavSection[] = [
  { key: "documents", label: "My Documents", icon: Files, hint: "All files in your workspace" },
  { key: "recent", label: "Recent Files", icon: History, hint: "The 10 most recently modified files" },
  { key: "starred", label: "Starred", icon: Star, hint: "Files and folders you starred" },
  { key: "shared", label: "Shared with Me", icon: Cloud, hint: "Files shared with your account" },
  { key: "trash", label: "Trash", icon: X, hint: "Deleted files appear here" },
];

const ORG_SECTIONS: NavSection[] = [
  { key: "folders", label: "Folders", icon: FolderOpen, hint: "Browse folders" },
  { key: "templates", label: "Templates", icon: Star, hint: "Reusable document templates" },
];

const SECTION_TITLES: Record<SectionKey, string> = {
  documents: "My Documents",
  recent: "Recent Files",
  starred: "Starred",
  shared: "Shared with Me",
  trash: "Trash",
  folders: "Folders",
  templates: "Templates",
};

const SUPABASE_TABS: SectionKey[] = ["documents", "recent", "starred", "shared", "trash", "folders"];

function formatSize(size: string | number | null) {
  if (size == null) return "—";
  const bytes = Number(size);
  if (Number.isNaN(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

function formatDate(date: string | null) {
  if (!date) return "—";
  return new Date(date).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

// Starred items persist locally so the Star action has somewhere to live
// without a backend change; clearing browser data resets it.
const STARRED_STORAGE_KEY = "ilmu-starred";

function readStarred(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STARRED_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

function fileExtension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : "";
}

function FileTypeIcon({ file }: { file: DriveFile }) {
  if (file.isFolder) {
    return <Folder className="size-4 text-[oklch(0.567_0.173_359.7)]" aria-hidden />;
  }
  if (isPdf(file)) {
    return <FileText className="size-4 text-[oklch(0.466_0.124_341.2)]" aria-hidden />;
  }
  return <FileText className="size-4 text-[oklch(0.392_0.097_305)]" aria-hidden />;
}

export function WorkspaceShell() {
  const router = useRouter();
  const { mutate: mutateGlobal } = useSWRConfig();
  const [activeSection, setActiveSection] = useState<SectionKey>("documents");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Mobile slide-out drawer mirrors the sidebar while it is open.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(true);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(38);
  const panelResizing = useRef(false);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [creating, setCreating] = useState<"file" | "folder" | null>(null);
  const [subfolder, setSubfolder] = useState<{ id: string; name: string } | null>(null);
  const [folderPath, setFolderPath] = useState<{ id: string; name: string }[]>([]);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DriveFile | null>(null);
  // New Folder dialog state.
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderBusy, setNewFolderBusy] = useState(false);
  // Upload dialog state: staged files with per-file status.
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [uploadStaging, setUploadStaging] = useState<
    { id: number; file: File; status: "staged" | "uploading" | "done" | "error"; error?: string }[]
  >([]);
  const [uploadingNow, setUploadingNow] = useState(false);
  // Drag-and-drop import dialog (Google Drive folder browser).
  const [driveDialogOpen, setDriveDialogOpen] = useState(false);
  const [driveFolders, setDriveFolders] = useState<DriveFile[] | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveSelected, setDriveSelected] = useState<DriveFile | null>(null);
  const [importing, setImporting] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  // Create-from-template dialog state.
  const [templates, setTemplates] = useState<DriveFile[] | null>(null);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<DriveFile | null>(null);
  const [templateDocName, setTemplateDocName] = useState("");
  const [creatingFromTemplate, setCreatingFromTemplate] = useState(false);
  // Drag-and-drop move: id of the folder row currently hovered as drop target.
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [previewFile, setPreviewFile] = useState<DriveFile | null>(null);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [starred, setStarred] = useState<string[]>([]);
  // AI panel resize: dragging the divider sets width from pointer position.
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  // Tracks the previous section to reset navigation when it changes.
  const [lastSection, setLastSection] = useState<SectionKey>("documents");

  // Starred ids in localStorage.
  useEffect(() => {
    setStarred(readStarred());
  }, []);

  function toggleStar(file: DriveFile) {
    setStarred((current) => {
      const next = current.includes(file.id)
        ? current.filter((id) => id !== file.id)
        : [...current, file.id];
      window.localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(next));
      toast.success(
        current.includes(file.id) ? `Removed "${file.name}" from starred` : `Starred "${file.name}"`,
      );
      return next;
    });
  }

  // Cache key for the current folder listing.
  const listKey =
    activeSection === "templates"
      ? `/api/supabase-files?folderId=${SUPABASE_BUCKET}&path=${TEMPLATE_PATH}`
      : `/api/supabase-files?folderId=${SUPABASE_BUCKET}${subfolder ? `&path=${encodeURIComponent(subfolder.id)}` : ""}`;

  const {
    data: listData,
    error: listError,
    isLoading: loading,
    mutate: mutateFiles,
  } = useSWR<{ files: DriveFile[] }>(
    SUPABASE_TABS.includes(activeSection) ? listKey : null,
    async (url: string) => {
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
      return data;
    },
  );
  const allFiles = listData?.files ?? null;
  const error = [
    listError instanceof Error ? listError.message : null,
    mutationError,
  ].find(Boolean) ?? null;

  const refreshFiles = useCallback(() => {
    void mutateFiles();
  }, [mutateFiles]);

  // Reset navigation when switching top-level sections.
  useEffect(() => {
    if (lastSection === activeSection) return;
    setLastSection(activeSection);
    setSubfolder(null);
    setFolderPath([]);
    setSelectedFileId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  // Right panel resize.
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

  // Cmd/Ctrl+K opens the search bar.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function handleCreate(type: "file" | "folder", customName?: string) {
    if (creating) return;
    const name = (customName ?? (type === "folder" ? window.prompt("Folder name") : window.prompt("Document name", "Untitled")) ?? "").trim();
    if (!name) return;
    setCreating(type);
    setMutationError(null);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          name,
          type,
          path: subfolder?.id ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Create failed: ${res.status}`);
      refreshFiles();
      if (type === "file") {
        toast.success(`Created "${name}"`);
        router.push(`/editor/x?source=supabase&path=${encodeURIComponent(data.id)}`);
      } else {
        toast.success(`Folder "${name}" created`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create";
      toast.error(msg);
      setMutationError(msg);
    } finally {
      setCreating(null);
    }
  }

  // New Folder dialog submit — real backend call with duplicate handling.
  async function handleNewFolderSubmit() {
    const name = newFolderName.trim();
    if (!name) {
      toast.error("Folder name cannot be empty");
      return;
    }
    setNewFolderBusy(true);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          name,
          type: "folder",
          path: subfolder?.id ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const duplicate = res.status === 409 || /exists/i.test(data.error ?? "");
        throw new Error(
          duplicate ? `A folder named "${name}" already exists here.` : (data.error ?? `Create failed: ${res.status}`),
        );
      }
      toast.success(`Folder "${name}" created`);
      setNewFolderOpen(false);
      setNewFolderName("");
      refreshFiles();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create folder");
    } finally {
      setNewFolderBusy(false);
    }
  }

  // Upload dialog: confirm uploads the staged list.
  async function confirmUploadStaging() {
    const staged = uploadStaging.filter((f) => f.status === "staged" || f.status === "error");
    if (!staged.length || uploadingNow) return;
    setUploadingNow(true);
    for (const item of staged) {
      setUploadStaging((list) =>
        list.map((f) => (f.id === item.id ? { ...f, status: "uploading", error: undefined } : f)),
      );
      try {
        const form = new FormData();
        form.append("file", item.file);
        form.append("folderId", SUPABASE_BUCKET);
        form.append("path", activeSection === "templates" ? TEMPLATE_PATH : (subfolder?.id ?? ""));
        const res = await fetch("/api/supabase-files", { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `Upload failed: ${res.status}`);
        setUploadStaging((list) =>
          list.map((f) => (f.id === item.id ? { ...f, status: "done" } : f)),
        );
      } catch (err) {
        setUploadStaging((list) =>
          list.map((f) =>
            f.id === item.id
              ? { ...f, status: "error", error: err instanceof Error ? err.message : "Upload failed" }
              : f,
          ),
        );
      }
    }
    setUploadingNow(false);
    refreshFiles();
    const failed = uploadStaging.filter((f) => f.status === "error").length;
    if (failed === 0) {
      toast.success(`Uploaded ${staged.length} document${staged.length === 1 ? "" : "s"}`);
      setUploadDialogOpen(false);
      setUploadStaging([]);
    }
  }

  async function openDriveDialog() {
    setDriveDialogOpen(true);
    setDriveError(null);
    setDriveLoading(true);
    setDriveFolders(null);
    setDriveSelected(null);
    try {
      const res = await fetch("/api/drive/status");
      const status = await res.json();
      if (!status.driveConnected) {
        setDriveError(status.error ?? "Google Drive is not connected.");
        setDriveFolders([]);
        return;
      }
      const listRes = await fetch("/api/drive/list?folderId=root");
      const data = await listRes.json();
      if (!listRes.ok) throw new Error(data.error ?? `Request failed: ${listRes.status}`);
      setDriveFolders((data.files ?? []).filter((file: DriveFile) => file.isFolder));
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : "Failed to load Drive folders");
      setDriveFolders([]);
    } finally {
      setDriveLoading(false);
    }
  }

  // Reconnect Google Drive via real Supabase OAuth (with Drive scopes).
  async function reconnectGoogleDrive() {
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        scopes: "openid email profile https://www.googleapis.com/auth/drive",
        queryParams: { access_type: "offline", prompt: "consent" },
      },
    });
    if (error) toast.error(error.message);
  }

  async function handleImportFromDrive() {
    if (!driveSelected || importing) return;
    setImporting(true);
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
      if (!res.ok) {
        if (res.status === 401) {
          setDriveError("Google Drive access expired. Reconnect Google Drive and try again.");
        }
        throw new Error(data.error ?? `Import failed: ${res.status}`);
      }
      setDriveDialogOpen(false);
      const parts = [`${data.synced} synced`, `${data.skipped} already present`];
      if (data.errors?.length) parts.push(`${data.errors.length} failed`);
      toast.success(`Imported "${driveSelected.name}": ${parts.join(", ")}`);
      refreshFiles();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to import from Drive");
    } finally {
      setImporting(false);
    }
  }

  async function openTemplateDialog() {
    setTemplatesLoading(true);
    setTemplates(null);
    setSelectedTemplate(null);
    setTemplateDocName("");
    try {
      const res = await fetch(`/api/supabase-files?folderId=${SUPABASE_BUCKET}&path=${TEMPLATE_PATH}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
      const list = (data.files ?? []).filter((file: DriveFile) => !file.isFolder);
      setTemplates(list);
      if (list.length > 0) {
        setSelectedTemplate(list[0]);
        setTemplateDocName(`From ${list[0].name.replace(/\.docx$/i, "")}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load templates");
      setTemplates([]);
    } finally {
      setTemplatesLoading(false);
    }
  }

  async function handleCreateFromTemplate() {
    if (!selectedTemplate || creatingFromTemplate) return;
    setCreatingFromTemplate(true);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folderId: SUPABASE_BUCKET,
          action: "createFromTemplate",
          id: selectedTemplate.id,
          name: templateDocName.trim() || "Untitled",
          path: subfolder?.id ?? "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Create failed: ${res.status}`);
      toast.success(`Created "${templateDocName.trim() || "Untitled"}" from template`);
      refreshFiles();
      router.push(`/editor/x?source=supabase&path=${encodeURIComponent(data.id)}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create from template");
    } finally {
      setCreatingFromTemplate(false);
    }
  }

  async function handleDelete(file: DriveFile) {
    if (deletingId) return;
    setDeleteTarget(null);
    setDeletingId(file.id);
    setMutationError(null);
    try {
      const res = await fetch(
        `/api/supabase-files/${encodeURIComponent(file.id)}?path=${encodeURIComponent(
          file.isFolder ? `${file.id}/.placeholder` : file.id,
        )}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Delete failed: ${res.status}`);
      toast.success(`Deleted "${file.name}"`);
      refreshFiles();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to delete document";
      toast.error(msg);
      setMutationError(msg);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleDownload(file: DriveFile) {
    try {
      const res = await fetch(`/api/supabase-files/x?path=${encodeURIComponent(file.id)}`);
      if (!res.ok) throw new Error(`Download failed: ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to download document");
    }
  }

  async function handleRename(file: DriveFile, newName?: string) {
    if (renamingId) return;
    const name = (newName ?? window.prompt("Rename to", file.name) ?? "").trim();
    if (!name || name === file.name) return;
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
          name,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Rename failed: ${res.status}`);
      toast.success(`Renamed to "${name}"`);
      refreshFiles();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to rename document";
      toast.error(msg);
      setMutationError(msg);
    } finally {
      setRenamingId(null);
    }
  }

  async function handleMove(file: DriveFile, targetFolder: DriveFile | null) {
    if (deletingId) return;
    const sourcePath = file.id;
    const targetPath = targetFolder?.id ?? "";
    const currentPrefix = subfolder?.id ? `${subfolder.id}/` : "";
    if ((targetPath ? `${targetPath}/` : currentPrefix) === sourcePath) return;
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
      toast.success(`Moved "${file.name}"`);
      refreshFiles();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to move document");
    }
  }

  async function handleExtractProfile() {
    if (extracting) return;
    const company = activeSection === "templates" ? null : (subfolder?.id ?? null);
    if (!company) {
      toast.warning("Open a company subfolder first — extraction runs on one company's files at a time.");
      return;
    }
    setExtracting(true);
    try {
      const res = await fetch("/api/company-profiles/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Extraction failed: ${res.status}`);
      void mutateGlobal(
        (key) =>
          typeof key === "string" &&
          (key.startsWith("/api/company-profiles?company=") || key.startsWith("/api/company-changes")),
        undefined,
        { revalidate: true },
      );
      toast.success(
        `Profile extraction done: ${data.processed} file(s) processed for "${company}"` +
          (typeof data.changesDetected === "number" ? `, ${data.changesDetected} change(s) detected.` : "."),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Profile extraction failed");
    } finally {
      setExtracting(false);
    }
  }

  function openFolder(file: DriveFile) {
    const next = [...folderPath, ...(subfolder ? [subfolder] : [])];
    setFolderPath(next);
    setSubfolder({ id: file.id, name: file.name });
    setSelectedFileId(null);
  }

  function openFile(file: DriveFile, inEditor = false) {
    setSelectedFileId(file.id);
    setPreviewFile(file);
    setAiPanelOpen(true);
    if (inEditor) {
      const templateSuffix = activeSection === "templates" ? "&template=1" : "";
      router.push(`/editor/x?source=supabase${templateSuffix}&path=${encodeURIComponent(file.id)}`);
    }
  }

  // Section filtering — all sections derive from the real bucket listing.
  const sectionFiles = useMemo(() => {
    const files = allFiles ?? [];
    switch (activeSection) {
      case "recent":
        return files
          .filter((f) => !f.isFolder)
          .sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""))
          .slice(0, 10);
      case "starred":
        return files.filter((f) => starred.includes(f.id));
      case "shared":
        return []; // No sharing backend yet — surfaced via the empty state.
      case "trash":
        return []; // Deletes are permanent in storage; surfaced via the empty state.
      case "folders":
        return files.filter((f) => f.isFolder);
      default:
        return files;
    }
  }, [allFiles, activeSection, starred]);

  const visible = sectionFiles
    .filter((file) => file.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      const dir = sortDir === "asc" ? 1 : -1;
      if (sortKey === "size") {
        const sa = a.size == null ? 0 : Number(a.size) || 0;
        const sb = b.size == null ? 0 : Number(b.size) || 0;
        return (sa - sb) * dir;
      }
      if (sortKey === "modifiedTime") {
        const ta = a.modifiedTime ? new Date(a.modifiedTime).getTime() : 0;
        const tb = b.modifiedTime ? new Date(b.modifiedTime).getTime() : 0;
        return (ta - tb) * dir;
      }
      return a.name.localeCompare(b.name) * dir;
    });

  // Warm preview cache for visible files.
  useEffect(() => {
    if (visible.length === 0) return;
    const handle = window.setTimeout(() => warmPreviews(visible), 400);
    return () => window.clearTimeout(handle);
  }, [listKey, query, allFiles, visible]);

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  function handleDropOnFolder(event: React.DragEvent, folder: DriveFile) {
    event.preventDefault();
    const draggedId = event.dataTransfer.getData("text/plain");
    setDropTargetId(null);
    const dragged = (allFiles ?? []).find((f) => f.id === draggedId);
    if (dragged && dragged.id !== folder.id) handleMove(dragged, folder);
  }

  const sortState: Record<SortKey, SortDir> = { name: sortDir, size: sortDir, modifiedTime: sortDir };

  return (
    <div className="flex min-h-0 flex-1">
      {/* ============ Sidebar ============ */}
      <aside
        className={cn(
          "flex min-h-0 shrink-0 flex-col gap-1 bg-sidebar p-3 text-sidebar-foreground transition-all duration-200",
          sidebarCollapsed ? "w-16" : "w-60",
          // Mobile: slide-out drawer via fixed overlay.
          !sidebarCollapsed && "max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:shadow-2xl",
          "max-md:hidden",
          mobileNavOpen && "max-md:!flex",
        )}
      >
        {!sidebarCollapsed && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="self-end text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
            onClick={() => setSidebarCollapsed(true)}
            aria-label="Collapse sidebar"
          >
            <ChevronsLeft />
          </Button>
        )}
        {sidebarCollapsed && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="mx-auto text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
            onClick={() => setSidebarCollapsed(false)}
            aria-label="Expand sidebar"
          >
            <Files />
          </Button>
        )}
        {/* Create New dropdown */}
        <MenuDropdownButton
          label={
            <>
              <Plus />
              {!sidebarCollapsed && "Create New"}
            </>
          }
          className={cn(
            "bg-gradient-to-r from-[#1D356D] to-[#52366F] text-white hover:opacity-95",
            sidebarCollapsed ? "mx-auto w-10 justify-center px-0" : "w-full justify-start",
          )}
          contentClassName="w-56"
        >
          <MenuLabel>Create</MenuLabel>
          <MenuItem
            onClick={() => {
              setNewFolderOpen(true);
              setMobileNavOpen(false);
            }}
          >
            <FolderPlus />
            New Folder
          </MenuItem>
          <MenuItem
            onClick={() => {
              setUploadDialogOpen(true);
              setMobileNavOpen(false);
            }}
          >
            <Upload />
            Upload File
          </MenuItem>
          <MenuItem
            onClick={() => {
              openDriveDialog();
              setMobileNavOpen(false);
            }}
          >
            <Cloud />
            Import from Google Drive
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            onClick={() => {
              openTemplateDialog();
              setMobileNavOpen(false);
            }}
          >
            <Star />
            New from Template
          </MenuItem>
          <MenuItem
            onClick={() => {
              handleCreate("file");
              setMobileNavOpen(false);
            }}
          >
            <FilePlus2 />
            Create Document
          </MenuItem>
        </MenuDropdownButton>
        {!sidebarCollapsed && (
          <>
            <span className="mt-3 px-2 text-[10px] font-semibold tracking-wider text-sidebar-foreground/50 uppercase">
              Workspace
            </span>
            <nav className="flex flex-col gap-0.5">
              {WORKSPACE_SECTIONS.map((section) => {
                const active = activeSection === section.key;
                return (
                  <button
                    key={section.key}
                    type="button"
                    title={section.hint}
                    onClick={() => {
                      setActiveSection(section.key);
                      setSubfolder(null);
                      setFolderPath([]);
                      setMobileNavOpen(false);
                    }}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                      active
                        ? "bg-gradient-to-r from-[#1D356D] to-[#52366F] font-medium text-white shadow"
                        : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                    )}
                  >
                    <section.icon className="size-4" />
                    {section.label}
                  </button>
                );
              })}
            </nav>
            <span className="mt-3 px-2 text-[10px] font-semibold tracking-wider text-sidebar-foreground/50 uppercase">
              Organisation
            </span>
            <nav className="flex flex-col gap-0.5">
              {ORG_SECTIONS.map((section) => {
                const active = activeSection === section.key;
                return (
                  <button
                    key={section.key}
                    type="button"
                    title={section.hint}
                    onClick={() => {
                      setActiveSection(section.key);
                      setSubfolder(null);
                      setFolderPath([]);
                      setMobileNavOpen(false);
                    }}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                      active
                        ? "bg-gradient-to-r from-[#1D356D] to-[#52366F] font-medium text-white shadow"
                        : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                    )}
                  >
                    <section.icon className="size-4" />
                    {section.label}
                  </button>
                );
              })}
            </nav>
          </>
        )}
        {sidebarCollapsed && (
          <nav className="mt-2 flex flex-col items-center gap-1">
            {[...WORKSPACE_SECTIONS, ...ORG_SECTIONS].map((section) => {
              const active = activeSection === section.key;
              const Icon = section.icon;
              return (
                <Tooltip key={section.key}>
                  <TooltipTrigger>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSection(section.key);
                        setSubfolder(null);
                        setFolderPath([]);
                      }}
                      className={cn(
                        "flex size-9 items-center justify-center rounded-md transition-colors",
                        active
                          ? "bg-gradient-to-br from-[#1D356D] to-[#52366F] text-white shadow"
                          : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                      )}
                    >
                      <Icon className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right">{section.label}</TooltipContent>
                </Tooltip>
              );
            })}
          </nav>
        )}
      </aside>
      {/* Mobile drawer backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* ============ Delete confirm dialog ============ */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              Delete {deleteTarget?.isFolder ? "folder" : "file"}
            </DialogTitle>
            <DialogDescription>
              Delete <span className="font-medium">{deleteTarget?.name}</span>
              {deleteTarget?.isFolder
                ? " and everything inside it? This cannot be undone."
                : "? This cannot be undone."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => deleteTarget && handleDelete(deleteTarget)}
              disabled={deletingId !== null}
            >
              {deletingId === deleteTarget?.id ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ New Folder dialog ============ */}
      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              {subfolder ? `Create a folder inside "${subfolder.name}".` : "Create a folder in My Documents."}
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={newFolderName}
            placeholder="Folder name"
            onChange={(event) => setNewFolderName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") handleNewFolderSubmit();
            }}
          />
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setNewFolderOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleNewFolderSubmit} disabled={newFolderBusy || !newFolderName.trim()}>
              {newFolderBusy ? "Creating…" : "Create Folder"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ Upload dialog ============ */}
      <Dialog open={uploadDialogOpen} onOpenChange={setUploadDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Upload documents</DialogTitle>
            <DialogDescription>
              Drag-and-drop or browse. Only .docx and .pdf files are accepted.
            </DialogDescription>
          </DialogHeader>
          <div
            className={cn(
              "flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-6 text-center transition-colors",
              "hover:border-[oklch(0.567_0.173_359.7)]/60 hover:bg-muted/40",
            )}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const dropped = Array.from(event.dataTransfer.files);
              if (dropped.length) {
                setUploadStaging((list) => [
                  ...list,
                  ...dropped.map((file, i) => ({
                    id: Date.now() + i,
                    file,
                    status: "staged" as const,
                  })),
                ]);
              }
            }}
          >
            <Upload className="size-6 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              Drop files here, or
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              Browse files
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            multiple
            className="hidden"
            onChange={(event) => {
              const picked = Array.from(event.target.files ?? []);
              if (picked.length) {
                setUploadStaging((list) => [
                  ...list,
                  ...picked.map((file, i) => ({
                    id: Date.now() + i,
                    file,
                    status: "staged" as const,
                  })),
                ]);
              }
              event.target.value = "";
            }}
          />
          {uploadStaging.length > 0 && (
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {uploadStaging.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs"
                >
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{item.file.name}</span>
                  <span className="shrink-0 text-muted-foreground">{formatSize(item.file.size)}</span>
                  <Badge
                    variant={
                      item.status === "done"
                        ? "default"
                        : item.status === "error"
                          ? "destructive"
                          : "secondary"
                    }
                  >
                    {item.status}
                  </Badge>
                  {item.status === "staged" && (
                    <button
                      type="button"
                      className="shrink-0 text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        setUploadStaging((list) => list.filter((f) => f.id !== item.id))
                      }
                      aria-label={`Remove ${item.file.name}`}
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setUploadDialogOpen(false);
                setUploadStaging([]);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={confirmUploadStaging}
              disabled={uploadingNow || uploadStaging.every((f) => f.status === "done")}
            >
              {uploadingNow ? "Uploading…" : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ Google Drive import dialog ============ */}
      <Dialog open={driveDialogOpen} onOpenChange={setDriveDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Import from Google Drive</DialogTitle>
            <DialogDescription>
              Pick a Drive folder — it and its documents (DOCX, PDF, Google Docs) will be copied into
              {subfolder ? ` "${subfolder.name}"` : " My Documents"}, subfolders included.
            </DialogDescription>
          </DialogHeader>
          {driveError ? (
            <div className="flex flex-col items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
              <p className="text-sm text-destructive">{driveError}</p>
              <Button size="sm" variant="outline" onClick={reconnectGoogleDrive}>
                <Cloud />
                Reconnect Google Drive
              </Button>
              <p className="text-xs text-muted-foreground">
                You&apos;ll be asked to sign in with Google and grant Drive access. After reconnecting, retry the import.
              </p>
            </div>
          ) : (
            <div className="max-h-60 space-y-1 overflow-y-auto">
              {driveLoading && <Skeleton className="h-16 w-full" />}
              {!driveLoading && (driveFolders ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">No folders found in your Google Drive root.</p>
              )}
              {!driveLoading &&
                (driveFolders ?? []).map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm",
                      driveSelected?.id === folder.id
                        ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                        : "hover:bg-muted",
                    )}
                    onClick={() => setDriveSelected(folder)}
                  >
                    <Folder className="size-4 shrink-0 text-[oklch(0.567_0.173_359.7)]" />
                    <span className="truncate">{folder.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {formatDate(folder.modifiedTime)}
                    </span>
                  </button>
                ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setDriveDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleImportFromDrive}
              disabled={!driveSelected || importing}
            >
              {importing ? "Importing…" : "Import"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ New from template dialog ============ */}
      <Dialog open={!!templates} onOpenChange={(open) => !open && setTemplates(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New document from template</DialogTitle>
            <DialogDescription>Pick a template and name the new document.</DialogDescription>
          </DialogHeader>
          <div className="max-h-52 space-y-1 overflow-y-auto">
            {templatesLoading && <Skeleton className="h-12 w-full" />}
            {!templatesLoading && (templates ?? []).length === 0 && (
              <p className="text-sm text-muted-foreground">
                No templates yet. Upload documents while the Templates tab is open to add one.
              </p>
            )}
            {!templatesLoading &&
              (templates ?? []).map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm",
                    selectedTemplate?.id === template.id
                      ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                      : "hover:bg-muted",
                  )}
                  onClick={() => setSelectedTemplate(template)}
                >
                  <Star className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{template.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {formatDate(template.modifiedTime)}
                  </span>
                </button>
              ))}
          </div>
          <Input
            value={templateDocName}
            onChange={(event) => setTemplateDocName(event.target.value)}
            placeholder="Document name"
            disabled={creatingFromTemplate}
            onKeyDown={(event) => {
              if (event.key === "Enter") handleCreateFromTemplate();
            }}
          />
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setTemplates(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleCreateFromTemplate}
              disabled={!selectedTemplate || creatingFromTemplate}
            >
              {creatingFromTemplate ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ Main workspace ============ */}
      <main className="flex min-w-0 flex-1 flex-col gap-3 p-3">
        <div className="flex min-h-0 flex-1 flex-col rounded-xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
            {/* Mobile menu toggle */}
            <Button
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open menu"
            >
              <Files />
            </Button>
            <div className="flex min-w-0 items-center gap-1">
              <h1 className="truncate text-sm font-semibold">
                {SECTION_TITLES[activeSection]}
              </h1>
            </div>
            {/* Breadcrumb */}
            {subfolder && (
              <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1 sm:flex">
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <button
                  type="button"
                  className="truncate rounded px-1 text-sm font-medium text-foreground"
                >
                  {subfolder.name}
                </button>
              </nav>
            )}
            {/* Search */}
            {searchOpen ? (
              <div className="relative w-full max-w-xs min-w-40 sm:w-64">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  autoFocus
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search files, folders…"
                  className="h-8 pr-8 pl-8"
                />
                <button
                  type="button"
                  aria-label="Close search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setQuery("");
                    setSearchOpen(false);
                  }}
                >
                  <X className="size-4" />
                </button>
              </div>
            ) : (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setSearchOpen(true)}
                aria-label="Search"
                title="Search (Ctrl+K for command palette)"
              >
                <Search />
              </Button>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              {/* View toggle */}
              <div className="flex overflow-hidden rounded-md border">
                <button
                  type="button"
                  aria-label="List view"
                  title="List view"
                  onClick={() => setViewMode("list")}
                  className={cn(
                    "flex size-8 items-center justify-center transition-colors",
                    viewMode === "list"
                      ? "bg-gradient-to-br from-[#1D356D] to-[#52366F] text-white"
                      : "text-muted-foreground hover:bg-muted",
                  )}
                >
                  <LayoutList className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label="Grid view"
                  title="Grid view"
                  onClick={() => setViewMode("grid")}
                  className={cn(
                    "flex size-8 items-center justify-center transition-colors",
                    viewMode === "grid"
                      ? "bg-gradient-to-br from-[#1D356D] to-[#52366F] text-white"
                      : "text-muted-foreground hover:bg-muted",
                  )}
                >
                  <Grid2x2 className="size-4" />
                </button>
              </div>
              <NotificationBell />
              {activeSection !== "templates" && subfolder && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleExtractProfile}
                  disabled={extracting}
                  title="Extract company profile facts from this folder's files"
                >
                  <Sparkles className="text-[oklch(0.567_0.173_359.7)]" />
                  {extracting ? "Extracting…" : "Extract"}
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={refreshFiles} disabled={loading}>
                Refresh
              </Button>
              {subfolder && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const next = folderPath.slice(0, -1);
                    setFolderPath(next);
                    setSubfolder(next[next.length - 1] ?? null);
                    refreshFiles();
                  }}
                  disabled={loading}
                >
                  ← Back
                </Button>
              )}
            </div>
          </div>
          {/* Table header (list view) */}
          {viewMode === "list" && (
            <div className="grid grid-cols-[1fr_110px_130px_90px_50px] border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
              {(
                [
                  ["name", "Name"],
                  ["size", "Size"],
                  ["modifiedTime", "Modified"],
                ] as [SortKey, string][]
              ).map(([key, label], index) => (
                <button
                  key={key}
                  type="button"
                  className={cn(
                    "flex items-center gap-1 text-left font-medium hover:text-foreground",
                    sortState[key] && sortKey === key && "text-foreground",
                    index === 0 && "col-span-1",
                  )}
                  onClick={() => toggleSort(key)}
                >
                  {label}
                  {sortKey === key && <span aria-hidden>{sortDir === "asc" ? "↑" : "↓"}</span>}
                </button>
              ))}
              <span>Type</span>
              <span />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading && (
              <div className="px-4 py-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="grid grid-cols-[1fr_110px_130px_90px_50px] items-center border-b py-2.5">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-12" />
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-4 w-10" />
                    <span />
                  </div>
                ))}
              </div>
            )}
            {error && !loading && (
              <div className="px-4 py-3">
                <p className="text-sm text-destructive">{error}</p>
                <Button variant="outline" size="sm" className="mt-2" onClick={refreshFiles}>
                  Retry
                </Button>
              </div>
            )}
            {!loading && !error && visible.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                <Upload className="size-8 text-muted-foreground" aria-hidden />
                <p className="text-sm font-medium">
                  {query
                    ? "No files match your search"
                    : activeSection === "shared"
                      ? "Nothing shared with you yet"
                      : activeSection === "trash"
                        ? "Trash is empty"
                        : activeSection === "starred"
                          ? "No starred files yet — use the ⋯ menu on any file to star it"
                          : "No files here yet"}
                </p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  {query
                    ? "Try a different search term."
                    : "Use Create New to add documents, folders, or import from Google Drive."}
                </p>
              </div>
            )}
            {/* List view */}
            {viewMode === "list" && !loading && visible.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                selected={selectedFileId === file.id}
                starred={starred.includes(file.id)}
                dropTarget={dropTargetId === file.id}
                editable={activeSection !== "templates"}
                renaming={renamingId === file.id}
                deleting={deletingId === file.id}
                onOpen={() => (file.isFolder ? openFolder(file) : openFile(file))}
                onOpenEditor={() => openFile(file, true)}
                onToggleStar={() => toggleStar(file)}
                onDelete={() => setDeleteTarget(file)}
                onRename={() => handleRename(file)}
                onDownload={() => handleDownload(file)}
                onPreview={() => openFile(file)}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", file.id);
                }}
                onDragOverFolder={(event) => {
                  if (!file.isFolder) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setDropTargetId(file.id);
                }}
                onDragLeaveFolder={(event) => {
                  if (!file.isFolder) return;
                  if (event.currentTarget.contains(event.relatedTarget as Node)) return;
                  setDropTargetId((current) => (current === file.id ? null : current));
                }}
                onDropFolder={(event) => {
                  if (!file.isFolder) return;
                  handleDropOnFolder(event, file);
                }}
                onNewFromTemplate={openTemplateDialog}
              />
            ))}
            {/* Grid view */}
            {viewMode === "grid" && !loading && (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-4">
                {visible.map((file) => (
                  <FileCard
                    key={file.id}
                    file={file}
                    selected={selectedFileId === file.id}
                    starred={starred.includes(file.id)}
                    editable={activeSection !== "templates"}
                    onOpen={() => (file.isFolder ? openFolder(file) : openFile(file))}
                    onOpenEditor={() => openFile(file, true)}
                    onToggleStar={() => toggleStar(file)}
                    onDelete={() => setDeleteTarget(file)}
                    onRename={() => handleRename(file)}
                    onDownload={() => handleDownload(file)}
                    onPreview={() => openFile(file)}
                    onNewFromTemplate={openTemplateDialog}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </main>

      {/* ============ Right AI panel ============ */}
      <div
        className={cn(
          "hidden w-1 shrink-0 cursor-col-resize bg-border hover:bg-[oklch(0.567_0.173_359.7)]/40 xl:block",
          !aiPanelOpen && "hidden",
        )}
        title="Drag to resize"
        onMouseDown={() => {
          panelResizing.current = true;
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
        }}
      />
      {aiPanelOpen && (
        <aside
          className="relative hidden shrink-0 flex-col border-l bg-muted/30 p-3 xl:flex"
          style={{ width: `${panelWidth}%` }}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            className="absolute top-2 right-2 z-10 text-muted-foreground hover:bg-muted"
            onClick={() => setAiPanelOpen(false)}
            aria-label="Close AI panel"
          >
            <X />
          </Button>
          <AiPanelTabs
            company={activeSection === "templates" ? null : (subfolder?.id ?? null)}
            tabState={(tab) => {
              // Clicking Preview/Info needs the panel open with content.
              if (tab === "preview" && !previewFile) {
                toast.info("Click a file row first to preview it here.");
              }
            }}
            previewFile={previewFile}
          />
        </aside>
      )}
      {!aiPanelOpen && (
        <Button
          variant="outline"
          size="icon"
          className="mr-3 mt-3 self-start"
          onClick={() => setAiPanelOpen(true)}
          aria-label="Open AI assistant panel"
          title="Open AI assistant panel"
        >
          <PanelRightOpen />
        </Button>
      )}
    </div>
  );
}
// ============ File row (list view) ============

type FileActions = {
  onOpen: () => void;
  onOpenEditor: () => void;
  onToggleStar: () => void;
  onDelete: () => void;
  onRename: () => void;
  onDownload: () => void;
  onPreview: () => void;
  onNewFromTemplate: () => void;
};

function FileRow({
  file,
  selected,
  starred,
  dropTarget,
  editable,
  onOpen,
  onOpenEditor,
  onToggleStar,
  onDelete,
  onRename,
  onDownload,
  onPreview,
  onDragStart,
  onDragOverFolder,
  onDragLeaveFolder,
  onDropFolder,
}: FileActions & {
  file: DriveFile;
  selected: boolean;
  starred: boolean;
  dropTarget: boolean;
  editable: boolean;
  renaming?: boolean;
  deleting?: boolean;
  onDragStart?: (event: React.DragEvent) => void;
  onDragOverFolder?: (event: React.DragEvent) => void;
  onDragLeaveFolder?: (event: React.DragEvent) => void;
  onDropFolder?: (event: React.DragEvent) => void;
}) {
  return (
    <div
      className={cn(
        "group grid grid-cols-[1fr_110px_130px_90px_50px] items-center border-b px-4 py-2 text-sm transition-colors",
        dropTarget
          ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
          : selected
            ? "bg-primary/10 hover:bg-primary/15"
            : "hover:bg-muted/60",
      )}
      onClick={onOpen}
      draggable={!file.isFolder}
      onDragStart={onDragStart}
      onDragOver={onDragOverFolder}
      onDragLeave={onDragLeaveFolder}
      onDrop={onDropFolder}
    >
      <button
        type="button"
        className="flex min-w-0 items-center gap-2 text-left"
        onClick={(event) => {
          event.stopPropagation();
          onOpen();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          onOpenEditor();
        }}
        title={file.isFolder ? `Open folder ${file.name}` : file.name}
      >
        <FileTypeIcon file={file} />
        <span className="truncate font-medium">{file.name}</span>
        {!file.isFolder && fileExtension(file.name) && (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
            {fileExtension(file.name)}
          </span>
        )}
        {starred && <Star className="size-3.5 shrink-0 fill-[oklch(0.567_0.173_359.7)] text-[oklch(0.567_0.173_359.7)]" />}
      </button>
      <span className="truncate text-muted-foreground">{file.isFolder ? "—" : formatSize(file.size)}</span>
      <span className="truncate text-muted-foreground">{formatDate(file.modifiedTime)}</span>
      <span className="truncate text-muted-foreground">
        {file.isFolder ? "Folder" : fileExtension(file.name) || "File"}
      </span>
      <div onClick={(event) => event.stopPropagation()}>
        <MenuDropdownButton
          label={<span className="px-0.5 text-lg leading-none">⋯</span>}
          className="h-7 w-7 justify-center rounded-md bg-transparent px-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          contentClassName="w-48"
          contentAlign="end"
        >
          {!file.isFolder && (
            <MenuItem onClick={onPreview}>
              <Search />
              Preview
            </MenuItem>
          )}
          <MenuItem onClick={onOpenEditor}>
            <FileText />
            {file.isFolder ? "Open" : "Open in Editor"}
          </MenuItem>
          {!file.isFolder && editable && (
            <MenuItem onClick={onDownload}>
              <Download />
              Download
            </MenuItem>
          )}
          {editable && (
            <MenuItem onClick={onRename}>
              <Pencil />
              Rename
            </MenuItem>
          )}
          <MenuItem onClick={onToggleStar}>
            <Star className={cn(starred && "fill-current")} />
            {starred ? "Unstar" : "Star"}
          </MenuItem>
          {editable && (
            <>
              <MenuSeparator />
              <MenuItem onClick={onDelete} className="text-destructive data-disabled:text-destructive/50">
                <Trash2 />
                Delete
              </MenuItem>
            </>
          )}
        </MenuDropdownButton>
      </div>
    </div>
  );
}

// ============ File card (grid view) ============

function FileCard({
  file,
  selected,
  starred,
  editable,
  onOpen,
  onOpenEditor,
  onToggleStar,
  onDelete,
  onRename,
  onDownload,
  onPreview,
}: FileActions & {
  file: DriveFile;
  selected: boolean;
  starred: boolean;
  editable: boolean;
}) {
  return (
    <div
      className={cn(
        "group relative flex flex-col items-center gap-2 rounded-xl border bg-card p-4 text-center transition-all hover:shadow-md",
        selected && "ring-2 ring-[oklch(0.567_0.173_359.7)]",
      )}
      onClick={onOpen}
      onDoubleClick={onOpenEditor}
    >
      <div className="absolute top-2 right-2" onClick={(event) => event.stopPropagation()}>
        <MenuDropdownButton
          label={<span className="px-0.5 text-lg leading-none">⋯</span>}
          className="h-6 w-6 justify-center rounded-md bg-transparent px-0 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 data-[open]:opacity-100"
          contentClassName="w-48"
          contentAlign="end"
        >
          {!file.isFolder && (
            <MenuItem onClick={onPreview}>
              <Search />
              Preview
            </MenuItem>
          )}
          <MenuItem onClick={onOpenEditor}>
            <FileText />
            {file.isFolder ? "Open" : "Open in Editor"}
          </MenuItem>
          {!file.isFolder && editable && (
            <MenuItem onClick={onDownload}>
              <Download />
              Download
            </MenuItem>
          )}
          {editable && (
            <MenuItem onClick={onRename}>
              <Pencil />
              Rename
            </MenuItem>
          )}
          <MenuItem onClick={onToggleStar}>
            <Star className={cn(starred && "fill-current")} />
            {starred ? "Unstar" : "Star"}
          </MenuItem>
          {editable && (
            <>
              <MenuSeparator />
              <MenuItem onClick={onDelete} className="text-destructive">
                <Trash2 />
                Delete
              </MenuItem>
            </>
          )}
        </MenuDropdownButton>
      </div>
      <div
        className={cn(
          "flex size-12 items-center justify-center rounded-lg",
          file.isFolder ? "bg-[oklch(0.567_0.173_359.7)]/10" : "bg-muted",
        )}
      >
        <FileTypeIcon file={file} />
      </div>
      <p className="line-clamp-2 w-full text-xs font-medium" title={file.name}>
        {file.name}
      </p>
      <p className="text-[10px] text-muted-foreground">
        {file.isFolder ? "Folder" : formatSize(file.size)} · {formatDate(file.modifiedTime)}
      </p>
      {starred && (
        <Star className="absolute top-2 left-2 size-3.5 fill-[oklch(0.567_0.173_359.7)] text-[oklch(0.567_0.173_359.7)]" />
      )}
    </div>
  );
}

// ============ AI panel (tabs) ============

function AiPanelTabs({
  company,
  previewFile,
}: {
  company: string | null;
  previewFile: DriveFile | null;
  tabState?: (tab: string) => void;
}) {
  const [tab, setTab] = useState("info");
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value as string)}
      className="flex min-h-0 flex-1 flex-col gap-3 pt-1"
    >
      <TabsList className="w-full">
        <TabsTrigger value="info">Company Info</TabsTrigger>
        <TabsTrigger value="changes">Changes</TabsTrigger>
        <TabsTrigger value="chat">Chat</TabsTrigger>
        <TabsTrigger value="preview">Preview</TabsTrigger>
      </TabsList>
      {tab === "info" && <CompanyInfoPanel company={company} />}
      {tab === "changes" && <CompanyChangesPanel company={company} />}
      {tab === "chat" && <ChatDemo />}
      {tab === "preview" && <FilePreviewPanel file={previewFile} />}
    </Tabs>
  );
}
