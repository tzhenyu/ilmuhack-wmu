"use client";

import { useEffect, useState } from "react";

type OfficersRow = {
  name: string;
  ic_no: string | null;
  position: string | null;
  appointed_date: string | null;
  source: string | null;
};

type ShareholdersRow = {
  name: string;
  id_no: string | null;
  shares: number | null;
  source: string | null;
};

type Profile = {
  company_name: string | null;
  former_name: string | null;
  name_change_date: string | null;
  incorporation_date: string | null;
  status: string | null;
  officers: OfficersRow[] | null;
  shareholders: ShareholdersRow[] | null;
  [key: string]: unknown;
};

type ChangeEvent = {
  // Sort + display date; null entries (no date known) sort last.
  date: string | null;
  title: string;
  detail: string | null;
  source: string | null;
};

function fileName(path: string | null) {
  if (!path) return null;
  const parts = path.split("/");
  return parts[parts.length - 1];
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

function buildEvents(profile: Profile): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  const src = (key: string) => {
    const v = profile[`${key}_source`];
    return typeof v === "string" ? fileName(v) : null;
  };

  if (profile.incorporation_date || profile.registration_no) {
    events.push({
      date: profile.incorporation_date,
      title: "Company incorporated",
      detail: [profile.company_name, profile.registration_no]
        .filter(Boolean)
        .join(" · ") || null,
      source: src("incorporation_date") ?? src("registration_no"),
    });
  }

  if (profile.former_name) {
    events.push({
      date: profile.name_change_date,
      title: "Name change",
      detail: `Formerly "${profile.former_name}"${profile.company_name ? `, now "${profile.company_name}"` : ""}`,
      source: src("name_change_date") ?? src("former_name"),
    });
  }

  if (profile.status) {
    events.push({
      date: null,
      title: `Status: ${profile.status}`,
      detail: null,
      source: src("status"),
    });
  }

  for (const o of profile.officers ?? []) {
    events.push({
      date: o.appointed_date,
      title: `${o.name} appointed`,
      detail: o.position ? `Position: ${o.position}` : null,
      source: fileName(o.source),
    });
  }

  for (const s of profile.shareholders ?? []) {
    events.push({
      date: null,
      title: `${s.name} holds shares`,
      detail: s.shares != null ? `${s.shares.toLocaleString("en-MY")} shares` : null,
      source: fileName(s.source),
    });
  }

  // Known dates first (oldest→newest), undated events last.
  return events.sort((a, b) => {
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date.localeCompare(b.date);
  });
}

export function CompanyChangesPanel({ company }: { company: string | null }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!company) {
      setProfile(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/company-profiles?company=${encodeURIComponent(company)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
        if (!cancelled) setProfile(data.profile ?? null);
      })
      .catch((err) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : "Failed to load changes");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [company]);

  if (!company) return null;

  const events = profile ? buildEvents(profile) : [];

  return (
    <div className="mb-3 rounded-lg border">
      <div className="border-b px-3 py-2">
        <h2 className="text-sm font-semibold">Company Changes</h2>
      </div>
      <div className="max-h-72 overflow-y-auto px-3 py-2">
        {loading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!loading && !error && !profile && (
          <p className="text-xs text-muted-foreground">
            No profile yet. Use “Extract Profile” after opening this folder.
          </p>
        )}
        {!loading && !error && profile && events.length === 0 && (
          <p className="text-xs text-muted-foreground">No recorded changes.</p>
        )}
        {!loading && !error && events.length > 0 && (
          <ol className="relative ml-2 border-l pl-4">
            {events.map((event, i) => (
              <li key={i} className="relative pb-3 last:pb-0">
                <span
                  className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-border ring-2 ring-background"
                  aria-hidden
                />
                <p className="text-xs font-medium">{event.title}</p>
                <p className="text-[10px] text-muted-foreground">
                  {fmtDate(event.date)}
                  {event.source ? ` · from ${event.source}` : ""}
                </p>
                {event.detail && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{event.detail}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
