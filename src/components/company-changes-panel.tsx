"use client";

import useSWR from "swr";

type ChangeEvent = {
  id: string;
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

function fileName(path: string) {
  return path.split("/").pop() ?? path;
}

function fmtDate(date: string | null) {
  if (!date) return "Date unknown";
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function CompanyChangesPanel({ company }: { company: string | null }) {
  const {
    data,
    error: fetchError,
    isLoading: loading,
  } = useSWR<{ changes: ChangeEvent[] }>(
    company
      ? `/api/company-changes?company=${encodeURIComponent(company)}`
      : null,
    async (url: string) => {
      const res = await fetch(url);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `Request failed: ${res.status}`);
      return json;
    },
    { keepPreviousData: true },
  );
  const error = fetchError instanceof Error ? fetchError.message : null;
  const changes = data?.changes ?? [];

  if (!company) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg border">
      <div className="border-b px-3 py-2">
        <h2 className="text-sm font-semibold">Company Changes</h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {loading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!loading && !error && changes.length === 0 && (
          <p className="text-xs text-muted-foreground">
            No changes detected. Use “Extract Profile” — change events appear
            here and as notifications.
          </p>
        )}
        {changes.length > 0 && (
          <ol className="relative ml-2 border-l pl-4">
            {changes.map((change) => (
              <li key={change.id} className="relative pb-3 last:pb-0">
                <span
                  className={`absolute -left-[21px] top-1.5 h-2 w-2 rounded-full ring-2 ring-background ${
                    change.status === "unread" ? "bg-primary" : "bg-border"
                  }`}
                  aria-hidden
                />
                <p className="text-xs font-medium">
                  {LABELS[change.change_type] ?? "Company change"}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {fmtDate(change.effective_date)} · from {fileName(change.source_path)}
                </p>
                {(change.old_value || change.new_value) && (
                  <p className="mt-0.5 text-xs">
                    {[change.old_value, change.new_value]
                      .filter(Boolean)
                      .map((v) => `"${v}"`)
                      .join(" → ") || ""}
                  </p>
                )}
                {change.quote && (
                  <p className="mt-0.5 text-[10px] italic text-muted-foreground">
                    “{change.quote}”
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
