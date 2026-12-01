"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
};

type TemplateField = {
  tag: string;
  alias: string;
  text: string;
  target: Record<string, unknown>;
};

type EditorUser = {
  id: string;
  name: string;
  email: string;
};

export default function DriveEditor({ docId, source }: EditorProps) {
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
  const [fieldName, setFieldName] = useState("");
  const markDirty = useCallback(() => setDirty(true), []);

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
      })),
    );
  }, []);

  // Wrap the current text selection in a tagged inline content control so it
  // becomes a form-fillable template field (persisted as a Word SDT).
  async function handleMakeField() {
    const doc = superdocRef.current?.activeEditor?.doc;
    if (!doc || fieldBusy) return;
    setFieldBusy(true);
    setFieldNotice(null);
    try {
      const selection = await doc.selection.current();
      const target = selection?.selectionTarget ?? null;
      if (!target) {
        setFieldNotice("Select the text you want to turn into a field first.");
        return;
      }
      const name = fieldName.trim();
      const tag =
        name ||
        `field_${(fields.length + 1).toString().padStart(2, "0")}`;
      const receipt = await doc.create.contentControl({
        kind: "inline",
        controlType: "text",
        tag,
        alias: name || tag,
        at: target,
      });
      if (receipt && receipt.success === false) {
        setFieldNotice("This selection can't become a field (try plain text).");
        return;
      }
      setFieldName("");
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

  // Fill one field's content from the form (works even when locked).
  async function handleFillField(tag: string, value: string) {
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
        const receipt = await doc.contentControls.replaceContent({
          target: item.target,
          content: value,
          format: "text",
          overrideContentLock: true,
        });
        if (receipt && receipt.success === false) {
          setFieldNotice(`Could not fill "${tag}".`);
          return;
        }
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


  useEffect(() => {
    let cancelled = false;
    let instance: SuperDocInstance | null = null;

    async function open() {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getUser();
        let editorUser: EditorUser | null = null;
        if (data.user) {
          editorUser = {
            id: data.user.id,
            name:
              (data.user.user_metadata?.full_name as string | undefined) ??
              (data.user.user_metadata?.name as string | undefined) ??
              data.user.email?.split("@")[0] ??
              "User",
            email: data.user.email ?? "",
          };
          if (!cancelled) setUser(editorUser);
        }

        const docApi = source === "supabase" ? "/api/supabase-files" : "/api/drive/files";
        const res = await fetch(`${docApi}/${encodeURIComponent(docId)}`);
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

  async function handleSave() {
    const superdoc = superdocRef.current;
    if (!superdoc || saving) return;
    setSaving(true);
    try {
      const blob = await superdoc.export({
        exportType: ["docx"],
        triggerDownload: false,
      });
      const docApi = source === "supabase" ? "/api/supabase-files" : "/api/drive/files";
      const upload = await fetch(`${docApi}/${encodeURIComponent(docId)}`, {
        method: "PUT",
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
        body: blob,
      });
      if (!upload.ok) {
        const body = (await upload.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Upload failed (${upload.status})`);
      }
      setSavedAt(new Date().toLocaleTimeString());
      setDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between gap-4 border-b px-4 py-2">
        <div className="flex items-center gap-3 overflow-hidden">
          <Link href="/" className="shrink-0 text-sm text-muted-foreground hover:underline">
            ← Home
          </Link>
          <span className="truncate text-sm font-medium">{docName}</span>
          {status === "loading" && (
            <span className="text-xs text-muted-foreground">Opening…</span>
          )}
          {savedAt && (
            <span className="text-xs text-muted-foreground">Saved {savedAt}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {error && (
            <span className="truncate text-xs text-destructive" title={error}>
              {error}
            </span>
          )}
          <Button
            size="sm"
            onClick={handleSave}
            disabled={status !== "ready" || saving}
          >
            {saving ? "Saving…" : dirty ? (source === "supabase" ? "Save to Supabase" : "Save to Drive") : "Save"}
          </Button>
        </div>
      </header>
      <div ref={toolbarRef} className="superdoc-toolbar border-b" />
      <div className="flex items-start gap-2 border-b px-4 py-2">
        <Input
          value={fieldName}
          onChange={(event) => setFieldName(event.target.value)}
          placeholder="Field name (e.g. client_name)"
          className="h-8 w-56"
        />
        <Button
          size="sm"
          variant="outline"
          onClick={handleMakeField}
          disabled={status !== "ready" || fieldBusy}
          title="Select text in the document, then click to make it a template field"
        >
          {fieldBusy ? "Working…" : "Make field from selection"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void refreshFields()}
          disabled={status !== "ready"}
        >
          Refresh fields
        </Button>
        {fieldNotice && (
          <span className="text-xs text-destructive">{fieldNotice}</span>
        )}
      </div>
      {fields.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b bg-muted/40 px-4 py-2">
          {fields.map((field, index) => (
            <div
              key={`${field.tag}-${index}`}
              className="flex items-center gap-1 rounded border bg-background px-2 py-1"
            >
              <span className="text-xs font-medium" title={field.alias}>
                {field.tag}
              </span>
              <Input
                defaultValue={field.text}
                placeholder="value"
                className="h-6 w-36 text-xs"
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
            </div>
          ))}
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-auto">
        <div ref={containerRef} className="superdoc-container h-full w-full" />
      </div>
    </div>
  );
}
