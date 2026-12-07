"use client";


import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { createClient } from "@/lib/supabase/browser";
import { CompanyInfoPanel } from "@/components/company-info-panel";
import { OnboardingTour, startWorkspaceTour, TourActionsContext } from "@/components/onboarding-tour";
import { FilePreviewPanel } from "@/components/file-preview-panel";
import { isPdf, warmPreviews } from "@/lib/preview-cache";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  Menu as MenuIcon,
  RefreshCw,
  SlidersHorizontal,
  MoreHorizontal,
  FolderInput,
  Cloud,
  Download,
  FileText,
  Files,
  FilePlus2,
  Folder,
  FolderPlus,
  FolderOpen,
  Grid2x2,
  HardDrive,
  History,
  LayoutList,
  Monitor,
  Pencil,
  PanelRight,
  Plus,
  Search,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";

type SortKey = "name" | "size" | "modifiedTime" | "type";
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
  origin?: "upload" | "generated";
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
  { key: "folders", label: "My Documents", icon: FolderOpen, hint: "Browse folders" },
  { key: "templates", label: "Templates", icon: Star, hint: "Reusable document templates" },
];

const SECTION_TITLES: Record<SectionKey, string> = {
  documents: "My Documents",
  recent: "Recent Files",
  starred: "Starred",
  shared: "Shared with Me",
  trash: "Trash",
  folders: "My Documents",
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
const STARRED_STORAGE_KEY = "docex-starred";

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
  const [activeSection, setActiveSection] = useState<SectionKey>("folders");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Mobile slide-out drawer mirrors the sidebar while it is open.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(32);
  const [assistantTab, setAssistantTab] = useState("info");
  const [fileFilter, setFileFilter] = useState("all");
  const [storageOpen, setStorageOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [documentOpen, setDocumentOpen] = useState(false);
  const [documentName, setDocumentName] = useState("");
  const [renameTarget, setRenameTarget] = useState<DriveFile | null>(null);
  const [renameName, setRenameName] = useState("");
  const [moveTarget, setMoveTarget] = useState<DriveFile | null>(null);
  const [moveFolders, setMoveFolders] = useState<DriveFile[]>([]);
  const [movePath, setMovePath] = useState<DriveFile[]>([]);
  const [moveLoading, setMoveLoading] = useState(false);
  const [moveBusy, setMoveBusy] = useState(false);
  const [uploadFolderMode, setUploadFolderMode] = useState(false);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const stagingCounter = useRef(0);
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
  const [driveSelected, setDriveSelected] = useState<DriveFile[]>([]);
  const [drivePath, setDrivePath] = useState<DriveFile[]>([]);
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
    setAiPanelOpen(window.matchMedia("(min-width: 1280px)").matches);
    try { setSidebarCollapsed(localStorage.getItem("docex-sidebar-collapsed") === "true"); setViewMode(localStorage.getItem("docex-view-mode") === "grid" ? "grid" : "list"); } catch { /* Storage may be disabled. */ }
  }, []);

  function changeSidebar(collapsed: boolean) {
    setSidebarCollapsed(collapsed);
    try { localStorage.setItem("docex-sidebar-collapsed", String(collapsed)); } catch { /* Optional preference. */ }
  }
  function changeView(mode: ViewMode) {
    setViewMode(mode);
    try { localStorage.setItem("docex-view-mode", mode); } catch { /* Optional preference. */ }
  }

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
      ? `/api/supabase-files?folderId=${SUPABASE_BUCKET}&path=${encodeURIComponent(subfolder?.id ?? TEMPLATE_PATH)}`
      : `/api/supabase-files?folderId=${SUPABASE_BUCKET}${subfolder ? `&path=${encodeURIComponent(subfolder.id)}` : ""}`;

  const {
    data: listData,
    error: listError,
    isLoading: loading,
    mutate: mutateFiles,
  } = useSWR<{ files: DriveFile[] }>(
    (SUPABASE_TABS.includes(activeSection) || activeSection === "templates") ? listKey : null,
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
    setMutationError(null);
    void mutateFiles();
  }, [mutateFiles]);

  // Reset navigation when switching top-level sections.
  useEffect(() => {
    if (lastSection === activeSection) return;
    setLastSection(activeSection);
    setSubfolder(null);
    setFolderPath([]);
    setSelectedFileId(null);
    setPreviewFile(null);
    setQuery("");
    setFileFilter("all");
    setMutationError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  // Right panel resize.
  useEffect(() => {
    function handleMove(event: MouseEvent) {
      if (!panelResizing.current) return;
      setPanelWidth(
        Math.min(Math.max(((window.innerWidth - event.clientX) / window.innerWidth) * 100, 25), 45),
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
    if (/[\/\\]/.test(name) || name === "." || name === "..") { toast.error("Invalid document name"); return; }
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
          path: subfolder?.id ?? (activeSection === "templates" ? TEMPLATE_PATH : ""),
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
    if (newFolderBusy) return;
    const name = newFolderName.trim();
    if (!name) {
      toast.error("Folder name cannot be empty");
      return;
    }
    if (/[\/\\]/.test(name) || name === "." || name === ".." || name === ".placeholder" || (name === "template" && !subfolder)) {
      toast.error("Choose a valid folder name.");
      return;
    }
    if ((allFiles ?? []).some((file) => file.name.toLowerCase() === name.toLowerCase())) {
      toast.error("An item with that name already exists here.");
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
          path: subfolder?.id ?? (activeSection === "templates" ? TEMPLATE_PATH : ""),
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

  function stageFiles(files: File[]) {
    if (uploadingNow) return;
    const accepted = files.filter((file) => /\.(docx|pdf)$/i.test(file.name));
    if (accepted.length !== files.length) toast.error("Only PDF and DOCX documents are supported.");
    const items = accepted.map((file) => ({ id: ++stagingCounter.current, file, status: "staged" as const }));
    setUploadStaging((list) => [...list, ...items]);
  }

  function showUpload(folder = false) {
    setUploadFolderMode(folder);
    setUploadStaging([]);
    setUploadDialogOpen(true);
    setMobileNavOpen(false);
  }

  // Upload dialog: confirm uploads the staged list.
  async function confirmUploadStaging() {
    const staged = uploadStaging.filter((f) => f.status === "staged" || f.status === "error");
    if (!staged.length || uploadingNow) return;
    setUploadingNow(true);
    let failed = 0;
    for (const item of staged) {
      setUploadStaging((list) =>
        list.map((f) => (f.id === item.id ? { ...f, status: "uploading", error: undefined } : f)),
      );
      try {
        const form = new FormData();
        form.append("file", item.file);
        form.append("folderId", SUPABASE_BUCKET);
        const destination = subfolder?.id ?? (activeSection === "templates" ? TEMPLATE_PATH : "");
        const relativeFolder = item.file.webkitRelativePath.split("/").slice(0, -1).join("/");
        form.append("path", [destination, relativeFolder].filter(Boolean).join("/"));
        const res = await fetch("/api/supabase-files", { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `Upload failed: ${res.status}`);
        setUploadStaging((list) =>
          list.map((f) => (f.id === item.id ? { ...f, status: "done" } : f)),
        );
      } catch (err) {
        failed++;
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
    if (failed) toast.error(`${failed} upload${failed === 1 ? "" : "s"} failed. Retry the failed files.`);
    if (failed === 0) {
      toast.success(`Uploaded ${staged.length} document${staged.length === 1 ? "" : "s"}`);
      setUploadDialogOpen(false);
      setUploadStaging([]);
    }
  }

  async function loadDriveFolder(path: DriveFile[]) {
    setDriveLoading(true);
    setDriveError(null);
    setDriveSelected([]);
    try {
      const id = path[path.length - 1]?.id ?? "root";
      const res = await fetch(`/api/drive/list?folderId=${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
      setDriveFolders(data.files ?? []);
      setDrivePath(path);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : "Failed to load Google Drive");
      setDriveFolders([]);
    } finally {
      setDriveLoading(false);
    }
  }

  async function openDriveDialog() {
    setDriveDialogOpen(true);
    setDriveError(null);
    setDriveLoading(true);
    setDriveFolders(null);
    setDrivePath([]);
    setDriveSelected([]);
    try {
      const res = await fetch("/api/drive/status", { cache: "no-store" });
      const status = await res.json();
      if (!res.ok || !status.driveConnected) throw new Error(status.error ?? "Google Drive is not connected.");
      await loadDriveFolder([]);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : "Failed to connect to Google Drive");
      setDriveLoading(false);
    }
  }

  // Use the existing OAuth provider. Never put provider tokens in client storage.
  async function reconnectGoogleDrive() {
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent("/?import=drive")}`,
        scopes: "openid email profile https://www.googleapis.com/auth/drive",
        queryParams: { access_type: "offline", prompt: "consent" },
      },
    });
    if (error) toast.error(error.message);
  }

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("import") !== "drive") return;
    url.searchParams.delete("import");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    void openDriveDialog();
    // OAuth return is consumed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleImportFromDrive() {
    if (!driveSelected.length || importing) return;
    setImporting(true);
    let synced = 0;
    let skipped = 0;
    let failures = 0;
    const remaining: DriveFile[] = [];
    try {
      for (const item of driveSelected) {
        try {
          const res = await fetch("/api/drive/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(item.isFolder ? { folderId: item.id, name: item.name } : { docId: item.id }),
              path: subfolder?.id ?? (activeSection === "templates" ? TEMPLATE_PATH : ""),
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? `Import failed: ${res.status}`);
          synced += Number(data.synced ?? 0);
          skipped += Number(data.skipped ?? 0);
          if (data.errors?.length) {
            failures += data.errors.length;
            remaining.push(item);
          }
        } catch (err) {
          failures++;
          remaining.push(item);
          toast.error(`${item.name}: ${err instanceof Error ? err.message : "Import failed"}`);
        }
      }
      setDriveSelected(remaining);
      refreshFiles();
      if (failures) toast.error(`${synced} imported, ${skipped} skipped, ${failures} failed.`);
      else {
        toast.success(`${synced} imported, ${skipped} already present.`);
        setDriveDialogOpen(false);
      }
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
      const list = (data.files ?? []).filter((file: DriveFile) => !file.isFolder && file.name.toLowerCase().endsWith(".docx"));
      setTemplates(list);
      if (list.length > 0) {
        setSelectedTemplate(list[0]);
        // Default name: "<company folder> - <template name>" when inside a
        // company subfolder, otherwise the bare template name.
        const templateName = list[0].name.replace(/\.docx$/i, "");
        setTemplateDocName(subfolder ? `${subfolder.name} - ${templateName}` : templateName);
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
        `/api/supabase-files/x?path=${encodeURIComponent(file.id)}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Delete failed: ${res.status}`);
      if (previewFile?.id === file.id || previewFile?.id.startsWith(`${file.id}/`)) setPreviewFile(null);
      setSelectedFileId(null);
      setStarred(current => { const next = current.filter(id => id !== file.id && !id.startsWith(`${file.id}/`)); try { localStorage.setItem(STARRED_STORAGE_KEY,JSON.stringify(next)); } catch { /* Optional preference. */ } return next; });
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
    if (/[\/\\]/.test(name) || name === "." || name === "..") { toast.error("Invalid name"); return; }
    if ((allFiles ?? []).some(item => item.id !== file.id && item.name.toLowerCase() === name.toLowerCase())) { toast.error("An item with that name already exists here."); return; }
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
      setRenameTarget(null);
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
    if (deletingId || moveBusy) return;
    const sourcePath = file.id;
    const targetPath = targetFolder?.id ?? "";
    if (sourcePath.slice(0, sourcePath.lastIndexOf("/")) === targetPath || (!targetPath && sourcePath.split("/").length === 2)) { toast.info("Already in this folder."); return; }
    setDropTargetId(null);
    setMoveBusy(true);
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
      setMoveTarget(null);
      refreshFiles();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to move document");
    } finally {
      setMoveBusy(false);
    }
  }

  async function loadMoveFolders(path: DriveFile[], source: DriveFile) {
    setMoveLoading(true);
    setMoveFolders([]);
    setMovePath(path);
    try {
      const id = path[path.length - 1]?.id ?? "";
      const res = await fetch(`/api/supabase-files?folderId=${SUPABASE_BUCKET}&path=${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unable to load folders");
      setMoveFolders((data.files ?? []).filter((file: DriveFile) => file.isFolder && file.id !== source.id && !file.id.startsWith(`${source.id}/`)));
    } catch (err) { toast.error(err instanceof Error ? err.message : "Unable to load folders"); }
    finally { setMoveLoading(false); }
  }
  function showMove(file: DriveFile) {
    setMoveTarget(file);
    void loadMoveFolders([], file);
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
          (key.startsWith("/api/company-profiles?company=")),
        undefined,
        { revalidate: true },
      );
      toast.success(
        `Profile extraction done: ${data.processed} file(s) processed for "${company}".`);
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
    setPreviewFile(null);
    setQuery("");
    setFileFilter("all");
  }

  function openFile(file: DriveFile, inEditor = false) {
    setSelectedFileId(file.id);
    setPreviewFile(file);
    setAssistantTab("preview");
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
        return subfolder ? files : files.filter((f) => f.isFolder);
      default:
        return files;
    }
  }, [allFiles, activeSection, starred, subfolder]);

  const visible = sectionFiles
    .filter((file) => `${file.name} ${file.mimeType} ${file.isFolder ? "folder" : fileExtension(file.name)} ${formatDate(file.modifiedTime)}`.toLowerCase().includes(query.trim().toLowerCase()))
    .filter((file) => fileFilter === "all" || (fileFilter === "folder" ? file.isFolder : !file.isFolder && fileExtension(file.name).toLowerCase() === fileFilter))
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
      if (sortKey === "type") {
        const label = (f: typeof a) =>
          f.isFolder ? "folder" : f.origin === "generated" ? "generated" : "document";
        return label(a).localeCompare(label(b)) * dir;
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

  const sortState: Record<SortKey, SortDir> = { name: sortDir, size: sortDir, modifiedTime: sortDir, type: sortDir };

  return (
    <div className="docex-workspace flex min-h-0 flex-1 overflow-hidden">
      {/* Tour actions: assigned each render so the auto-start effect (and the
          Settings replay button) always see live setters. */}
      {(() => {
        TourActionsContext.current = {
          goToSection: (key) => {
            setActiveSection(key);
            setSubfolder(null);
            setFolderPath([]);
          },
          openAiTab: (tab) => {
            setAssistantTab(tab);
            setAiPanelOpen(true);
          },
        };
        return null;
      })()}
      <OnboardingTour />
      {/* ============ Sidebar ============ */}
      <aside
        className={cn(
          "docex-sidebar flex min-h-0 shrink-0 flex-col gap-2 bg-sidebar p-3 text-sidebar-foreground transition-all duration-200 overflow-y-auto",
          sidebarCollapsed ? "w-[72px]" : "w-[236px]",
          // Mobile: slide-out drawer via fixed overlay.
          "max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:shadow-2xl max-md:w-[236px]",
          "max-md:hidden",
          mobileNavOpen && "max-md:!flex",
        )}
      >
        <div className="flex items-center gap-2 px-1 py-3">
          <div className="docex-logo shrink-0"><Files className="size-5" /></div>
          {!sidebarCollapsed && <div className="min-w-0 flex-1"><p className="text-base font-semibold tracking-tight">DocEx Files</p><p className="text-[10px] text-white/55">DOCUMENT WORKSPACE</p></div>}
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
            onClick={() => mobileNavOpen ? setMobileNavOpen(false) : sidebarCollapsed ? changeSidebar(false) : changeSidebar(true)}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            <MenuIcon />
          </Button>
        </div>
        {/* Create New dropdown */}
        <MenuDropdownButton
          data-tour="create-new"
          label={
            <>
              <Plus />
              {!sidebarCollapsed && "Create New"}
            </>
          }
          className={cn(
            "docex-create bg-gradient-to-r from-[#86396E] to-[#C23E73] text-white hover:opacity-95",
            sidebarCollapsed ? "mx-auto w-10 justify-center px-0" : "w-full justify-start",
          )}
          aria-label="Create New"
          contentClassName="w-56"
        >
        <MenuPrimitive.Group>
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
              showUpload();
            }}
          >
            <Upload />
            Upload File
          </MenuItem>
          <MenuItem
            onClick={() => {
              showUpload(true);
            }}
          >
            <FolderPlus />
            Upload Folder
          </MenuItem>
          <MenuItem
            onClick={() => {
              setMobileNavOpen(false);
              void openDriveDialog();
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
              setDocumentName(""); setDocumentOpen(true);
              setMobileNavOpen(false);
            }}
          >
            <FilePlus2 />
            Create Document
          </MenuItem>
        </MenuPrimitive.Group>
        </MenuDropdownButton>
        {!sidebarCollapsed && (
          <>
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
                    data-tour={section.key === "templates" ? "templates-nav" : section.key === "folders" ? "folders-nav" : undefined}
                    onClick={() => {
                      setActiveSection(section.key);
                      setSubfolder(null);
                      setFolderPath([]);
                      setMobileNavOpen(false);
                    }}
                    className={cn(
                      "docex-nav flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                      active
                        ? "docex-nav-active bg-gradient-to-r from-[#1D356D] to-[#52366F] font-medium text-white shadow"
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
                    data-tour={section.key === "documents" ? "documents-nav" : undefined}
                    onClick={() => {
                      setActiveSection(section.key);
                      setSubfolder(null);
                      setFolderPath([]);
                      setMobileNavOpen(false);
                    }}
                    className={cn(
                      "docex-nav flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                      active
                        ? "docex-nav-active bg-gradient-to-r from-[#1D356D] to-[#52366F] font-medium text-white shadow"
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
        <div className="mt-auto pt-5">
          <button type="button" data-tour="ai-panel" title="DocEx Assistant" aria-pressed={aiPanelOpen} onClick={() => { setAiPanelOpen(open => !open); setMobileNavOpen(false); }} className={cn("flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors", aiPanelOpen ? "border-primary/40 bg-primary/10 text-primary" : "border-white/15 bg-white/5 text-sidebar-foreground/80 hover:bg-white/10", sidebarCollapsed && "justify-center p-2")}>
            <Sparkles className="size-4 shrink-0" />
            {!sidebarCollapsed && <span><span className="block text-xs font-semibold">DocEx Assistant</span><span className="text-[10px] text-white/60">AI conversation workspace</span></span>}
          </button>
          <button type="button" onClick={() => { setStorageOpen(true); setMobileNavOpen(false); }} title="Storage usage" className={cn("mt-2 flex w-full items-center gap-3 rounded-xl border border-white/15 bg-white/5 p-3 text-left hover:bg-white/10", sidebarCollapsed && "justify-center p-2")}>
            <HardDrive className="size-4 shrink-0" />
            {!sidebarCollapsed && <span><span className="block text-xs font-semibold">Storage usage</span><span className="text-[10px] text-white/60">View current folder usage</span></span>}
          </button>
          <button type="button" title="Settings" onClick={() => { setSettingsOpen(true); setMobileNavOpen(false); }} className={cn("mt-2 flex w-full items-center gap-3 rounded-lg p-3 text-sm hover:bg-white/10",sidebarCollapsed && "justify-center p-2")}><Settings className="size-4 shrink-0" />{!sidebarCollapsed && "Settings"}</button>
          {!sidebarCollapsed && <p className="mt-3 px-2 text-[10px] text-white/45">DocEx · Intelligent document management</p>}
        </div>
      </aside>
      <Dialog open={!!renameTarget} onOpenChange={open => { if (!open && !renamingId) setRenameTarget(null); }}><DialogContent><DialogHeader><DialogTitle>Rename item</DialogTitle><DialogDescription>Choose a new name for {renameTarget?.name}.</DialogDescription></DialogHeader><Input autoFocus value={renameName} onChange={event => setRenameName(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && renameTarget) void handleRename(renameTarget,renameName); }}/><DialogFooter><Button variant="outline" disabled={!!renamingId} onClick={() => setRenameTarget(null)}>Cancel</Button><Button disabled={!!renamingId || !renameName.trim() || renameName.trim() === renameTarget?.name} onClick={() => renameTarget && handleRename(renameTarget,renameName)}>{renamingId ? "Renaming…" : "Save name"}</Button></DialogFooter></DialogContent></Dialog>
      <Dialog open={!!moveTarget} onOpenChange={open => { if (!open && !moveBusy) setMoveTarget(null); }}><DialogContent><DialogHeader><DialogTitle>Move item</DialogTitle><DialogDescription>Choose a destination for {moveTarget?.name}.</DialogDescription></DialogHeader><div className="flex flex-wrap items-center gap-1"><Button variant="ghost" size="sm" disabled={moveBusy || moveLoading} onClick={() => moveTarget && loadMoveFolders([], moveTarget)}>My Documents</Button>{movePath.map((folder,i) => <Button key={folder.id} variant="ghost" size="sm" disabled={moveBusy || moveLoading} onClick={() => moveTarget && loadMoveFolders(movePath.slice(0,i+1), moveTarget)}><ChevronRight />{folder.name}</Button>)}</div><div className="max-h-60 overflow-y-auto rounded-lg border p-2">{moveLoading ? <Skeleton className="h-12"/> : moveFolders.length ? moveFolders.map(folder => <button key={folder.id} type="button" disabled={moveBusy} className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm hover:bg-muted" onClick={() => moveTarget && loadMoveFolders([...movePath,folder],moveTarget)}><Folder className="size-4 text-[#86396E]"/><span className="flex-1 truncate">{folder.name}</span><ChevronRight className="size-4"/></button>) : <p className="p-3 text-xs text-muted-foreground">No subfolders. You can select this location.</p>}</div><DialogFooter><Button variant="outline" disabled={moveBusy} onClick={() => setMoveTarget(null)}>Cancel</Button><Button disabled={moveBusy || moveLoading} onClick={() => moveTarget && handleMove(moveTarget,movePath[movePath.length-1] ?? null)}>{moveBusy ? "Moving…" : "Move here"}</Button></DialogFooter></DialogContent></Dialog>
      <Dialog open={documentOpen} onOpenChange={setDocumentOpen}>
        <DialogContent><DialogHeader><DialogTitle>Create document</DialogTitle><DialogDescription>Start a new Word document in this folder.</DialogDescription></DialogHeader><Input autoFocus placeholder="Document name" value={documentName} onChange={event => setDocumentName(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && documentName.trim() && !creating) void handleCreate("file",documentName); }}/><DialogFooter><Button variant="outline" onClick={() => setDocumentOpen(false)}>Cancel</Button><Button disabled={!documentName.trim() || !!creating} onClick={() => handleCreate("file",documentName)}>{creating ? "Creating…" : "Create document"}</Button></DialogFooter></DialogContent>
      </Dialog>
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent><DialogHeader><DialogTitle>Workspace settings</DialogTitle><DialogDescription>Personalise your local workspace display.</DialogDescription></DialogHeader><div className="space-y-3"><div className="flex items-center justify-between"><span className="text-sm">File view</span><Button variant="outline" onClick={() => changeView(viewMode === "list" ? "grid" : "list")}>{viewMode === "list" ? "List" : "Grid"}</Button></div><div className="flex items-center justify-between"><span className="text-sm">Desktop navigation</span><Button variant="outline" onClick={() => changeSidebar(!sidebarCollapsed)}>{sidebarCollapsed ? "Collapsed" : "Expanded"}</Button></div><div className="flex items-center justify-between"><span className="text-sm">AI assistant</span><Button variant="outline" onClick={() => setAiPanelOpen(open => !open)}>{aiPanelOpen ? "Visible" : "Hidden"}</Button></div><div className="flex items-center justify-between"><span className="text-sm">Introduction tour</span><Button variant="outline" onClick={() => { setSettingsOpen(false); if (TourActionsContext.current) startWorkspaceTour(TourActionsContext.current); }}>Take the tour</Button></div></div><DialogFooter><Button onClick={() => setSettingsOpen(false)}>Done</Button></DialogFooter></DialogContent>
      </Dialog>
      <Dialog open={storageOpen} onOpenChange={setStorageOpen}>
        <DialogContent><DialogHeader><DialogTitle>Storage usage</DialogTitle><DialogDescription>Current folder only. A total storage quota is not available from the existing API.</DialogDescription></DialogHeader>
          <div className="rounded-xl bg-muted p-5"><p className="text-xs text-muted-foreground">Listed files</p><p className="mt-1 text-2xl font-semibold">{formatSize((allFiles ?? []).reduce((sum, file) => sum + (Number(file.size) || 0), 0))}</p><p className="text-sm text-muted-foreground">{(allFiles ?? []).filter(file => !file.isFolder).length} documents in this folder</p></div>
        </DialogContent>
      </Dialog>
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
      <Dialog open={newFolderOpen} onOpenChange={open => { if (!newFolderBusy) setNewFolderOpen(open); }}>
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
            <Button variant="ghost" size="sm" disabled={newFolderBusy} onClick={() => setNewFolderOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleNewFolderSubmit} disabled={newFolderBusy || !newFolderName.trim()}>
              {newFolderBusy ? "Creating…" : "Create Folder"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ Upload dialog ============ */}
      <Dialog open={uploadDialogOpen} onOpenChange={(open) => { if (!uploadingNow) setUploadDialogOpen(open); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{uploadFolderMode ? "Upload folder" : "Upload documents"}</DialogTitle>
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
              stageFiles(Array.from(event.dataTransfer.files));
            }}
          >
            <Upload className="size-6 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              Drop files here, or
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={uploadingNow}
              onClick={() => (uploadFolderMode ? folderInputRef : fileInputRef).current?.click()}
            >
              {uploadFolderMode ? "Browse folder" : "Browse files"}
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            multiple
            className="hidden"
            onChange={(event) => {
              stageFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <input ref={(node) => { folderInputRef.current = node; node?.setAttribute("webkitdirectory", ""); }} type="file" multiple className="hidden" onChange={(event) => { stageFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
          {uploadStaging.length > 0 && (
            <div className="space-y-2"><div className="flex justify-between text-xs text-muted-foreground"><span>{uploadStaging.filter(f => f.status === "done").length} of {uploadStaging.length} complete</span><span>{formatSize(uploadStaging.reduce((total, item) => total + item.file.size, 0))}</span></div><progress className="docex-progress w-full" max={uploadStaging.length} value={uploadStaging.filter(f => f.status === "done").length} /></div>
          )}
          {uploadStaging.length > 0 && (
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {uploadStaging.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs"
                >
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1"><span className="block truncate">{item.file.webkitRelativePath || item.file.name}</span>{item.error && <span className="block text-[10px] text-destructive">{item.error}</span>}</span>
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
              disabled={uploadingNow}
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
              disabled={uploadingNow || !uploadStaging.some(f => f.status === "staged" || f.status === "error")}
            >
              {uploadingNow ? "Uploading…" : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ Google Drive import dialog ============ */}
      <Dialog open={driveDialogOpen} onOpenChange={(open) => { if (!importing) setDriveDialogOpen(open); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Import from Google Drive</DialogTitle>
            <DialogDescription>Browse your actual Drive folders and select PDF, DOCX or Google Docs to import.</DialogDescription>
          </DialogHeader>
          {driveError ? (
            <div className="space-y-3 rounded-xl border bg-muted/40 p-4">
              <p className="text-sm text-destructive">{driveError}</p>
              <div className="flex flex-wrap gap-2"><Button size="sm" onClick={reconnectGoogleDrive}><Cloud /> Reconnect Google Drive</Button><Button size="sm" variant="outline" onClick={openDriveDialog}>Retry</Button></div>
              <p className="text-xs text-muted-foreground">Use the Google account associated with your workspace. Signing in with a different account can change the active workspace.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1 overflow-x-auto text-xs"><Button variant="ghost" size="sm" disabled={driveLoading || importing} onClick={() => loadDriveFolder([])}>My Drive</Button>{drivePath.map((folder, i) => <Button key={folder.id} variant="ghost" size="sm" disabled={driveLoading || importing} onClick={() => loadDriveFolder(drivePath.slice(0, i + 1))}><ChevronRight /> {folder.name}</Button>)}</div>
              <div className="max-h-72 space-y-1 overflow-y-auto rounded-xl border p-2">
                {driveLoading && <Skeleton className="h-24 w-full" />}
                {!driveLoading && !(driveFolders ?? []).length && <p className="p-4 text-sm text-muted-foreground">No supported files or folders here.</p>}
                {!driveLoading && (driveFolders ?? []).map((file) => (
                  <div key={file.id} className="flex items-center gap-2 rounded-lg p-2 hover:bg-muted/50">
                    <input type="checkbox" aria-label={`Select ${file.name}`} disabled={importing} checked={driveSelected.some(item => item.id === file.id)} onChange={(event) => setDriveSelected(current => event.target.checked ? [...current, file] : current.filter(item => item.id !== file.id))} className="size-4 accent-[#52366F]" />
                    <FileTypeIcon file={file} />
                    <button type="button" disabled={importing} className="min-w-0 flex-1 truncate text-left text-sm" title={file.name} onClick={() => file.isFolder ? loadDriveFolder([...drivePath, file]) : setDriveSelected(current => current.some(item => item.id === file.id) ? current.filter(item => item.id !== file.id) : [...current, file])}>{file.name}</button>
                    {file.isFolder ? <ChevronRight className="size-4 text-muted-foreground" /> : <span className="text-xs text-muted-foreground">{formatSize(file.size)}</span>}
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{driveSelected.length} selected · opening another folder clears this selection.</p>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={importing} onClick={() => setDriveDialogOpen(false)}>Cancel</Button>
            <Button disabled={importing || driveLoading || !!driveError || !driveSelected.length} onClick={handleImportFromDrive}>{importing ? "Importing…" : `Import ${driveSelected.length || "selected"}`}</Button>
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
                  data-tour="template-option"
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
              data-tour="template-create"
            >
              {creatingFromTemplate ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============ Main workspace ============ */}
      <main className="docex-main flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-3 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="outline" size="icon" className="md:hidden" onClick={() => { setSidebarCollapsed(false); setMobileNavOpen(true); }} aria-label="Open navigation"><MenuIcon /></Button>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap text-xs text-muted-foreground">
              <button type="button" className="hover:text-primary" onClick={() => { setSubfolder(null); setFolderPath([]); }}>{SECTION_TITLES[activeSection]}</button>
              {folderPath.map((folder, index) => <span key={folder.id} className="flex items-center gap-1"><ChevronRight className="size-3"/><button type="button" className="hover:text-primary" onClick={() => { setSubfolder(folder); setFolderPath(folderPath.slice(0, index)); }}>{folder.name}</button></span>)}
              {subfolder && <span className="flex items-center gap-1 font-medium text-primary"><ChevronRight className="size-3"/>{subfolder.name}</span>}
            </nav>
          </div>
          <div className="flex items-center gap-2"><Button variant="outline" size="icon" onClick={() => setAiPanelOpen(open => !open)} aria-pressed={aiPanelOpen} aria-label="Toggle assistant panel" title="DocEx Assistant"><PanelRight className={cn("size-4", aiPanelOpen && "text-primary")} /></Button></div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><p className="docex-eyebrow">YOUR WORKSPACE</p><h1 className="text-2xl font-semibold tracking-tight text-primary sm:text-3xl">{subfolder?.name ?? SECTION_TITLES[activeSection]}</h1><p className="mt-1 text-sm text-muted-foreground">Manage and organise your documents in one place.</p></div>
          <MenuDropdownButton label={<><Upload /> Upload &amp; Import</>} contentAlign="end" contentClassName="w-56" className="docex-primary" data-tour="upload">
            <MenuItem onClick={openDriveDialog}><Cloud /> Import from Google Drive</MenuItem>
            <MenuItem onClick={() => showUpload()}><Monitor /> Upload from Computer</MenuItem>
          </MenuDropdownButton>
        </div>
        {activeSection === "documents" && !subfolder && <div className="docex-overview grid grid-cols-2 gap-2 sm:gap-3">
          {[{ icon: Files, label: "Documents", value: (allFiles ?? []).filter(f => !f.isFolder).length }, { icon: Folder, label: "Folders", value: (allFiles ?? []).filter(f => f.isFolder).length }].map(({icon: Icon,label,value}) => <div key={label} className="docex-stat"><Icon className="size-4 text-[#86396E]"/><p className="mt-2 truncate text-[11px] text-muted-foreground">{label}</p><p className="truncate text-lg font-semibold text-primary">{loading ? "—" : value}</p></div>)}
        </div>}
        <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
          <DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle>Search workspace</DialogTitle><DialogDescription>Find files in the current section or folder.</DialogDescription></DialogHeader>
            <div className="relative"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/><Input autoFocus value={query} onChange={event => setQuery(event.target.value)} className="h-11 pl-9 pr-9" placeholder="Search files, folders and documents..."/><Button variant="ghost" size="icon-sm" className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setQuery("")} aria-label="Clear search"><X /></Button></div>
            <div className="max-h-72 overflow-y-auto space-y-1"><p className="px-2 text-xs text-muted-foreground">{query ? `${visible.length} results` : "Suggested files"}</p>{visible.slice(0, 20).map(file => <button type="button" key={file.id} className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-muted" onClick={() => { setSearchOpen(false); setQuery(""); file.isFolder ? openFolder(file) : openFile(file); }}><FileTypeIcon file={file}/><span className="min-w-0 flex-1 truncate text-sm">{file.name}</span><span className="text-xs text-muted-foreground">{formatDate(file.modifiedTime)}</span></button>)}{!visible.length && <p className="p-3 text-sm text-muted-foreground">No matching items.</p>}</div>
            <DialogFooter><Button variant="outline" onClick={() => { setQuery(""); setSearchOpen(false); }}>Clear</Button><Button onClick={() => setSearchOpen(false)}>Show results</Button></DialogFooter>
          </DialogContent>
        </Dialog>
        <div className="docex-file-surface flex min-h-[360px] flex-1 flex-col rounded-2xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:p-4">
            <div className="mr-2"><h2 className="text-sm font-semibold">{query ? "Search results" : "All files"}</h2><p className="text-[11px] text-muted-foreground">{visible.length} items</p></div>
            <Button variant="outline" size="sm" onClick={() => setSearchOpen(true)} className="min-w-0 flex-1 justify-start text-muted-foreground sm:min-w-32"><Search /><span className="truncate">{query || "Search files, folders and documents..."}</span><kbd className="ml-auto hidden text-[10px] lg:inline">Ctrl K</kbd></Button>
            {query && <Button variant="ghost" size="icon-sm" onClick={() => setQuery("")} aria-label="Clear search"><X /></Button>}
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <MenuDropdownButton label={<><SlidersHorizontal /> <span className="hidden sm:inline">Filter</span></>} className="docex-outline" contentAlign="end">{[["all","All types"],["folder","Folders"],["pdf","PDF"],["docx","Word documents"]].map(([value,label]) => <MenuItem key={value} onClick={() => setFileFilter(value)}>{label}{fileFilter === value ? " ✓" : ""}</MenuItem>)}</MenuDropdownButton>
              <MenuDropdownButton label="Sort" className="docex-outline" contentAlign="end">{([["name","Name"],["size","Size"],["modifiedTime","Last modified"]] as [SortKey,string][]).map(([key,label]) => <MenuItem key={key} onClick={() => toggleSort(key)}>{label}{sortKey === key ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</MenuItem>)}</MenuDropdownButton>
              {/* View toggle */}
              <div className="flex overflow-hidden rounded-md border">
                <button
                  type="button"
                  aria-label="List view"
                  title="List view"
                  onClick={() => changeView("list")}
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
                  onClick={() => changeView("grid")}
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
              {subfolder && activeSection !== "templates" && (
                <Button variant="outline" size="sm" onClick={openTemplateDialog} data-tour="new-from-template">
                  <Star /><span className="hidden sm:inline">New from Template</span>
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={refreshFiles} disabled={loading}>
                <RefreshCw className={cn(loading && "animate-spin")} /><span className="hidden sm:inline">Refresh</span>
              </Button>
              {subfolder && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPreviewFile(null); setSelectedFileId(null); setQuery(""); setFileFilter("all");
                    const next = folderPath.slice(0, -1);
                    setFolderPath(next);
                    setSubfolder(folderPath[folderPath.length - 1] ?? null);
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
            <div className="grid docex-file-columns border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
              {(
                [
                  ["name", "Name"],
                  ["size", "Size"],
                  ["modifiedTime", "Modified"],
                  ["type", "Type"],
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
              <span className="text-right">Actions</span>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto">
            {loading && (
              <div className="px-4 py-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="grid docex-file-columns items-center border-b py-2.5">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-4 w-10" />
                    <Skeleton className="h-4 w-12" />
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
                <div className="mb-2 flex size-16 items-center justify-center rounded-2xl bg-[#52366F]/10 text-[#52366F]"><FolderOpen className="size-8" aria-hidden /></div>
                <p className="text-sm font-medium">
                  {query || fileFilter !== "all"
                    ? "No files match your search or filter"
                    : activeSection === "shared"
                      ? "Sharing is not available yet"
                      : activeSection === "trash"
                        ? "Trash recovery is not available"
                        : activeSection === "starred"
                          ? "No starred files yet — use the ⋯ menu on any file to star it"
                          : "No files here yet"}
                </p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  {query || fileFilter !== "all"
                    ? "Try a different search term or clear your filter."
                    : activeSection === "shared" ? "The existing backend does not support shared workspaces." : activeSection === "trash" ? "Deleted files are permanently removed by the existing storage API." : "Use Create New to create or upload documents and folders, or import from Google Drive."}
                </p>
                {(query || fileFilter !== "all") && <Button size="sm" variant="outline" onClick={() => { setQuery(""); setFileFilter("all"); }}>Clear filters</Button>}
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
                renamable={activeSection === "templates"}
                deletable={activeSection === "templates"}
                renaming={renamingId === file.id}
                deleting={deletingId === file.id}
                onOpen={() => (file.isFolder ? openFolder(file) : openFile(file))}
                onOpenEditor={() => file.isFolder ? openFolder(file) : isPdf(file) ? openFile(file) : openFile(file, true)}
                onToggleStar={() => toggleStar(file)}
                onDelete={() => setDeleteTarget(file)}
                onRename={() => { setRenameName(file.name); setRenameTarget(file); }}
                onMove={() => showMove(file)}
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
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,160px),1fr))] gap-3 p-4">
                {visible.map((file) => (
                  <FileCard
                    key={file.id}
                    file={file}
                    selected={selectedFileId === file.id}
                    starred={starred.includes(file.id)}
                    editable={activeSection !== "templates"}
                    renamable={activeSection === "templates"}
                    deletable={activeSection === "templates"}
                    onOpen={() => (file.isFolder ? openFolder(file) : openFile(file))}
                    onOpenEditor={() => file.isFolder ? openFolder(file) : isPdf(file) ? openFile(file) : openFile(file, true)}
                    onToggleStar={() => toggleStar(file)}
                    onDelete={() => setDeleteTarget(file)}
                    onRename={() => { setRenameName(file.name); setRenameTarget(file); }}
                onMove={() => showMove(file)}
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
          "w-1 shrink-0 cursor-col-resize bg-border hover:bg-[#C23E73]/40",
          aiPanelOpen ? "hidden xl:block" : "hidden",
        )}
        title="Drag to resize"
        onMouseDown={() => {
          panelResizing.current = true;
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
        }}
      />
      {aiPanelOpen && <button type="button" aria-label="Close assistant overlay" onClick={() => setAiPanelOpen(false)} className="fixed inset-0 z-40 bg-black/40 xl:hidden" />}
      <aside data-tour="ai-panel" className={cn("docex-assistant relative min-h-0 shrink-0 flex-col border-l bg-card p-3 sm:p-4", aiPanelOpen ? "flex max-xl:fixed max-xl:inset-y-0 max-xl:right-0 max-xl:z-50 max-xl:shadow-2xl" : "hidden")} style={{ width: `${panelWidth}%` }}>
        <AiPanelTabs company={activeSection === "templates" ? null : (subfolder?.id ?? null)} previewFile={previewFile} tab={assistantTab} setTab={setAssistantTab} onExtract={subfolder && activeSection !== "templates" ? handleExtractProfile : undefined} extracting={extracting} />
      </aside>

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
  onMove: () => void;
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
  renamable,
  deletable,
  onOpen,
  onOpenEditor,
  onToggleStar,
  onDelete,
  onRename,
  onMove,
  onDownload,
  onPreview,
  onNewFromTemplate,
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
  renamable?: boolean;
  deletable?: boolean;
  renaming?: boolean;
  deleting?: boolean;
  onDragStart?: (event: React.DragEvent) => void;
  onDragOverFolder?: (event: React.DragEvent) => void;
  onDragLeaveFolder?: (event: React.DragEvent) => void;
  onDropFolder?: (event: React.DragEvent) => void;
}) {
  return (
    <div
      data-tour="file-item"
      className={cn(
        "docex-file-row group grid docex-file-columns items-center border-b px-4 py-3 text-sm transition-colors",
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
        <span className="docex-file-icon"><FileTypeIcon file={file} /></span>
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
      <span className="truncate">
        {file.isFolder ? (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Folder</span>
        ) : file.origin === "generated" ? (
          <span className="rounded-full bg-[#C23E73]/10 px-2 py-0.5 text-xs font-semibold text-[#C23E73]">Generated</span>
        ) : (
          <span className="rounded-full bg-[#52366F]/10 px-2 py-0.5 text-xs font-semibold text-[#52366F]">Document</span>
        )}
      </span>
      <div onClick={(event) => event.stopPropagation()}>
        <MenuDropdownButton          label={<MoreHorizontal className="size-4" />} aria-label={`Actions for ${file.name}`}
          className="docex-action h-8 w-8 justify-center rounded-md bg-transparent px-0 text-muted-foreground hover:bg-muted hover:text-foreground"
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
            {file.isFolder ? "Open" : isPdf(file) ? "Open preview" : "Open in Editor"}
          </MenuItem>
          {!file.isFolder && editable && (
            <MenuItem onClick={onDownload}>
              <Download />
              Download
            </MenuItem>
          )}
          {(editable || renamable) && (
            <MenuItem onClick={onRename}>
              <Pencil />
              Rename
            </MenuItem>
          )}
          {editable && !file.isFolder && <MenuItem onClick={onMove}><FolderInput />Move to folder</MenuItem>}
          {editable && !file.isFolder && <MenuItem onClick={onNewFromTemplate}><Star />New from Template</MenuItem>}
          <MenuItem onClick={onToggleStar}>
            <Star className={cn(starred && "fill-current")} />
            {starred ? "Unstar" : "Star"}
          </MenuItem>
          {(editable || deletable) && (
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
  renamable,
  deletable,
  onOpen,
  onOpenEditor,
  onToggleStar,
  onDelete,
  onRename,
  onMove,
  onDownload,
  onPreview,
  onNewFromTemplate,
}: FileActions & {
  file: DriveFile;
  selected: boolean;
  starred: boolean;
  editable: boolean;
  renamable?: boolean;
  deletable?: boolean;
}) {
  return (
    <div
      className={cn(
        "group relative flex flex-col items-start gap-3 rounded-xl border bg-card p-4 text-left transition-all hover:shadow-md",
        selected && "ring-2 ring-[oklch(0.567_0.173_359.7)]",
      )}
      onClick={onOpen}
      onDoubleClick={onOpenEditor}
      tabIndex={0}
      role="group"
      aria-label={file.name}
      onKeyDown={event => { if (event.target === event.currentTarget && event.key === "Enter") onOpen(); }}
    >
      <div className="absolute top-2 right-2" onClick={(event) => event.stopPropagation()}>
        <MenuDropdownButton
          label={<MoreHorizontal className="size-4" />} aria-label={`Actions for ${file.name}`}
          className="docex-action h-8 w-8 justify-center rounded-md bg-transparent px-0 text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground"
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
            {file.isFolder ? "Open" : isPdf(file) ? "Open preview" : "Open in Editor"}
          </MenuItem>
          {!file.isFolder && editable && (
            <MenuItem onClick={onDownload}>
              <Download />
              Download
            </MenuItem>
          )}
          {(editable || renamable) && (
            <MenuItem onClick={onRename}>
              <Pencil />
              Rename
            </MenuItem>
          )}
          {editable && !file.isFolder && <MenuItem onClick={onMove}><FolderInput />Move to folder</MenuItem>}
          {editable && !file.isFolder && <MenuItem onClick={onNewFromTemplate}><Star />New from Template</MenuItem>}
          <MenuItem onClick={onToggleStar}>
            <Star className={cn(starred && "fill-current")} />
            {starred ? "Unstar" : "Star"}
          </MenuItem>
          {(editable || deletable) && (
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
  tab,
  setTab,
  onExtract,
  extracting,
}: {
  company: string | null;
  previewFile: DriveFile | null;
  tab: string;
  setTab: (tab: string) => void;
  onExtract?: () => void;
  extracting?: boolean;
}) {
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value as string)}
      className="flex min-h-0 flex-1 flex-col gap-3 pt-1"
    >
      <TabsList className="docex-assistant-tabs grid w-full grid-cols-2 gap-1">
        <TabsTrigger value="info" data-tour="company-info">Company Info</TabsTrigger>
        <TabsTrigger value="preview">Preview</TabsTrigger>
      </TabsList>
      <TabsContent value="info" className="flex min-h-0 flex-col">
        <CompanyInfoPanel company={company} onExtract={onExtract} extracting={extracting} />
      </TabsContent>
      <TabsContent value="preview" className="flex min-h-0 flex-col">
        <FilePreviewPanel file={previewFile} />
      </TabsContent>
    </Tabs>
  );
}
