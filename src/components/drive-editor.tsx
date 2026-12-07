"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EditorTour } from "@/components/editor-tour";
import { Eye, EyeOff, FileText, Pencil, Sparkles, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/browser";

type SuperDocInstance = {
  export: (params?: Record<string, unknown>) => Promise<Blob>;
  destroy: () => void;
  // v2 Document API facade lives on the active editor.
  activeEditor?: { doc?: Record<string, any> | null } | null;
};

type SuperDocConstructor = new (
  config: Record<string, unknown>,
) => SuperDocInstance;

type DocSource = "drive" | "supabase";

type EditorProps = {
  docId: string;
  source: DocSource;
  isTemplate?: boolean;
};

type TemplateField = {
  tag: string;
  alias: string;
  text: string;
  target: unknown;
  // Value linked at discovery time to a company_profiles column — the
  // first-choice fill for this field even when its tag doesn't match a
  // profile key.
  profileValue: string | null;
};

type CompanyProfile = Record<string, string | string[] | null>;

// jsonb columns (registered_address, business_address) arrive as objects;
// flatten them to a single-line string so template fills don't paste
// "[object Object]".
function profileValue(
  profile: CompanyProfile | null,
  key: string,
): string | null {
  const v = profile?.[key];
  if (v == null) return null;
  if (typeof v === "string") {
    // Extract may store arrays as JSON strings ("[\"NO. 21\", ...]") — parse them
    if (v.trim().startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(v);
        if (Array.isArray(parsed)) return profileValue({ [key]: parsed } as CompanyProfile, key);
      } catch {
        // not JSON — use as-is
      }
    }
    return v;
  }
  // Address facts extract as arrays of printed LINES — join with newlines so
  // _line_N suggestion logic can map each line tag to its own segment.
  if (Array.isArray(v)) {
    const lines = v.filter(
      (x): x is string => typeof x === "string" && x.trim() !== "",
    );
    return lines.length ? lines.join("\n") : null;
  }
  if (typeof v === "object") {
    return Object.values(v)
      .filter((x): x is string => typeof x === "string" && x.trim() !== "")
      .join(", ");
  }
  return String(v);
}

type CustomField = {
  id: string;
  label: string;
  value: string | null;
};

// Manual field naming: convert a display name to a snake_case tag and check
// it (same rule as the discovery route's tag validation).
export function snakeCase(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 40);
}
export function isValidFieldTag(tag: string): boolean {
  return /^[a-z][a-z0-9_]*$/.test(tag);
}

type EditorUser = {
  id: string;
  name: string;
  email: string;
};

