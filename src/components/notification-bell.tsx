"use client";

import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { Button } from "@/components/ui/button";

export type CompanyChange = {
  id: string;
  company: string;
  change_type: string;
  old_value: string | null;
  new_value: string | null;
  effective_date: string | null;
  quote: string | null;
  source_path: string;
  status: "unread" | "read" | "dismissed";
  created_at: string;
};

const LABELS: Record<string, string> = {
  name: "Name change",
  address: "Address change",
  directors: "Director change",
  shareholders: "Shareholder change",
  capital: "Capital change",
  status: "Status change",
  other: "Company change",
};

function summarize(change: CompanyChange) {
  const pair = [change.old_value, change.new_value]
    .filter(Boolean)
    .map((v) => `"${v}"`)
    .join(" → ");
  return pair || (LABELS[change.change_type] ?? "Company change");
}

function fmtDate(date: string | null) {
  if (!date) return null;
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function fileName(path: string) {
  return path.split("/").pop() ?? path;
}

export function NotificationBell() {
  const { mutate: mutateGlobal } = useSWRConfig();
  const [open, setOpen] = useState(false);

  const { data, mutate } = useSWR<{
    changes: CompanyChange[];
    unread: number;
  }>("/api/company-changes", async (url: string) => {
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? `Request failed: ${res.status}`);
    return json;
  });

  async function setStatus(change: CompanyChange, status: "read" | "dismissed") {
    // Optimistic: remove/flip locally, then persist.
    mutate(
      (current) =>
        current && {
          ...current,
          changes:
            status === "dismissed"
              ? current.changes.filter((c) => c.id !== change.id)
              : current.changes.map((c) =>
                  c.id === change.id ? { ...c, status } : c,
                ),
          unread:
            change.status === "unread" && status === "dismissed"
              ? current.unread - 1
              : status === "read"
                ? Math.max(0, current.unread - 1)
                : current.unread,
        },
      { revalidate: false },
    );
    await fetch("/api/company-changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: change.id, status }),
    }).catch(() => mutate());
  }

  const changes = data?.changes ?? [];
  const unread = data?.unread ?? 0;

  return (
    <div className="relative">
      <Button
        variant="outline"
        size="sm"
        className="relative h-8 gap-1 px-2"
        onClick={() => setOpen((v) => !v)}
        title="Company change notifications"
      >
        <span aria-hidden>🔔</span>
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </Button>
      {open && (
        <>
          {/* Click-away layer */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-50 mt-2 flex max-h-96 w-96 flex-col overflow-hidden rounded-lg border bg-card shadow-lg">
            <div className="flex items-center justify-between border-b px-3 py-2">
              <span className="text-sm font-semibold">Company changes</span>
              {unread > 0 && (
                <span className="text-xs text-muted-foreground">{unread} unread</span>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {changes.length === 0 && (
                <p className="px-3 py-4 text-xs text-muted-foreground">
                  No changes detected. Run “Extract Profile” after uploading
                  documents in a company folder.
                </p>
              )}
              {changes.map((change) => (
                <div
                  key={change.id}
                  className={`border-b px-3 py-2 last:border-b-0 ${
                    change.status === "unread" ? "bg-primary/5" : ""
                  }`}
                >
                  <p className="text-xs font-medium">
                    {LABELS[change.change_type] ?? "Company change"} ·{" "}
                    {change.company}
                  </p>
                  {change.old_value || change.new_value ? (
                    <p className="mt-0.5 text-xs">{summarize(change)}</p>
                  ) : null}
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {fmtDate(change.effective_date) ?? "Effective date unknown"} ·
                    stated in {fileName(change.source_path)}
                  </p>
                  {change.quote && (
                    <p className="mt-1 line-clamp-2 text-[10px] italic text-muted-foreground">
                      “{change.quote}”
                    </p>
                  )}
                  <div className="mt-1.5 flex gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => {
                        void mutateGlobal(
                          (key) =>
                            typeof key === "string" &&
                            key.startsWith("/api/company-changes"),
                          undefined,
                          { revalidate: true },
                        );
                        setOpen(false);
                        window.location.href = `/editor/x?source=supabase&path=${encodeURIComponent(
                          change.source_path,
                        )}`;
                      }}
                    >
                      View file
                    </Button>
                    {change.status === "unread" && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => setStatus(change, "read")}
                      >
                        Mark read
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => setStatus(change, "dismissed")}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
