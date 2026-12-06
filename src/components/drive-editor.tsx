"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  ChevronDown,
  Eye,
  EyeOff,
  FileText,
  Sparkles,
  Trash2,
} from "lucide-react";
import { createClient } from "@/lib/supabase/browser";

type SuperDocInstance = {
  export: (params?: Record<string, unknown>) => Promise<Blob>;
  destroy: () => void;
  // v2 Document API facade lives on the active editor.
  activeEditor?: { doc?: Record<string, any> | null } | null;
};

type SuperDocConstructor = new (config: Record<string, unknown>) => SuperDocInstance;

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

type CompanyProfile = Record<string, string | null>;

// jsonb columns (registered_address, business_address) arrive as objects;
// flatten them to a single-line string so template fills don't paste
// "[object Object]".
function profileValue(profile: CompanyProfile | null, key: string): string | null {
  const v = profile?.[key];
  if (v == null) return null;
  if (typeof v === "string") return v;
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

// Profile fields offered as template fields, in display order.
const PROFILE_KEYS = [
  "company_name",
  "former_name",
  "name_change_date",
  "new_company_reg_no",
  "old_company_reg_no",
  "incorporation_date",
  "company_type",
  "status",
  "registered_address",
  "business_address",
  "place_of_incorporation",
  "issued_capital_cash",
  "issued_capital_non_cash",
] as const;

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

export default function DriveEditor({ docId, source, isTemplate = false }: EditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const superdocRef = useRef<SuperDocInstance | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [docName, setDocName] = useState<string>("document");
  const [user, setUser] = useState<EditorUser | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [fields, setFields] = useState<TemplateField[]>([]);
  const [fieldBusy, setFieldBusy] = useState(false);
  const [fieldNotice, setFieldNotice] = useState<string | null>(null);
  const [profileKey, setProfileKey] = useState<string>("");
  const [company, setCompany] = useState<string | null>(null);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  // True once the /api/company-profiles lookup has finished (or wasn't run).
  const [profileSettled, setProfileSettled] = useState(false);
  const [showFields, setShowFields] = useState(true);
  // Toggles the YOLO-style field chrome (blue boxes + label chips) on the
  // document canvas itself, independent of the sidebar panel.
  const [showFieldBoxes, setShowFieldBoxes] = useState(true);
  // Sidebar tabs: "auto" = LLM-extracted profile fields, "custom" =
  // user-defined fields persisted in custom_profile_fields.
  const [tab, setTab] = useState<"auto" | "custom">("auto");
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [customFieldsLoading, setCustomFieldsLoading] = useState(false);
  const [customNotice, setCustomNotice] = useState<string | null>(null);
  const [newCustomLabel, setNewLabel] = useState("");
  const [newCustomValue, setNewValue] = useState("");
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
        if (node instanceof HTMLElement && node.classList.contains("ts-sdt-label"))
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

  // Discovery-time profile links (tag → company_profiles value), kept in a
  // ref so refreshFields can overlay them onto the listed fields.
  const linkedValuesRef = useRef<Map<string, string>>(new Map());
  // Tags the autofill pass actually filled this document open — drives the
  // "Auto-filled" indicator. Reset when discovery runs again.
  const [autoFilledTags, setAutoFilledTags] = useState<Set<string>>(new Set());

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
        profileValue: linkedValuesRef.current.get(item.properties?.tag ?? "") ?? null,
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
    suggested: { tag: string; alias: string; patterns?: string[]; placeholder?: string }[],
  ) {
    let applied = 0;
    let notFound = 0;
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
    const overlapsExisting = (target: Record<string, any> | null | undefined) => {
      const s = target?.start;
      const e = target?.end;
      // Unknown shape — assume overlap to stay safe (no duplicate pills; a
      // missed wrap can be re-done manually).
      if (s?.kind !== "text" || e?.kind !== "text") return true;
      return existingRanges.some((r) => {
        // Same block: interval overlap on offsets. Different blocks: only
        // overlap if the match spans across the existing control's block.
        if (s.blockId === e.blockId && r.startBlockId === r.endBlockId)
          return s.blockId === r.startBlockId && s.offset < r.endOffset && r.startOffset < e.offset;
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
          await doc.create.contentControl({
            kind: "inline",
            controlType: "text",
            tag: lines.length > 1 ? `${field.tag}_line_${lineIdx + 1}` : field.tag,
            alias: lines.length > 1 ? `${field.alias} (line ${lineIdx + 1})` : field.alias,
            at: match.target,
          });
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
        // Case-insensitive retry with the first pattern — profile values may
        // be cased differently in the document.
        const first = candidates[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        try {
          const result = await doc.query.match({
            select: { type: "text", pattern: first, mode: "regex" },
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
    return { applied, notFound };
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
        fields?: { tag: string; alias: string; patterns: string[]; profileValue?: string | null }[];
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

      // Remember discovery-time profile links so autofill can fill these
      // fields even when their tags don't match a profile key. Cleared on
      // each discovery run so stale links don't survive a re-discovery.
      const links = new Map<string, string>();
      for (const f of suggested) {
        if (f.profileValue) links.set(f.tag, f.profileValue);
      }
      linkedValuesRef.current = links;
      setAutoFilledTags(new Set());

      const { applied, notFound } = await applyPlaceholderFields(doc, suggested);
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

  // becomes a form-fillable template field (persisted as a Word SDT). The tag
  // comes from the picked company-profile field key.
  async function handleMakeField() {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    if (!profileKey) {
      setFieldNotice("Pick a profile field first.");
      return;
    }
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      const selection = await doc.selection.current();
      const target = selection?.selectionTarget ?? null;
      if (!target) {
        setFieldNotice("Select the text you want to turn into a field first.");
        return;
      }
      const receipt = await doc.create.contentControl({
        kind: "inline",
        controlType: "text",
        tag: profileKey,
        alias: profileKey,
        at: target,
      });
      if (receipt && receipt.success === false) {
        setFieldNotice("This selection can't become a field (try plain text).");
        return;
      }
      setProfileKey("");
      await refreshFields();
      markDirty();
      setFieldNotice(null);
    } catch (err) {
      setFieldNotice(
        err instanceof Error ? err.message : "Could not create the field.",
      );
    } finally {
      setFieldBusy(false);
    }
  }

  // Remove a field: unwrap the content control so the text stays in the doc.
  async function handleDeleteField(tag: string) {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      const matches = await doc.contentControls.selectByTag({ tag });
      const items: Array<Record<string, any>> = Array.isArray(matches)
        ? matches
        : (matches?.items ?? []);
      if (items.length === 0) {
        setFieldNotice(`No field found for "${tag}".`);
        return;
      }
      for (const item of items) {
        const receipt = await doc.contentControls.unwrap({
          target: item.target,
        });
        if (receipt && receipt.success === false) {
          setFieldNotice(`Could not delete "${tag}".`);
          return;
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
      const receipt = await doc.contentControls.replaceContent({
        target: item.target,
        content: value,
        format: "text",
        overrideContentLock: true,
      });
      if (receipt && receipt.success === false) ok = false;
    }
    return ok;
  }

  // Fill one field's content from the form (works even when locked).
  async function handleFillField(tag: string, value: string) {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      const ok = await fillTagControls(doc, tag, value);
      if (!ok) {
        setFieldNotice(`Could not fill "${tag}".`);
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
    if (source !== "supabase") {
      setCompany(null);
      setProfile(null);
      setProfileSettled(true);
      return;
    }
    // docId may be the user-folder-prefixed object path ("{uid}/Co/file.docx")
    // or a bare company path ("Co/file.docx"); the company folder is the
    // first segment that isn't a Supabase user-id (UUID shape).
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const segments = decodeURIComponent(docId).split("/").filter(Boolean);
    const first = segments.find((s) => !UUID_RE.test(s)) ?? null;
    if (!first) {
      setCompany(null);
      setProfile(null);
      setProfileSettled(true);
      return;
    }
    setCompany(first);
    setProfileSettled(false);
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
        if (!cancelled) setProfileSettled(true);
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
      return match?.value?.trim() ? match.value : null;
    },
    [profile, customFields],
  );

  // Auto-fill: once the document is open and the profile/custom fields are
  // known, fill every template field whose tag matches a profile key or a
  // custom-field label with the stored value — one pass per document open.
  const autoFilledRef = useRef(false);
  useEffect(() => {
    if (status !== "ready") {
      autoFilledRef.current = false;
      return;
    }
    if (autoFilledRef.current || fieldBusy) return;
    if (
      profile === null &&
      customFields.length === 0 &&
      !fields.some((f) => f.profileValue)
    )
      return;
    // Wait until the profile lookup has settled so we don't fill from an
    // empty profile before /api/company-profiles responds.
    if (!profileSettled) return;

    const pending = fields
      .map((field) => {
        const value = suggestionFor(field.tag, field.profileValue);
        return value && field.text.trim() !== value ? { tag: field.tag, value } : null;
      })
      .filter((x): x is { tag: string; value: string } => x !== null);
    if (pending.length === 0) return;

    autoFilledRef.current = true;
    void (async () => {
      const doc = superdocRef.current?.activeEditor?.doc;
      if (!doc) return;
      const filledTags = new Set<string>();
      // Address values stored in the profile are comma-joined single-line
      // strings. Split them on commas into address lines and fill
      // "tag_line_1", "tag_line_2", … controls (discovery wraps each line of
      // a multi-line block as its own numbered tag). If no _line_ siblings
      // exist, the whole value goes to the plain tag.
      const fillWithLineSplit = async (tag: string, value: string) => {
        const segments = value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const lineTags = segments
          .map((_, i) => `${tag}_line_${i + 1}`)
          .filter((t) => fields.some((f) => f.tag === t));
        if (segments.length > 1 && lineTags.length > 0) {
          let any = false;
          for (const [i, seg] of segments.entries()) {
            const lineTag = `${tag}_line_${i + 1}`;
            if (!lineTags.includes(lineTag)) continue;
            if (await fillTagControls(doc, lineTag, seg)) any = true;
          }
          return any;
        }
        return fillTagControls(doc, tag, value);
      };
      for (const { tag, value } of pending) {
        try {
          if (await fillWithLineSplit(tag, value)) filledTags.add(tag);
        } catch {
          // Skip fields that fail; the user can still fill them manually.
        }
      }
      if (filledTags.size > 0) {
        setAutoFilledTags(filledTags);
        await refreshFields();
        markDirty();
      }
    })();
  }, [status, fields, profile, profileSettled, customFields, suggestionFor, company, source]);

  // Custom fields are global per user; fetch them once.
  useEffect(() => {
    setCustomFieldsLoading(true);
    void (async () => {
      try {
        const res = await fetch("/api/custom-fields");
        if (!res.ok) return;
        const data = (await res.json()) as { fields?: CustomField[] };
        setCustomFields(data.fields ?? []);
      } catch {
        // Optional data; ignore fetch failures.
      } finally {
        setCustomFieldsLoading(false);
      }
    })();
  }, []);

  async function handleAddCustomField() {
    const label = newCustomLabel.trim();
    if (!label) return;
    setCustomNotice(null);
    try {
      const res = await fetch("/api/custom-fields", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, value: newCustomValue }),
      });
      const data = (await res.json().catch(() => null)) as {
        field?: CustomField;
        error?: string;
      } | null;
      if (!res.ok) {
        setCustomNotice(data?.error ?? "Could not add the field.");
        return;
      }
      if (data?.field) {
        setCustomFields((prev) =>
          [...prev, data.field as CustomField].sort((a, b) =>
            a.label.localeCompare(b.label),
          ),
        );
      }
      setNewLabel("");
      setNewValue("");
    } catch {
      setCustomNotice("Could not add the field.");
    }
  }

  async function handleUpdateCustomField(
    id: string,
    updates: { label?: string; value?: string },
  ) {
    setCustomNotice(null);
    try {
      const res = await fetch("/api/custom-fields", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...updates }),
      });
      const data = (await res.json().catch(() => null)) as {
        field?: CustomField;
        error?: string;
      } | null;
      if (!res.ok) {
        setCustomNotice(data?.error ?? "Could not save the field.");
        return;
      }
      if (data?.field) {
        const saved = data.field;
        setCustomFields((prev) =>
          prev
            .map((f) => (f.id === id ? saved : f))
            .sort((a, b) => a.label.localeCompare(b.label)),
        );
      }
    } catch {
      setCustomNotice("Could not save the field.");
    }
  }

  async function handleDeleteCustomField(id: string) {
    setCustomNotice(null);
    try {
      const res = await fetch(`/api/custom-fields?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setCustomNotice(data?.error ?? "Could not delete the field.");
        return;
      }
      setCustomFields((prev) => prev.filter((f) => f.id !== id));
    } catch {
      setCustomNotice("Could not delete the field.");
    }
  }

  // Insert a custom field as a real document field: wraps the current
  // selection (or appends the label at the cursor) as a tagged content
  // control, then fills it with the stored value.
  async function handleUseCustomField(field: CustomField) {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    setFieldBusy(true);
    setCustomNotice(null);
    try {
      const selection = await doc.selection.current();
      const target = selection?.selectionTarget ?? null;
      if (!target) {
        setCustomNotice("Place the cursor (or select text) in the document first.");
        return;
      }
      const receipt = await doc.create.contentControl({
        kind: "inline",
        controlType: "text",
        tag: field.label,
        alias: field.label,
        at: target,
      });
      if (receipt && receipt.success === false) {
        setCustomNotice("This selection can't become a field (try plain text).");
        return;
      }
      if (field.value) {
        const matches = await doc.contentControls.selectByTag({ tag: field.label });
        const items: Array<Record<string, any>> = Array.isArray(matches)
          ? matches
          : (matches?.items ?? []);
        for (const item of items) {
          await doc.contentControls.replaceContent({
            target: item.target,
            content: field.value,
            format: "text",
            overrideContentLock: true,
          });
        }
      }
      await refreshFields();
      markDirty();
    } catch (err) {
      setCustomNotice(
        err instanceof Error ? err.message : "Could not use the field.",
      );
    } finally {
      setFieldBusy(false);
    }
  }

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
              (data.session!.user.user_metadata?.full_name as string | undefined) ??
              (data.session!.user.user_metadata?.name as string | undefined) ??
              data.session!.user.email?.split("@")[0] ??
              "User",
            email: data.session!.user.email ?? "",
          };
          if (!cancelled) setUser(editorUser);
        }

        const docApi = source === "supabase" ? "/api/supabase-files" : "/api/drive/files";
        // Object paths contain slashes; Next.js mangles %2F in dynamic
        // segments, so pass the path as a query param for Supabase docs.
        const docUrl =
          source === "supabase"
            ? `${docApi}/x?path=${encodeURIComponent(docId)}`
            : `${docApi}/${encodeURIComponent(docId)}`;
        const res = await fetch(docUrl);
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? `Failed to fetch document (${res.status})`);
        }
        const name = res.headers.get("X-Doc-Name");
        if (name) setDocName(decodeURIComponent(name));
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
          setError(err instanceof Error ? err.message : "Failed to open document.");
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
      const docApi = source === "supabase" ? "/api/supabase-files" : "/api/drive/files";
      const upload = await fetch(
        source === "supabase"
          ? `${docApi}/x?path=${encodeURIComponent(docId)}`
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
        const body = (await upload.json().catch(() => null)) as { error?: string } | null;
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

  // Keep the refs autosave/flush use pointing at the latest save closure.
  useEffect(() => {
    saveFnRef.current = handleSave;
  }, [handleSave]);

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Docs-style header: doc icon, title, status, save */}
      <header className="flex items-center justify-between gap-4 px-4 pt-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/"
            className="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-muted"
            title="Back to home"
          >
            <FileText className="size-5 text-primary" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-lg leading-6 text-foreground">
                {docName}
              </span>
              {status === "loading" && (
                <span className="text-xs text-muted-foreground">Opening…</span>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {saving ? (
                <span>Saving…</span>
              ) : dirty ? (
                <span>Autosaving in a moment…</span>
              ) : savedAt ? (
                <span>Saved {savedAt}</span>
              ) : (
                <span>All changes saved</span>
              )}
              {error && (
                <span className="truncate text-destructive" title={error}>
                  {error}
                </span>
              )}
            </div>
          </div>
        </div>
        <Button
          size="sm"
          onClick={handleSave}
          disabled={status !== "ready" || saving}
          className="rounded-full px-5"
        >
          {saving ? "Saving…" : dirty ? "Save" : "Saved"}
        </Button>
      </header>

      {/* Full-width toolbar row: SuperDoc tools + template fields + save */}
      <div className="mt-3 flex items-center gap-2 border-y bg-muted/40 px-4 py-1.5">
        <div
          ref={toolbarRef}
          className="superdoc-toolbar min-w-0 flex-1"
        />
          <div className="relative z-10 flex shrink-0 items-center gap-2 border-l bg-muted/40 pl-3">
            <Button
              size="sm"
              variant={showFieldBoxes ? "ghost" : "outline"}
              onClick={() => setShowFieldBoxes((v) => !v)}
              title={showFieldBoxes ? "Hide field boxes on document" : "Show field boxes on document"}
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
              onClick={() => setShowFields((v) => !v)}
              className="gap-1.5"
            >
              <Sparkles className="size-4" />
              Template fields
              {fields.length > 0 && (
                <Badge variant="secondary" className="ml-0.5 px-1.5">
                  {fields.length}
                </Badge>
              )}
              <ChevronDown
                className={`size-3.5 transition-transform ${showFields ? "rotate-180" : ""}`}
              />
            </Button>
        </div>
      </div>

      {/* Document canvas with an optional template-fields sidebar on the right */}
      <div className="flex min-h-0 flex-1">
        <div
          className={`relative min-w-0 flex-1 overflow-auto bg-muted/60 superdoc-canvas ${showFieldBoxes ? "" : "hide-field-boxes"}`}
        >
          <div className="mx-auto flex h-full w-full max-w-[1000px] flex-col px-4 py-6">
            <div
              ref={containerRef}
              className="superdoc-container min-h-0 flex-1 [&_.superdoc-document]:!bg-transparent"
            />
          </div>
        </div>

        {showFields && (
          <aside className="flex w-80 shrink-0 flex-col gap-4 border-l bg-muted/30 px-4 py-4">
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
                variant="ghost"
                onClick={() => void refreshFields()}
                disabled={status !== "ready"}
                className="h-7 rounded-full px-2 text-xs"
              >
                Refresh
              </Button>
            </div>

            <div className="flex gap-1 rounded-full bg-muted p-0.5">
              {(
                [
                  ["auto", "Automatic"],
                  ["custom", "Custom"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`flex-1 rounded-full px-2 py-1 text-xs transition-colors ${
                    tab === key
                      ? "bg-background font-medium text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === "auto" ? (
              <>
            {isTemplate && (
            <div className="flex flex-col gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleDiscoverFields()}
                disabled={status !== "ready" || discoverBusy}
                className="gap-1.5 rounded-full"
                title="Let the AI discover whatever form fields this document asks for (key/value pairs) and turn them into template fields"
              >
                <Sparkles className="size-3.5" />
                {discoverBusy ? "Discovering…" : "Discover fields"}
              </Button>
              <Select
                value={profileKey}
                onValueChange={(value) => setProfileKey(value ?? "")}
                disabled={status !== "ready"}
              >
                <SelectTrigger className="w-full text-xs">
                  <SelectValue placeholder="Profile field" />
                </SelectTrigger>
                <SelectContent>
                  {PROFILE_KEYS.map((key) => (
                    <SelectItem key={key} value={key} className="text-xs">
                      {key}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                onClick={handleMakeField}
                disabled={status !== "ready" || fieldBusy || !profileKey}
                className="rounded-full"
                title="Select text in the document, then click to make it a template field"
              >
                {fieldBusy ? "Working…" : "Make field from selection"}
              </Button>
              {fieldNotice && (
                <span className="text-xs text-destructive">{fieldNotice}</span>
              )}
            </div>
            )}

            {fields.length > 0 ? (
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                {fields.map((field, index) => (
                  <div
                    key={`${field.tag}-${index}`}
                    className="flex flex-col gap-1 rounded-xl border bg-background py-1.5 pl-3 pr-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium" title={field.alias}>
                        {field.tag}
                      </span>
                      {isTemplate && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="ml-auto size-6 shrink-0 text-muted-foreground hover:text-destructive"
                        title={`Delete field "${field.tag}" (keeps its text)`}
                        disabled={status !== "ready" || fieldBusy}
                        onClick={() => void handleDeleteField(field.tag)}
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
                        void handleFillField(field.tag, event.target.value)
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleFillField(field.tag, event.currentTarget.value);
                        }
                      }}
                    />
                    {autoFilledTags.has(field.tag) ? (
                      <Badge
                        className="self-start rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-normal text-emerald-700 border border-emerald-500/30"
                        title="Filled automatically from the company profile when the document opened"
                      >
                        Auto-filled
                      </Badge>
                    ) : null}
                    {suggestionFor(field.tag, field.profileValue) &&
                    field.text.trim() !== suggestionFor(field.tag, field.profileValue) ? (
                      <button
                        type="button"
                        className="ml-1 flex max-w-full items-center gap-1 self-start rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-left text-[11px] text-primary hover:bg-primary/20"
                        title="Fill with the value extracted from this company's files"
                        disabled={status !== "ready" || fieldBusy}
                        onClick={() =>
                          void handleFillField(
                            field.tag,
                            suggestionFor(field.tag, field.profileValue) ?? "",
                          )
                        }
                      >
                        <Sparkles className="size-3 shrink-0" />
                        <span className="truncate">
                          {suggestionFor(field.tag, field.profileValue)}
                        </span>
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Select text in the document, name the field, and click “Make field
                from selection”.
              </p>
            )}
              </>
            ) : (
              /* Custom tab: user-defined fields stored in the database */
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                <div className="flex flex-col gap-2 rounded-xl border bg-background p-2">
                  <Input
                    value={newCustomLabel}
                    onChange={(event) => setNewLabel(event.target.value)}
                    placeholder="Field name (e.g. tax_no)"
                    className="h-7 text-xs"
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && newCustomLabel.trim()) {
                        event.preventDefault();
                        void handleAddCustomField();
                      }
                    }}
                  />
                  <Input
                    value={newCustomValue}
                    onChange={(event) => setNewValue(event.target.value)}
                    placeholder="Value (optional)"
                    className="h-7 rounded-full bg-muted/60 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleAddCustomField()}
                    disabled={!newCustomLabel.trim()}
                    className="rounded-full"
                  >
                    Add field
                  </Button>
                </div>
                {customNotice && (
                  <span className="text-xs text-destructive">{customNotice}</span>
                )}
                {customFieldsLoading ? (
                  <p className="text-xs text-muted-foreground">Loading…</p>
                ) : customFields.length > 0 ? (
                  <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                    {customFields.map((field) => (
                      <div
                        key={field.id}
                        className="flex flex-col gap-1 rounded-xl border bg-background py-1.5 pl-3 pr-2"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate text-xs font-medium"
                            title={field.label}
                          >
                            {field.label}
                          </span>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="ml-auto size-6 shrink-0 text-muted-foreground hover:text-destructive"
                            title={`Delete field "${field.label}"`}
                            onClick={() => void handleDeleteCustomField(field.id)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                        <Input
                          defaultValue={field.value ?? ""}
                          placeholder="value"
                          className="h-6 w-full rounded-full border-none bg-muted/60 text-xs focus-visible:ring-1"
                          onBlur={(event) => {
                            if (event.target.value !== (field.value ?? "")) {
                              void handleUpdateCustomField(field.id, {
                                value: event.target.value,
                              });
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void handleUpdateCustomField(field.id, {
                                value: event.currentTarget.value,
                              });
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="ml-1 flex max-w-full items-center gap-1 self-start rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-left text-[11px] text-primary hover:bg-primary/20"
                          title="Insert this field into the document at the cursor (fills with the stored value)"
                          disabled={status !== "ready" || fieldBusy}
                          onClick={() => void handleUseCustomField(field)}
                        >
                          <Sparkles className="size-3 shrink-0" />
                          Insert into document
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No custom fields yet. Add one above — it's saved to the
                    database and available in any document.
                  </p>
                )}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