export default function DriveEditor({
  docId,
  source,
  isTemplate = false,
}: EditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const superdocRef = useRef<SuperDocInstance | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [error, setError] = useState<string | null>(null);
  const [docName, setDocName] = useState<string>("document");
  // Inline rename: the title becomes an input; Enter/blur commits.
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const router = useRouter();
  const [user, setUser] = useState<EditorUser | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [fields, setFields] = useState<TemplateField[]>([]);
  const [fieldBusy, setFieldBusy] = useState(false);
  const [fieldNotice, setFieldNotice] = useState<string | null>(null);
  const [company, setCompany] = useState<string | null>(null);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  // True once the /api/company-profiles lookup has finished (or wasn't run).
  // Toggles the YOLO-style field chrome (blue boxes + label chips) on the
  // document canvas itself, independent of the sidebar panel.
  const [showFieldBoxes, setShowFieldBoxes] = useState(true);
  // Sidebar tabs: "auto" = LLM-extracted profile fields, "custom" =
  // user-defined fields persisted in custom_profile_fields.
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  // Selection popup ("Make a field"): opens near a non-collapsed text
  // selection inside the editor container.
  const popupRef = useRef<HTMLDivElement | null>(null);
  const [popup, setPopup] = useState<{
    x: number;
    y: number;
    above: boolean;
  } | null>(null);
  // Edit mode: the sidebar list becomes editable — field names become inputs
  // (Enter/blur renames the control's alias), values stay the existing
  // per-field inputs, trash still unwraps. Declared early so the selection-
  // popup effect (below) can gate the "Make a field" popup on it.
  const [editFieldsMode, setEditFieldsMode] = useState(false);

  const [popupName, setPopupName] = useState("");
  const [popupError, setPopupError] = useState<string | null>(null);
  const popupSelRectRef = useRef<DOMRect | null>(null);
  // Autosave: debounce content changes for AUTOSAVE_DELAY_MS, then run the
  // same PUT the Save button uses. Typing continuously re-arms the timer, so
  // a burst of edits produces at most one upload per quiet period.
  const AUTOSAVE_DELAY_MS = 2000;
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  const saveFnRef = useRef<() => Promise<void>>(async () => {});

  const clearAutosaveTimer = useCallback(() => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const scheduleAutosave = useCallback(() => {
    clearAutosaveTimer();
    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      if (savingRef.current) {
        // A save is already in flight; run again right after it finishes.
        autosaveTimerRef.current = setTimeout(() => {
          autosaveTimerRef.current = null;
          void saveFnRef.current();
        }, 1000);
        return;
      }
      void saveFnRef.current();
    }, AUTOSAVE_DELAY_MS);
  }, [clearAutosaveTimer]);

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setDirty(true);
    scheduleAutosave();
    // Live sidebar sync: pills mirror the document text as it changes.
    // Debounced — onEditorUpdate fires per keystroke, refreshFields is a
    // full contentControls.list() round-trip.
    if (pillSyncTimerRef.current) clearTimeout(pillSyncTimerRef.current);
    pillSyncTimerRef.current = setTimeout(() => void refreshFields(), 500);
  }, [scheduleAutosave]);

  // Flush pending edits when the tab is hidden or closed (best effort —
  // the browser may cut the request short on a hard close).
  useEffect(() => {
    const flush = () => {
      if (dirtyRef.current && !savingRef.current) void saveFnRef.current();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      clearAutosaveTimer();
    };
  }, [clearAutosaveTimer]);

  // Selection popup: on any selection change, show the "Make a field"
  // popover near a non-collapsed selection made inside the editor container.
  // A selection inside the popup itself (or inside the Radix select portal)
  // never re-triggers; an empty or outside-container selection hides it.
  // Position flips above the selection when there isn't room below (<120px)
  // and is clamped horizontally to stay on-screen.
  useEffect(() => {
    if (status !== "ready") return;
    const inPopupOrPortal = (node: Node | null | undefined) =>
      Boolean(
        node &&
        (popupRef.current?.contains(node) ||
          // Base UI select dropdown: role="listbox" in a body portal (not
          // Radix's data-radix-popper-content-wrapper).
          (node instanceof Element && node.closest('[role="listbox"]'))),
      );
    const onSelectionChange = () => {
      // "Make a field" popup only in template edit mode, not while viewing.
      if (!editFieldsMode) return;
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      if (inPopupOrPortal(node)) return;
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setPopup(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const container = containerRef.current;
      if (!container || !container.contains(range.commonAncestorContainer)) {
        setPopup(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      // Same selection = same rect. Text comparison alone is wrong when the
      // document contains the same string twice; the rect pins the location.
      const prev = popupSelRectRef.current;
      if (
        popupRef.current &&
        prev &&
        Math.abs(prev.left - rect.left) < 1 &&
        Math.abs(prev.top - rect.top) < 1 &&
        Math.abs(prev.width - rect.width) < 1
      ) {
        return; // keep popup + typed name
      }
      popupSelRectRef.current = rect;
      const above = window.innerHeight - rect.bottom < 120;
      const x = Math.min(
        Math.max(rect.left + rect.width / 2, 136),
        window.innerWidth - 136,
      );
      const y = above ? Math.max(rect.top - 104, 8) : rect.bottom + 8;
      setPopup({ x, y, above });
      setPopupName("");
      setPopupError(null);
    };
    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && !inPopupOrPortal(t) && !containerRef.current?.contains(t)) {
        setPopup(null);
      }
    };
    const onScroll = () => {
      // fixed-position popup drifts off its selection when the canvas scrolls
      if (popupRef.current) setPopup(null);
    };
    // Right-click on a selection also opens the "Make a field" popup (at the
    // cursor), in any mode on templates — viewing included. The browser's own
    // menu still appears above it.
    const onContextMenu = (e: MouseEvent) => {
      if (!isTemplate) return;
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      if (inPopupOrPortal(node)) return;
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const container = containerRef.current;
      if (!container || !container.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      popupSelRectRef.current = rect;
      const above = window.innerHeight - e.clientY < 120;
      const x = Math.min(Math.max(e.clientX, 136), window.innerWidth - 136);
      const y = above ? Math.max(e.clientY - 104, 8) : e.clientY + 8;
      setPopup({ x, y, above });
      setPopupName("");
      setPopupError(null);
    };
    // Hiding the popup when edit mode turns off needs editFieldsMode in deps.
    if (!editFieldsMode) setPopup(null);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mousedown", onMouseDown);
    containerRef.current?.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      containerRef.current?.removeEventListener("contextmenu", onContextMenu);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [status, editFieldsMode, isTemplate]);

  // Double-click inside a template field selects the WHOLE field content.
  // The browser's native double-click only selects a word; preventing it and
  // setting a DOM range over the .ts-sdt children (minus the label chip)
  // lets ProseMirror sync that range into an editor text selection.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onDblClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const sdt = target?.closest?.(".ts-sdt");
      if (!sdt || !sdt.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      const nodes = Array.from(sdt.childNodes).filter((node) => {
        if (
          node instanceof HTMLElement &&
          node.classList.contains("ts-sdt-label")
        )
          return false;
        return node.textContent != null && node.textContent.trim() !== "";
      });
      if (nodes.length === 0) return;
      const range = document.createRange();
      range.setStartBefore(nodes[0]);
      range.setEndAfter(nodes[nodes.length - 1]);
      const selection = window.getSelection();
      if (!selection) return;
      selection.removeAllRanges();
      selection.addRange(range);
    };
    container.addEventListener("dblclick", onDblClick);
    return () => container.removeEventListener("dblclick", onDblClick);
  }, []);

  // Field-pill popup: clicking a field's label chip (.ts-sdt-label) opens a
  // mini popup anchored to the chip with the field's alias, an "×" delete
  // button that unwraps THAT control (per-control, so multi-line fields
  // delete one line at a time), and double-click on the field value opens
  // the same popup with an inline value editor.
  const pillRef = useRef<HTMLDivElement | null>(null);
  const [pill, setPill] = useState<{
    x: number;
    y: number;
    alias: string;
    target: Record<string, any>;
    tag: string;
    text: string;
    edit: boolean;
  } | null>(null);
  const [pillRename, setPillRename] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || status !== "ready") return;
    const openFor = (sdt: HTMLElement, chip: Element, edit: boolean) => {
      const nodeId = sdt.getAttribute("data-sdt-id");
      if (!nodeId) return;
      const rect = chip.getBoundingClientRect();
      setPill({
        x: rect.left + rect.width / 2,
        y: rect.bottom + 6,
        alias: chip.textContent?.trim() ?? "Field",
        target: { kind: "inline", nodeType: "sdt", nodeId },
        tag: sdt.getAttribute("data-sdt-tag") ?? "",
        text: sdt.textContent?.trim() ?? "",
        edit,
      });
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && pillRef.current?.contains(target)) return;
      const chip = target?.closest?.(".ts-sdt-label, .ts-sdt-blabel");
      const sdt = chip?.closest?.(".ts-sdt, .ts-para") as HTMLElement | null;
      if (!chip || !sdt) return;
      event.preventDefault();
      event.stopPropagation();
      openFor(sdt, chip, false);
    };
    // Double-click anywhere in a field's value opens the editor popup.
    const onDblClickValue = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && pillRef.current?.contains(target)) return;
      const sdt = target?.closest?.(".ts-sdt") as HTMLElement | null;
      if (!sdt) return;
      const chip = sdt.querySelector(".ts-sdt-label");
      if (!chip) return;
      event.preventDefault();
      event.stopPropagation();
      openFor(sdt, chip, true);
    };
    const onOutside = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && !pillRef.current?.contains(t)) setPill(null);
    };
    container.addEventListener("click", onClick);
    container.addEventListener("dblclick", onDblClickValue);
    document.addEventListener("mousedown", onOutside);
    return () => {
      container.removeEventListener("click", onClick);
      container.removeEventListener("dblclick", onDblClickValue);
      document.removeEventListener("mousedown", onOutside);
    };
  }, [status]);

  // Rename the field whose pill was clicked (every occurrence of its tag).
  async function handlePillRename(alias: string) {
    if (!pill) return;
    setPillRename(false);
    await handleRenameField([pill.tag], alias);
    setPill(null);
  }

  // Delete the one content control whose pill was clicked; its text stays.
  async function handlePillDelete() {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy || !pill) return;
    setFieldBusy(true);
    try {
      const receipt = await doc.contentControls.unwrap({ target: pill.target });
      if (receipt && receipt.success === false) return;
      setPill(null);
      await refreshFields();
      markDirty();
    } catch {
      // Unwrap failed; leave the field untouched.
    } finally {
      setFieldBusy(false);
    }
  }

  // Replace the content of the one control whose pill was clicked.
  async function handlePillSave(value: string) {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy || !pill) return;
    setFieldBusy(true);
    try {
      const receipt = await doc.contentControls.replaceContent({
        target: pill.target,
        content: value,
        format: "text",
        overrideContentLock: true,
      });
      if (receipt && receipt.success === false) return;
      setPill(null);
      await refreshFields();
      markDirty();
    } catch {
      // Replace failed; leave the field untouched.
    } finally {
      setFieldBusy(false);
    }
  }

  // Discovery-time profile links (tag → company_profiles value), kept in a
  // ref so refreshFields can overlay them onto the listed fields.
  const linkedValuesRef = useRef<Map<string, string>>(new Map());
  const pillSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshFields = useCallback(async () => {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc?.contentControls) return;
    const result = await doc.contentControls.list();
    const items: Array<Record<string, any>> = Array.isArray(result)
      ? result
      : (result?.items ?? []);
    setFields(
      items.map((item) => ({
        tag: item.properties?.tag ?? "",
        alias: item.properties?.alias ?? item.properties?.tag ?? "Field",
        text: item.text ?? "",
        target: item.target,
        profileValue:
          linkedValuesRef.current.get(item.properties?.tag ?? "") ?? null,
      })),
    );
  }, []);

  // Locate every occurrence of a field's patterns and wrap the first set
  // found as a tagged inline content control. require:"any" is essential:
  // with "all", query.match THROWS "selector matched zero ranges" when a
  // pattern has no match (verified against mammoth text, the editor's text
  // model can still differ subtly — spacing, line breaks). Each pattern is
  // tried in order, then a case-insensitive regex as last resort.
  async function applyPlaceholderFields(
    doc: Record<string, any>,
    suggested: {
      tag: string;
      alias: string;
      patterns?: string[];
      placeholder?: string;
    }[],
  ): Promise<{
    applied: number;
    notFound: number;
    lineTags: Map<string, string>;
  }> {
    let applied = 0;
    let notFound = 0;
    // Actual created line-control tags → the exact line text they wrap. The
    // caller turns this into per-tag suggestions so each line chip offers the
    // document's own line regardless of how the block was named.
    const lineTags = new Map<string, string>();
    // Ranges already inside ANY content control. Re-running discovery on the
    // same document must not stack new pills over existing ones (or nest
    // controls), so every match is checked against these before wrapping.
    // Targets are {start:{blockId,offset}, end:{blockId,offset}} points.
    const existing = await doc.contentControls.list();
    const existingItems: Array<Record<string, any>> = Array.isArray(existing)
      ? existing
      : (existing?.items ?? []);
    const existingRanges: Array<{
      startBlockId: string;
      startOffset: number;
      endBlockId: string;
      endOffset: number;
    }> = [];
    for (const item of existingItems) {
      const t = item?.selectionTarget ?? item?.target;
      const s = t?.start;
      const e = t?.end;
      if (s?.kind === "text" && e?.kind === "text") {
        existingRanges.push({
          startBlockId: s.blockId,
          startOffset: s.offset,
          endBlockId: e.blockId,
          endOffset: e.offset,
        });
      }
    }
    const overlapsExisting = (
      target: Record<string, any> | null | undefined,
    ) => {
      const s = target?.start;
      const e = target?.end;
      // Unknown shape — assume overlap to stay safe (no duplicate pills; a
      // missed wrap can be re-done manually).
      if (s?.kind !== "text" || e?.kind !== "text") return true;
      return existingRanges.some((r) => {
        // Same block: interval overlap on offsets. Different blocks: only
        // overlap if the match spans across the existing control's block.
        if (s.blockId === e.blockId && r.startBlockId === r.endBlockId)
          return (
            s.blockId === r.startBlockId &&
            s.offset < r.endOffset &&
            r.startOffset < e.offset
          );
        // Match and control live on different block sets — treat crossing
        // spans conservatively: any shared blockId overlaps.
        const blocks = new Set([s.blockId, e.blockId]);
        return blocks.has(r.startBlockId) || blocks.has(r.endBlockId);
      });
    };
    for (const field of suggested) {
      const patterns = field.patterns?.length
        ? field.patterns
        : field.placeholder
          ? [field.placeholder]
          : [];
      if (patterns.length === 0) {
        notFound += 1;
        continue;
      }
      let matches: Array<Record<string, any>> = [];
      const candidates: string[] = [];
      for (const pattern of patterns) {
        // A multi-line block (address) can't match: Superdoc's query.match
        // searches each paragraph's text separately, so no pattern containing
        // \n ever matches. Each line of the block becomes its own inline
        // content control with a NUMBERED tag (tag_line_1, tag_line_2, …) so
        // every line is independently fillable in the sidebar.
        if (pattern.includes("\n")) {
          const lines = pattern
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);
          let lineMatches = 0;
          for (const [lineIdx, line] of lines.entries()) {
            try {
              const result = await doc.query.match({
                select: { type: "text", pattern: line, caseSensitive: true },
                require: "any",
              });
              matches = Array.isArray(result) ? result : (result?.items ?? []);
            } catch {
              matches = [];
            }
            const match = matches[0];
            if (!match?.target || overlapsExisting(match.target)) continue;
            const lineTagName =
              lines.length > 1 ? `${field.tag}_line_${lineIdx + 1}` : field.tag;
            await doc.create.contentControl({
              kind: "inline",
              controlType: "text",
              tag: lineTagName,
              alias:
                lines.length > 1
                  ? `${field.alias} (line ${lineIdx + 1})`
                  : field.alias,
              at: match.target,
            });
            if (lines.length > 1) lineTags.set(lineTagName, line);
            lineMatches += 1;
          }
          if (lineMatches > 0) {
            applied += 1;
            // Skip the single-pattern candidates for the remaining patterns —
            // the block was handled line-by-line.
            break;
          }
          // No line matched verbatim — fall through to the single-pattern
          // candidates below (case-insensitive retry path).
          candidates.push(lines[0] ?? "");
        } else {
          candidates.push(pattern);
        }
      }
      for (const pattern of candidates) {
        try {
          const result = await doc.query.match({
            select: { type: "text", pattern, caseSensitive: true },
            require: "any",
          });
          matches = Array.isArray(result) ? result : (result?.items ?? []);
        } catch {
          matches = [];
        }
        if (matches.length > 0) break;
      }
      if (matches.length === 0) {
        // Last-resort retry: case-insensitive AND whitespace-tolerant — the
        // stored mammoth text and the editor's text model differ in run
        // spacing/line breaks ("DATE :" vs "DATE :", double spaces), so a
        // verbatim pattern can fail even though the text is present.
        const flex = candidates[0]
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/\s+/g, "\\s+");
        try {
          const result = await doc.query.match({
            select: { type: "text", pattern: flex, mode: "regex" },
            require: "any",
          });
          matches = Array.isArray(result) ? result : (result?.items ?? []);
        } catch {
          matches = [];
        }
      }
      if (matches.length === 0) {
        notFound += 1;
        continue;
      }
      // One field = one span: wrap only the first match. Wrapping every
      // occurrence produced duplicate pills when the same text (e.g. the
      // sender's address) appears in both the letterhead and the body.
      const match = matches[0];
      {
        const target = match?.target ?? null;
        if (!target || overlapsExisting(target)) {
          notFound += 1;
          continue;
        }
        await doc.create.contentControl({
          kind: "inline",
          controlType: "text",
          tag: field.tag,
          alias: field.alias,
          at: target,
        });
      }
      applied += 1;
    }
    return { applied, notFound, lineTags };
  }

  // Schema-driven detection (company-agnostic): the server reads the
  // document text and returns {tag, alias, patterns} fields — the spans the
  // LLM identified as each profile-schema field's value — and here each
  // span occurrence is wrapped as a tagged content control, so a filled
  // document becomes a template reusable for any company.
  // Open-ended discovery: the server reads the document text and proposes
  // whatever key/value pairs the document itself asks for, and this wraps
  // each discovered span as a tagged content control, so a filled document
  // becomes a template reusable for any company.
  const [discoverBusy, setDiscoverBusy] = useState(false);

  async function handleDiscoverFields() {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || discoverBusy) return;
    setDiscoverBusy(true);
    setFieldNotice("Discovering fields with AI…");
    try {
      const res = await fetch("/api/templates/discover-fields", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: docId }),
      });
      const data = (await res.json().catch(() => null)) as {
        isTemplate?: boolean;
        fields?: {
          tag: string;
          alias: string;
          patterns: string[];
          profileValue?: string | null;
        }[];
        skipped?: number;
        error?: string;
      } | null;
      if (!res.ok) {
        setFieldNotice(data?.error ?? "Field discovery failed.");
        return;
      }
      const suggested = data?.fields ?? [];
      if (suggested.length === 0) {
        setFieldNotice("No form fields detected in this document.");
        return;
      }

      // Remember discovery-time profile links so the sidebar chips can
      // suggest these values even when their tags don't match a profile key.
      // Cleared on each discovery run so stale links don't survive a
      // re-discovery. Line controls record the EXACT document line they wrap
      // (from applyPlaceholderFields — the created tag names are authoritative,
      // including any discovery naming quirks), so each line chip suggests its
      // own line instead of a comma-split guess.
      const links = new Map<string, string>();
      for (const f of suggested) {
        if (f.profileValue) links.set(f.tag, f.profileValue);
      }
      linkedValuesRef.current = links;

      const { applied, notFound, lineTags } = await applyPlaceholderFields(
        doc,
        suggested,
      );
      // ponytail: temporary discovery diagnostics — remove once match
      // failures (X not found in the document) are explained.
      if (notFound > 0) {
        const listedAfter = await doc.contentControls.list();
        const afterItems: Array<Record<string, any>> = Array.isArray(listedAfter)
          ? listedAfter
          : (listedAfter?.items ?? []);
        const appliedTags = new Set(
          afterItems.map((i) => i.properties?.tag),
        );
        console.warn(
          "[discover-fields] unmatched suggestions:",
          JSON.stringify(
            suggested.filter((f) => !appliedTags.has(f.tag)),
            null,
            1,
          ),
        );
      }
      for (const [tag, line] of lineTags) links.set(tag, line);
      // Existing line controls (wrapped by an earlier discovery) are never
      // re-created — overlapsExisting skips them, so lineTags has no entry.
      // Map them to the matching suggested block's lines by base name, or
      // their chips would lose suggestions on every re-discovery.
      const listed = await doc.contentControls.list();
      const listedItems: Array<Record<string, any>> = Array.isArray(listed)
        ? listed
        : (listed?.items ?? []);
      for (const item of listedItems) {
        const tag = item.properties?.tag ?? "";
        const m = tag.match(/^(.*?)(?:_block)?_line_(\d+)$/);
        if (!m) continue;
        const block = suggested.find(
          (f) => f.tag === m[1] && (f.patterns?.[0]?.includes("\n") ?? false),
        );
        const lines = (block?.patterns?.[0] ?? "")
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        const line = lines[Number(m[2]) - 1];
        if (line) links.set(tag, line);
      }
      await refreshFields();
      markDirty();
      const parts = [`Applied ${applied} field${applied === 1 ? "" : "s"}`];
      if (notFound > 0) parts.push(`${notFound} not found in the document`);
      if ((data?.skipped ?? 0) > 0)
        parts.push(`${data?.skipped} suggestions rejected`);
      setFieldNotice(parts.join(" · "));
    } catch (err) {
      setFieldNotice(
        err instanceof Error ? err.message : "Field discovery failed.",
      );
    } finally {
      setDiscoverBusy(false);
    }
  }

  // Create a field from the popup's current selection + name. All errors
  // surface inline in the popup (popupError) so they're visible even when
  // the sidebar is collapsed or the doc isn't a template.
  async function handlePopupCreate() {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy || !popup) return;
    const tag = snakeCase(popupName);
    if (!isValidFieldTag(tag)) {
      setPopupError(
        `"${popupName.trim()}" can't be a field name — use letters and numbers.`,
      );
      return; // popup stays open
    }
    setFieldBusy(true);
    setPopupError(null);
    try {
      const selection = await doc.selection.current();
      const target = selection?.selectionTarget ?? null;
      if (!target) {
        // Keep the popup + typed name; the selection collapsed under the
        // popup focus. The user reselects and retypes nothing.
        setPopupError(
          "Selection lost — highlight the text again, then Create.",
        );
        return;
      }
      const receipt = await doc.create.contentControl({
        kind: "inline",
        controlType: "text",
        tag,
        alias: popupName.trim(),
        at: target,
      });
      if (receipt && receipt.success === false) {
        // Surface the engine's rejection reason instead of a generic message
        // ('text-range-in-sdt' etc. explain WHY the selection is unfillable).
        const reason =
          (receipt.failure?.details as { reason?: string } | undefined)?.reason ??
          receipt.failure?.message ??
          "unknown";
        setPopupError(
          `This selection can't become a field (reason: ${reason}). Select a simpler span of plain text.`,
        );
        return;
      }
      setPopup(null);
      popupSelRectRef.current = null;
      await refreshFields();
      markDirty();
    } catch (err) {
      setPopupError(
        err instanceof Error ? err.message : "Could not create the field.",
      );
    } finally {
      setFieldBusy(false);
    }
  }

  // Remove a field: unwrap the content controls so the text stays in the doc.
  // Accepts multiple tags (a grouped field's suffixed duplicates).
  async function handleDeleteField(tags: string | string[]) {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    const tagList = Array.isArray(tags) ? tags : [tags];
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      for (const tag of tagList) {
        const matches = await doc.contentControls.selectByTag({ tag });
        const items: Array<Record<string, any>> = Array.isArray(matches)
          ? matches
          : (matches?.items ?? []);
        for (const item of items) {
          const receipt = await doc.contentControls.unwrap({
            target: item.target,
          });
          if (receipt && receipt.success === false) {
            setFieldNotice(`Could not delete "${tag}".`);
            return;
          }
        }
      }
      await refreshFields();
      markDirty();
    } catch (err) {
      setFieldNotice(
        err instanceof Error ? err.message : "Could not delete the field.",
      );
    } finally {
      setFieldBusy(false);
    }
  }

  async function handleRenameField(tags: string[], alias: string) {
    const trimmed = alias.trim();
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy || !trimmed) return;
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      // Rename every occurrence of every tag in the group so the group
      // doesn't split into differently-aliased duplicates.
      for (const tag of tags) {
        const matches = await doc.contentControls.selectByTag({ tag });
        const items: Array<Record<string, any>> = Array.isArray(matches)
          ? matches
          : (matches?.items ?? []);
        for (const item of items) {
          await doc.contentControls.patch({
            target: item.target,
            alias: trimmed,
          });
        }
      }
      await refreshFields();
      markDirty();
    } catch (err) {
      setFieldNotice(
        err instanceof Error ? err.message : "Could not rename the field.",
      );
    } finally {
      setFieldBusy(false);
    }
  }

  // Group occurrences by field identity: one sidebar card per field, with a
  // count when it appears more than once. Occurrences of the SAME tag group
  // directly; suffixed duplicates from older sessions (name / name_2 with the
  // same alias) also collapse, keyed by alias, and fill/delete target every
  // member tag of the group.
  const groupedFields = useMemo(() => {
    const groups: Array<{
      key: string;
      tags: string[];
      alias: string;
      text: string;
      profileValue: string | null;
      count: number;
    }> = [];
    const byTag = new Map<string, (typeof groups)[number]>();
    const byAlias = new Map<string, (typeof groups)[number]>();
    for (const f of fields) {
      // Empty alias falls back to the tag; group key is the identity label.
      const label = (f.alias || f.tag).trim();
      let g =
        byTag.get(f.tag) ??
        (label ? byAlias.get(label.toLowerCase()) : undefined);
      if (!g) {
        g = {
          key: `${f.tag}-${groups.length}`,
          tags: [],
          alias: f.alias,
          text: f.text,
          profileValue: f.profileValue,
          count: 0,
        };
        groups.push(g);
        if (label) byAlias.set(label.toLowerCase(), g);
      }
      if (!byTag.has(f.tag)) {
        byTag.set(f.tag, g);
        g.tags.push(f.tag);
      }
      g.count += 1;
    }
    return groups;
  }, [fields]);

  // Fill every control with the given tag from one sidebar value. Multi-line
  // blocks are wrapped as numbered tags (tag_line_1, …), so this fills all
  // controls of exactly one tag with the whole value.
  async function fillTagControls(
    doc: Record<string, any>,
    tag: string,
    value: string,
  ): Promise<boolean> {
    const matches = await doc.contentControls.selectByTag({ tag });
    const items: Array<Record<string, any>> = Array.isArray(matches)
      ? matches
      : (matches?.items ?? []);
    if (items.length === 0) return false;
    let ok = true;
    for (const item of items) {
      // replaceContent's validator only accepts {kind:'inline', nodeType:'sdt',
      // nodeId} — extra keys or a range-style target (what list/selectByTag
      // items carry) are rejected and the replace silently no-ops. Derive the
      // inline target from the control's id, same as the field-pill popup.
      const nodeId = item.id ?? item.nodeId ?? item.target?.nodeId ?? null;
      const target = nodeId
        ? { kind: "inline", nodeType: "sdt", nodeId }
        : item.target;
      const receipt = await doc.contentControls.replaceContent({
        target,
        content: value,
        format: "text",
        overrideContentLock: true,
      });
      if (receipt && receipt.success === false) ok = false;
    }
    return ok;
  }

  // Fill one field's content from the form (works even when locked). Accepts
  // multiple tags (a grouped field's suffixed duplicates) and fills them all.
  async function handleFillField(tags: string | string[], value: string) {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    const tagList = Array.isArray(tags) ? tags : [tags];
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      let ok = true;
      for (const tag of tagList) {
        if (!(await fillTagControls(doc, tag, value))) ok = false;
      }
      if (!ok) {
        setFieldNotice(`Could not fill "${tagList[0]}".`);
        return;
      }
      await refreshFields();
      markDirty();
    } catch (err) {
      setFieldNotice(
        err instanceof Error ? err.message : "Could not fill the field.",
      );
    } finally {
      setFieldBusy(false);
    }
  }

  // The company folder is the first path segment of the Supabase object path
  // (same convention the doc_contents company column uses). Load the
  // LLM-extracted company profile so field inputs can suggest its values.
  useEffect(() => {
    // Links are discovery-time facts about THIS document's lines; navigating
    // to another doc (template → copy) must not carry them over.
    linkedValuesRef.current = new Map();
    if (source !== "supabase") {
      setCompany(null);
      setProfile(null);
      return;
    }
    // docId may be the user-folder-prefixed object path ("{uid}/Co/file.docx")
    // or a bare company path ("Co/file.docx"); the company folder is the
    // first segment that isn't a Supabase user-id (UUID shape).
    const UUID_RE =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const segments = decodeURIComponent(docId).split("/").filter(Boolean);
    const first = segments.find((s) => !UUID_RE.test(s)) ?? null;
    if (!first) {
      setCompany(null);
      setProfile(null);
      return;
    }
    setCompany(first);
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/company-profiles?company=${encodeURIComponent(first)}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { profile?: CompanyProfile | null };
        if (!cancelled) setProfile(data.profile ?? null);
      } catch {
        // Profile suggestions are optional; ignore fetch failures.
      } finally {
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [docId, source]);

  // Best stored value for a field tag: the discovery-time profile link
  // first, then the company profile (exact key), then the user's custom
  // fields (case-insensitive label match).
  const suggestionFor = useCallback(
    (tag: string, linked?: string | null): string | null => {
      if (linked?.trim()) return linked;
      const direct = profileValue(profile, tag);
      if (direct?.trim()) return direct;
      const lower = tag.trim().toLowerCase();
      const match = customFields.find(
        (f) => f.label.trim().toLowerCase() === lower,
      );
      if (match?.value?.trim()) return match.value;
      // Fallbacks for tags with no stored value. ponytail: date detection is
      // a bare /date/ match — a tag like "date_of_appointment" with no
      // profile value would get today's date as a chip; delete-by-click if
      // wrong. Tighten to exact tags if that bites.
      if (lower.includes("date")) {
        return new Date().toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });
      }
      if (lower.includes("address")) {
        const full =
          profileValue(profile, "registered_address") ??
          profileValue(profile, "business_address");
        if (!full?.trim()) return null;
        // Address values are newline-joined lines (extraction stores them as
        // line arrays). A line tag gets its own line; a plain tag gets the
        // whole value with lines joined by ", ". Legacy rows are one flat
        // comma-less string — segment on the 5-digit postcode boundary
        // ("... JALAN CONTOH 5 97000 BINTULU SARAWAK" → 2 segments), the one
        // split that's structurally reliable in Malaysian addresses.
        const segments = full
          .split(/\n|,(?=\s*\S)|(?<=\b\d{5})\s+(?=\S)/)
          .map((s) => s.trim())
          .filter(Boolean);
        const lineMatch = lower.match(/_line_(\d+)$/);
        if (lineMatch) {
          return segments[Number(lineMatch[1]) - 1] ?? null;
        }
        return segments.join(", ");
      }
      return null;
    },
    [profile, customFields],
  );

  // Fill every grouped field that has a stored suggestion. Used by the
  // one-pass autofill on open and by the sidebar's "Fill all" button.
  async function fillAllFields() {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      let filled = 0;
      for (const g of groupedFields) {
        const v = suggestionFor(g.tags[0], g.profileValue);
        if (!v?.trim()) continue;
        let ok = true;
        for (const tag of g.tags) {
          if (!(await fillTagControls(doc, tag, v))) ok = false;
        }
        if (ok) filled += 1;
      }
      await refreshFields();
      markDirty();
      setFieldNotice(
        filled > 0
          ? `Filled ${filled} field${filled === 1 ? "" : "s"}`
          : "No fields have a stored value to fill.",
      );
    } catch (err) {
      setFieldNotice(err instanceof Error ? err.message : "Autofill failed.");
    } finally {
      setFieldBusy(false);
    }
  }

  // One-pass autofill on document open: a copy created from a template gets
  // every field that has a stored value (profile link, profile key, custom
  // field, date/address fallback) filled automatically. The template itself
  // is never touched. Runs once per opened document.
  const autofilledDocRef = useRef<string | null>(null);
  useEffect(() => {
    if (status !== "ready" || isTemplate || !profile || fields.length === 0)
      return;
    if (autofilledDocRef.current === docId) return;
    autofilledDocRef.current = docId;
    void fillAllFields();
  }, [status, isTemplate, profile, fields, docId]);

  // Custom fields are global per user; fetch them once.
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/custom-fields");
        if (!res.ok) return;
        const data = (await res.json()) as { fields?: CustomField[] };
        setCustomFields(data.fields ?? []);
      } catch {
        // Optional data; ignore fetch failures.
      } finally {
      }
    })();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let instance: SuperDocInstance | null = null;

    async function open() {
      try {
        const supabase = createClient();
        // getSession reads the cached local session — no network round-trip.
        const { data } = await supabase.auth.getSession();
        let editorUser: EditorUser | null = null;
        if (data.session?.user) {
          editorUser = {
            id: data.session!.user.id,
            name:
              (data.session!.user.user_metadata?.full_name as
                string | undefined) ??
              (data.session!.user.user_metadata?.name as string | undefined) ??
              data.session!.user.email?.split("@")[0] ??
              "User",
            email: data.session!.user.email ?? "",
          };
          if (!cancelled) setUser(editorUser);
        }

        const docApi =
          source === "supabase" ? "/api/supabase-files" : "/api/drive/files";
        // Object paths contain slashes; Next.js mangles %2F in dynamic
        // segments, so pass the path as a query param for Supabase docs.
        const docUrl =
          source === "supabase"
            ? `${docApi}/x?path=${encodeURIComponent(docId)}`
            : `${docApi}/${encodeURIComponent(docId)}`;
        const res = await fetch(docUrl);
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(
            body?.error ?? `Failed to fetch document (${res.status})`,
          );
        }
        const name = res.headers.get("X-Doc-Name");
        if (name) {
          // Header carries "Folder/file"; show only the file part.
          const decoded = decodeURIComponent(name);
          setDocName(decoded.split("/").pop() ?? decoded);
        }
        const blob = await res.blob();
        const file = new File(
          [blob],
          source === "supabase" ? docId : "document.docx",
          {
            type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        );

        const [{ SuperDoc }, styleModule] = await Promise.all([
          import("superdoc"),
          import("superdoc/style.css"),
        ]);
        void styleModule;
        if (cancelled || !containerRef.current) return;

        instance = new (SuperDoc as unknown as SuperDocConstructor)({
          selector: containerRef.current,
          document: file,
          documentMode: "editing",
          user: editorUser ?? undefined,
          ui: {
            // The toolbar is enabled by default but renders nothing until it
            // has a container element.
            toolbar: { container: toolbarRef.current ?? undefined },
            comments: true,
            contextMenu: true,
            search: true,
            ruler: true,
            loading: true,
          },
          onReady: () => {
            if (!cancelled) {
              setStatus("ready");
              void refreshFields();
            }
          },
          onContentError: ({ error: contentError }: { error: unknown }) => {
            if (!cancelled) {
              setStatus("error");
              setError(
                contentError instanceof Error
                  ? contentError.message
                  : "This document could not be opened.",
              );
            }
          },
          onException: ({ message }: { message?: string }) => {
            if (!cancelled) {
              setStatus("error");
              setError(message ?? "SuperDoc encountered an error.");
            }
          },
          onEditorUpdate: markDirty,
        });
        superdocRef.current = instance;
      } catch (err) {
        if (!cancelled) {
          setStatus("error");
          setError(
            err instanceof Error ? err.message : "Failed to open document.",
          );
        }
      }
    }

    void open();

    return () => {
      cancelled = true;
      try {
        instance?.destroy();
      } catch {
        // instance may not have finished mounting
      }
      superdocRef.current = null;
    };
  }, [docId, source, markDirty, refreshFields]);

  // The object path can change mid-session (inline rename); saves target the
  // ref so autosave keeps writing to the renamed file.
  const docIdRef = useRef(docId);
  docIdRef.current = source === "supabase" ? docIdRef.current : docId;
  const handleSave = useCallback(async () => {
    const superdoc = superdocRef.current;
    if (!superdoc || savingRef.current) return;
    clearAutosaveTimer();
    savingRef.current = true;
    setSaving(true);
    try {
      const blob = await superdoc.export({
        exportType: ["docx"],
        triggerDownload: false,
      });
      const docApi =
        source === "supabase" ? "/api/supabase-files" : "/api/drive/files";
      const upload = await fetch(
        source === "supabase"
          ? `${docApi}/x?path=${encodeURIComponent(docIdRef.current)}`
          : `${docApi}/${encodeURIComponent(docId)}`,
        {
          method: "PUT",
          headers: {
            "Content-Type":
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
          body: blob,
        },
      );
      if (!upload.ok) {
        const body = (await upload.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `Upload failed (${upload.status})`);
      }
      setSavedAt(new Date().toLocaleTimeString());
      dirtyRef.current = false;
      setDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [docId, source, clearAutosaveTimer]);

  // Export the current doc as .docx and trigger a browser download,
  // without saving changes to storage.
  const handleDownload = useCallback(async () => {
    const superdoc = superdocRef.current;
    if (!superdoc || savingRef.current) return;
    try {
      const blob = await superdoc.export({
        exportType: ["docx"],
        triggerDownload: false,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${docName}.docx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed.");
    }
  }, [docName]);

  // Rename the document via the same API the file list uses. Only Supabase
  // docs are renameable here (Drive files have their own UI); after the
  // storage object moves, save to the new id and refresh the URL.
  async function commitRename() {
    const next = renameValue.trim();
    setRenaming(false);
    if (source !== "supabase" || !next || next === docName || renameBusy)
      return;
    setRenameBusy(true);
    try {
      const res = await fetch("/api/supabase-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rename", id: docId, name: next }),
      });
      const data = (await res.json().catch(() => null)) as {
        id?: string;
        error?: string;
      } | null;
      if (!res.ok) throw new Error(data?.error ?? "Rename failed.");
      setDocName(next);
      const newId = data?.id;
      if (newId && newId !== docId) {
        // Autosave's closure still targets the old path; update the ref and
        // swap the URL to the new object path so reloads keep working.
        docIdRef.current = newId;
        window.history.replaceState(
          null,
          "",
          `/editor/${encodeURIComponent(newId)}?source=supabase`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rename failed.");
    } finally {
      setRenameBusy(false);
    }
  }

  // Keep the refs autosave/flush use pointing at the latest save closure.
  useEffect(() => {
    saveFnRef.current = handleSave;
  }, [handleSave]);

  return (
    <div className="flex h-full flex-col bg-background">
      <EditorTour isTemplate={isTemplate} />
      {/* Docs-style header: doc icon, title, status, save */}
      <header className="flex items-center justify-between gap-4 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            href="/"
            data-tour="home-link"
            className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-muted"
            title="Back to home"
          >
            <FileText className="size-5 text-primary" />
          </Link>
          <div className="min-w-0">
            {renaming ? (
              <input
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void commitRename();
                  if (e.key === "Escape") setRenaming(false);
                }}
                disabled={renameBusy}
                className="w-64 rounded border bg-background px-1 text-base font-semibold leading-5 outline-none focus:ring-1 focus:ring-ring"
              />
            ) : (
              <span
                role="button"
                tabIndex={0}
                title={source === "supabase" ? "Click to rename" : undefined}
                className="block w-fit cursor-text truncate rounded px-1 text-base font-semibold leading-5 text-foreground hover:bg-muted"
                onClick={() => {
                  if (source !== "supabase" || renameBusy) return;
                  setRenameValue(docName);
                  setRenaming(true);
                }}
              >
                {docName}
              </span>
            )}
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {saving ? (
                <span>Saving…</span>
              ) : dirty ? (
                <span>Unsaved changes</span>
              ) : savedAt ? (
                <>
                  <span className="inline-block size-1.5 rounded-full bg-emerald-500" />
                  <span>Saved {savedAt}</span>
                </>
              ) : (
                <>
                  <span className="inline-block size-1.5 rounded-full bg-emerald-500" />
                  <span>All changes saved</span>
                </>
              )}
              {error && (
                <span className="truncate text-destructive" title={error}>
                  {error}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant={dirty || saving ? "default" : "ghost"}
            onClick={handleSave}
            disabled={status !== "ready" || saving}
            data-tour="save-btn"
            className="rounded-full px-4"
          >
            {saving ? "Saving…" : dirty ? "Save" : "Saved"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleDownload()}
            disabled={status !== "ready"}
            className="rounded-full px-4"
            title="Download as .docx"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" x2="12" y1="15" y2="3" />
            </svg>
            Download
          </Button>
        </div>
      </header>

      {/* Full-width toolbar row: SuperDoc tools */}
      <div className="flex items-center border-y bg-muted/40">
        <div ref={toolbarRef} className="superdoc-toolbar min-w-0 flex-1" />
      </div>

      {/* Document canvas with the template-fields sidebar on the right */}
      <div className="flex min-h-0 flex-1">
        <div
          className={`relative min-w-0 flex-1 overflow-auto bg-muted/60 superdoc-canvas ${showFieldBoxes ? "" : "hide-field-boxes"}`}
        >
          <div className="mx-auto flex h-full w-full max-w-[1000px] flex-col px-4 py-6">
            <div
              ref={containerRef}
              data-tour="doc-container"
              className="superdoc-container min-h-0 flex-1 [&_.superdoc-document]:!bg-transparent"
            />
          </div>
        </div>

        {
          <aside
            data-tour="field-panel"
            className="flex w-80 shrink-0 flex-col gap-4 border-l bg-muted/30 px-4 py-4"
          >
            {/* Tour step 10: shown when the one-pass autofill filled fields
                on open — tells the guest the fields were auto-detected. */}
            {fieldNotice?.startsWith("Filled ") && (
              <div
                data-tour="autofill-banner"
                className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400"
              >
                <Sparkles className="mt-0.5 size-4 shrink-0" />
                <span>
                  Fields were <b>automatically detected</b> in the document and
                  filled with the company&apos;s information. Review each field
                  below, or click “Fill all” to fill again.
                </span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <Sparkles className="size-4" />
                Template fields
                {fields.length > 0 && (
                  <Badge variant="secondary" className="px-1.5">
                    {fields.length}
                  </Badge>
                )}
              </span>
              <Button
                size="sm"
                variant={showFieldBoxes ? "ghost" : "outline"}
                onClick={() => setShowFieldBoxes((v) => !v)}
                data-tour="show-fields"
                title={
                  showFieldBoxes
                    ? "Hide field boxes on document"
                    : "Show field boxes on document"
                }
                className="h-7 rounded-full px-2"
              >
                {showFieldBoxes ? (
                  <Eye className="size-4" />
                ) : (
                  <EyeOff className="size-4" />
                )}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setEditFieldsMode((v) => !v)}
                data-tour="edit-fields"
                disabled={status !== "ready" || fields.length === 0}
                className="h-7 rounded-full px-2 text-xs"
                title="Edit field names inline"
              >
                <Pencil className="size-3.5" />
                {editFieldsMode ? "Done" : "Edit"}
              </Button>
            </div>

            {isTemplate && (
              <div className="flex flex-col gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDiscoverFields()}
                  data-tour="discover-fields"
                  disabled={status !== "ready" || discoverBusy}
                  className="w-full justify-center gap-1.5 rounded-full"
                  title="Let the AI discover whatever form fields this document asks for (key/value pairs) and turn them into template fields"
                >
                  <Sparkles className="size-3.5" />
                  {discoverBusy ? "Discovering…" : "Discover fields"}
                </Button>
                {fieldNotice && (
                  <span className="text-xs text-destructive">
                    {fieldNotice}
                  </span>
                )}
              </div>
            )}

            {!isTemplate && fields.length > 0 && (
              <div className="flex flex-col gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void fillAllFields()}
                  disabled={status !== "ready" || fieldBusy}
                  className="gap-1.5 rounded-full"
                  title="Fill every field with its stored value (company profile, custom fields, date)"
                >
                  <Sparkles className="size-3.5" />
                  {fieldBusy ? "Filling…" : "Fill all"}
                </Button>
                {fieldNotice && (
                  <span className="text-xs text-destructive">
                    {fieldNotice}
                  </span>
                )}
              </div>
            )}

            {fields.length > 0 ? (
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                {groupedFields.map((field, index) => (
                  <div
                    // text in the key: an uncontrolled Input keeps its old
                    // defaultValue across re-renders, so a fill must remount
                    // the card to show the new value.
                    key={`${field.key}-${field.text}`}
                    data-tour="field-card"
                    className="flex flex-col gap-1 rounded-xl border bg-background py-1.5 pl-3 pr-2"
                  >
                    <div className="flex items-center gap-1.5">
                      {editFieldsMode ? (
                        <Input
                          defaultValue={field.alias}
                          placeholder="field name"
                          className="h-6 w-full text-xs font-medium"
                          onBlur={(event) =>
                            void handleRenameField(
                              field.tags,
                              event.target.value,
                            )
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void handleRenameField(
                                field.tags,
                                event.currentTarget.value,
                              );
                            }
                          }}
                        />
                      ) : (
                        <span
                          className="truncate text-xs font-medium"
                          title={field.tags.join(", ")}
                        >
                          {field.alias || field.tags[0]}
                          {field.count > 1 && (
                            <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                              ×{field.count}
                            </span>
                          )}
                        </span>
                      )}
                      {isTemplate && (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="ml-auto size-6 shrink-0 text-muted-foreground hover:text-destructive"
                          title={`Delete field "${field.alias || field.tags[0]}" (keeps its text)`}
                          disabled={status !== "ready" || fieldBusy}
                          onClick={() => void handleDeleteField(field.tags)}
                          {...(index === 0
                            ? { "data-tour": "delete-field" }
                            : {})}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>
                    <Input
                      defaultValue={field.text}
                      placeholder="value"
                      className="h-6 w-full rounded-full border-none bg-muted/60 text-xs focus-visible:ring-1"
                      onBlur={(event) =>
                        void handleFillField(field.tags, event.target.value)
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleFillField(
                            field.tags,
                            event.currentTarget.value,
                          );
                        }
                      }}
                    />
                    {suggestionFor(field.tags[0], field.profileValue) ? (
                      field.text.trim() ===
                      suggestionFor(field.tags[0], field.profileValue) ? (
                        <Badge className="self-start rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-normal text-primary border border-primary/30">
                          {suggestionFor(field.tags[0], field.profileValue)}
                        </Badge>
                      ) : (
                        <button
                          type="button"
                          className="ml-1 flex max-w-full items-center gap-1 self-start rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-left text-[11px] text-primary hover:bg-primary/20"
                          title="Fill with the value extracted from this company's files"
                          disabled={status !== "ready" || fieldBusy}
                          onClick={() =>
                            void handleFillField(
                              field.tags,
                              suggestionFor(
                                field.tags[0],
                                field.profileValue,
                              ) ?? "",
                            )
                          }
                        >
                          <Sparkles className="size-3 shrink-0" />
                          <span className="truncate">
                            {suggestionFor(field.tags[0], field.profileValue)}
                          </span>
                        </button>
                      )
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Highlight text in the document to make a field, or use Discover
                fields.
              </p>
            )}
          </aside>
        }

        {pill && (
          <div
            ref={pillRef}
            className="fixed z-50 flex items-center gap-1.5 rounded-full border bg-background px-2.5 py-1.5 shadow-lg"
            style={{
              left: Math.min(Math.max(pill.x, 110), window.innerWidth - 110),
              top: pill.y,
              transform: "translateX(-50%)",
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setPill(null);
            }}
          >
            {pillRename ? (
              <Input
                autoFocus
                defaultValue={pill.alias}
                placeholder="field name"
                className="h-6 w-44 rounded-full bg-muted/60 text-xs focus-visible:ring-1"
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handlePillRename(event.currentTarget.value);
                  } else if (event.key === "Escape") {
                    setPillRename(false);
                  }
                }}
                onBlur={(event) => void handlePillRename(event.target.value)}
              />
            ) : (
              <>
                <span
                  className="max-w-[140px] cursor-pointer truncate text-xs font-medium underline decoration-dotted underline-offset-2"
                  title="Click to rename field"
                  onClick={() => setPillRename(true)}
                >
                  {pill.alias}
                </span>
                {pill.edit ? (
                  <Input
                    autoFocus
                    defaultValue={pill.text}
                    placeholder="value"
                    className="h-6 w-44 rounded-full bg-muted/60 text-xs focus-visible:ring-1"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handlePillSave(event.currentTarget.value);
                      }
                    }}
                    onBlur={(event) => void handlePillSave(event.target.value)}
                  />
                ) : (
                  <>
                    <span className="max-w-[160px] truncate text-xs text-muted-foreground">
                      {pill.text}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-5 shrink-0 rounded-full text-muted-foreground hover:text-destructive"
                      title={`Delete field "${pill.alias}" (keeps its text)`}
                      disabled={fieldBusy}
                      onClick={() => void handlePillDelete()}
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {popup && (
          <div
            ref={popupRef}
            className="fixed z-50 flex w-64 flex-col gap-1.5 rounded-xl border bg-background p-2 shadow-lg"
            style={{
              left: popup.x,
              top: popup.y,
              transform: "translateX(-50%)",
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setPopup(null);
            }}
          >
            <Input
              autoFocus
              value={popupName}
              onChange={(event) => setPopupName(event.target.value)}
              placeholder="Field name (e.g. Tax No)"
              className="h-7 text-xs"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handlePopupCreate();
                }
              }}
            />
            {popupError && (
              <span className="text-[11px] text-destructive">{popupError}</span>
            )}
            <div className="flex justify-end gap-1">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={() => setPopup(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                className="h-7 rounded-full text-xs"
                disabled={!popupName.trim() || fieldBusy}
                onClick={() => void handlePopupCreate()}
              >
                {fieldBusy ? "Creating…" : "Create field"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
