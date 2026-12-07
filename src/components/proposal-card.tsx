"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ProposalData } from "@/lib/chat-create";

/**
 * Confirmation card: the chatbot proposes a document from a template with
 * field values; the user edits and confirms before anything is created.
 */
export function ProposalCard({
  proposal,
  onDone,
}: {
  proposal: ProposalData;
  onDone: (message?: string) => void;
}) {
  const [docName, setDocName] = useState(proposal.docName);
  const [values, setValues] = useState(() =>
    Object.fromEntries(
      Object.entries(proposal.fieldValues).map(([tag, fv]) => [tag, fv.value]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const payload = {
      ...proposal,
      docName: docName.trim() || proposal.docName,
      fieldValues: Object.fromEntries(
        Object.entries(values).map(([tag, value]) => [
          tag,
          { value, alias: proposal.fieldValues[tag]?.alias },
        ]),
      ),
    };
    try {
      const res = await fetch("/api/chat/create-document", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok) {
        try {
          sessionStorage.setItem(
            `chat-fill:${data.path}`,
            JSON.stringify(payload.fieldValues),
          );
        } catch {
          // storage unavailable — editor falls back to profile autofill
        }
        onDone();
        window.location.href = `/editor/doc?source=supabase&path=${encodeURIComponent(data.path)}`;
      } else {
        setError(data.error ?? "Create failed");
        setBusy(false);
      }
    } catch {
      setError("Network error — retry.");
      setBusy(false);
    }
  }

  const entries = Object.entries(proposal.fieldValues);

  return (
    <div className="w-full rounded-lg border bg-background p-3 text-xs">
      <p className="font-medium">Create document from template</p>
      <p className="mt-1 text-muted-foreground">
        Template: {proposal.templatePath.replace(/^template\//, "")} · Folder:{" "}
        {proposal.folderPath}
      </p>
      <label className="mt-2 block">
        <span className="text-muted-foreground">Document name</span>
        <Input
          value={docName}
          onChange={(e) => setDocName(e.target.value)}
          className="mt-1 h-8 text-xs"
        />
      </label>
      {entries.length > 0 && (
        <div className="mt-2 space-y-1">
          {entries.map(([tag, fv]) => (
            <label key={tag} className="block">
              <span className="text-muted-foreground">
                {fv.alias || tag}
              </span>
              <Input
                value={values[tag] ?? ""}
                onChange={(e) =>
                  setValues((v) => ({ ...v, [tag]: e.target.value }))
                }
                className="mt-1 h-8 text-xs"
              />
            </label>
          ))}
        </div>
      )}
      {proposal.unresolved.length > 0 && (
        <p className="mt-2 text-muted-foreground">
          Unresolved fields (left blank): {proposal.unresolved.join(", ")}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => void confirm()}
          className="h-8 bg-gradient-to-r from-[#1D356D] to-[#52366F] text-white hover:opacity-95"
        >
          {busy ? "Creating…" : "Confirm"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onDone("User cancelled the proposal.")}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
