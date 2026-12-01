"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Fact = { label: string; value: string | null; source: string | null };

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
  company_name: string;
  registration_no: string | null;
  former_name: string | null;
  incorporation_date: string | null;
  company_type: string | null;
  status: string | null;
  registered_address: string | null;
  business_address: string | null;
  business_activities: string[] | null;
  issued_capital_cash: number | null;
  issued_capital_non_cash: number | null;
  officers: OfficersRow[] | null;
  shareholders: ShareholdersRow[] | null;
  // scalar fields carry per-value provenance
  [key: string]: unknown;
};

function sourceOf(profile: Profile, key: string): string | null {
  const v = profile[`${key}_source`];
  return typeof v === "string" ? v : null;
}

function fact(profile: Profile, key: string, label: string): Fact {
  const value = profile[key];
  return {
    label,
    value: value == null ? null : String(value),
    source: sourceOf(profile, key),
  };
}

function fmtMoney(n: number) {
  return n.toLocaleString("en-MY", { minimumFractionDigits: 2 });
}

function fileName(path: string | null) {
  if (!path) return null;
  const parts = path.split("/");
  return parts[parts.length - 1];
}

export function CompanyInfoPanel({ company }: { company: string | null }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSources, setShowSources] = useState(false);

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
          setError(err instanceof Error ? err.message : "Failed to load profile");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [company]);

  if (!company) return null;

  const rows: Fact[] = profile
    ? [
        fact(profile, "company_name", "Name"),
        fact(profile, "registration_no", "Registration No."),
        fact(profile, "former_name", "Former Name"),
        fact(profile, "incorporation_date", "Date of Incorporation"),
        fact(profile, "company_type", "Type"),
        fact(profile, "status", "Status"),
        fact(profile, "registered_address", "Registered Address"),
        fact(profile, "business_address", "Business Address"),
        fact(profile, "business_activities", "Business Activities"),
        fact(profile, "issued_capital_cash", "Issued Capital (Cash, RM)"),
        fact(profile, "issued_capital_non_cash", "Issued Capital (Non-Cash, RM)"),
      ]
    : [];

  return (
    <div className="mb-3 rounded-lg border">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <h2 className="text-sm font-semibold">Company Info</h2>
        {profile && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setShowSources((v) => !v)}
          >
            {showSources ? "Hide sources" : "Show sources"}
          </Button>
        )}
      </div>
      <div className="max-h-72 overflow-y-auto px-3 py-2">
        {loading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!loading && !error && !profile && (
          <p className="text-xs text-muted-foreground">
            No profile yet. Use “Extract Profile” after opening this folder.
          </p>
        )}
        {!loading && !error && profile && (
          <>
            <table className="w-full text-xs">
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className="border-b last:border-b-0 align-top">
                    <td className="w-32 py-1 pr-2 font-medium text-muted-foreground">
                      {row.label}
                    </td>
                    <td className="py-1">
                      {Array.isArray(profile.business_activities) &&
                      row.label === "Business Activities" ? (
                        <ol className="list-decimal pl-4">
                          {profile.business_activities.map((a, i) => (
                            <li key={i}>{a}</li>
                          ))}
                        </ol>
                      ) : (
                        row.value ?? <span className="text-muted-foreground">—</span>
                      )}
                      {showSources && row.source && (
                        <span className="block text-[10px] text-muted-foreground">
                          from {fileName(row.source)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(profile.officers?.length ?? 0) > 0 && (
              <>
                <h3 className="mt-2 text-xs font-semibold">Directors &amp; Officers</h3>
                <table className="mt-1 w-full text-xs">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-1 pr-2 font-medium">Name</th>
                      <th className="py-1 pr-2 font-medium">Position</th>
                      <th className="py-1 font-medium">Appointed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.officers!.map((o, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-1 pr-2">
                          {o.name}
                          {showSources && o.source && (
                            <span className="block text-[10px] text-muted-foreground">
                              from {fileName(o.source)}
                            </span>
                          )}
                        </td>
                        <td className="py-1 pr-2">{o.position ?? "—"}</td>
                        <td className="py-1">{o.appointed_date ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {(profile.shareholders?.length ?? 0) > 0 && (
              <>
                <h3 className="mt-2 text-xs font-semibold">Shareholders</h3>
                <table className="mt-1 w-full text-xs">
                  <tbody>
                    {profile.shareholders!.map((s, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-1 pr-2">
                          {s.name}
                          {showSources && s.source && (
                            <span className="block text-[10px] text-muted-foreground">
                              from {fileName(s.source)}
                            </span>
                          )}
                        </td>
                        <td className="py-1 text-right">
                          {s.shares != null ? `${fmtMoney(s.shares)} shares` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
