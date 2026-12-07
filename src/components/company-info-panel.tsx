"use client";

import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Sparkles } from "lucide-react";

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

type AuditorsRow = {
  firm_no: string | null;
  name: string;
  address: string | null;
  source: string | null;
};

type BeneficialOwnersRow = {
  name: string;
  nric: string | null;
  nationality: string | null;
  dob: string | null;
  address: string | null;
  position: string | null;
  ownership_pct: number | null;
  type: string | null;
  criteria: string | null;
  date_became_bo: string | null;
  source: string | null;
};

type BusinessNatureRow = {
  no: string | null;
  description: string;
  source: string | null;
};

type Profile = {
  company_name: string;
  old_company_reg_no: string | null;
  new_company_reg_no: string | null;
  former_name: string | null;
  incorporation_date: string | null;
  company_type: string | null;
  status: string | null;
  registered_address: string | null;
  business_address: string | null;
  business_nature: BusinessNatureRow[] | null;
  issued_capital_cash: number | null;
  issued_capital_non_cash: number | null;
  gst_no: string | null;
  date_of_annual_return: string | null;
  shares_fully_paid: number | null;
  officers: OfficersRow[] | null;
  shareholders: ShareholdersRow[] | null;
  auditors: AuditorsRow[] | null;
  beneficial_owners: BeneficialOwnersRow[] | null;
  // scalar fields carry per-value provenance
  [key: string]: unknown;
};

function sourceOf(profile: Profile, key: string): string | null {
  const v = profile[`${key}_source`];
  return typeof v === "string" ? v : null;
}

function factValue(value: unknown): string | null {
  if (value == null) return null;
  let v = value;
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      const parsed = JSON.parse(v);
      if (Array.isArray(parsed)) v = parsed;
    } catch {
      // keep original string
    }
  }
  if (Array.isArray(v)) {
    return v.filter((x) => typeof x === "string" && x.trim() !== "").join(", ") || null;
  }
  return String(v);
}

function fact(profile: Profile, key: string, label: string): Fact {
  return {
    label,
    value: factValue(profile[key]),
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

// The address columns are jsonb ({address, post_code, town, state[, phone_no,
// email]}) — render them as multi-line text instead of "[object Object]".
function AddressValue({ profile, label }: { profile: Profile; label: string }) {
  const key = label === "Registered Address" ? "registered_address" : "business_address";
  const addr = profile[key] as Record<string, unknown> | string | unknown[] | null;
  if (addr == null) return <span className="text-muted-foreground">—</span>;
  // jsonb can surface as an array of line parts (e.g. ["NO. 21","TAMAN ..."]) — join to text
  if (Array.isArray(addr)) {
    const joined = addr.filter((v) => typeof v === "string" && v.trim() !== "").join(", ");
    return joined ? <>{joined}</> : <span className="text-muted-foreground">—</span>;
  }
  if (typeof addr === "string") {
    if (addr.trim().startsWith("[")) {
      try {
        const parsed = JSON.parse(addr);
        if (Array.isArray(parsed)) {
          const joined = parsed.filter((v) => typeof v === "string" && v.trim() !== "").join(", ");
          if (joined) return <>{joined}</>;
        }
      } catch {
        // fall through to plain string
      }
    }
    return <>{addr}</>;
  }
  const lines = [
    addr.address,
    addr.post_code,
    addr.town,
    addr.state,
    addr.phone_no ? `Tel: ${addr.phone_no}` : null,
    addr.email,
  ].filter((v): v is string => typeof v === "string" && v.trim() !== "");
  if (lines.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="whitespace-pre-line">{lines.join("\n")}</span>
  );
}

export function CompanyInfoPanel({
  company,
  onExtract,
  extracting,
}: {
  company: string | null;
  onExtract?: () => void;
  extracting?: boolean;
}) {
  // SWR caches per company, so revisiting a folder renders instantly; the
  // previous company's data stays on screen while a new one loads.
  const {
    data,
    error: fetchError,
    isLoading: loading,
  } = useSWR<{ profile: Profile | null }>(
    company ? `/api/company-profiles?company=${encodeURIComponent(company)}` : null,
    async (url: string) => {
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`);
      return data;
    },
    { keepPreviousData: true },
  );
  const profile = data?.profile ?? null;
  const error = fetchError instanceof Error ? fetchError.message : null;

  if (!company) return null;

  const rows: Fact[] = profile
    ? [
        fact(profile, "company_name", "Name"),
        fact(profile, "new_company_reg_no", "Registration No."),
        fact(profile, "old_company_reg_no", "Old Registration No."),
        fact(profile, "former_name", "Former Name"),
        fact(profile, "incorporation_date", "Date of Incorporation"),
        fact(profile, "company_type", "Type"),
        fact(profile, "status", "Status"),
        fact(profile, "registered_address", "Registered Address"),
        fact(profile, "business_address", "Business Address"),
        fact(profile, "issued_capital_cash", "Issued Capital (Cash, RM)"),
        fact(profile, "issued_capital_non_cash", "Issued Capital (Non-Cash, RM)"),
        fact(profile, "gst_no", "GST No."),
        fact(profile, "shares_fully_paid", "Shares Issued (Fully Paid)"),
        fact(profile, "date_of_annual_return", "Date of Annual Return"),
      ]
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg border">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <h2 className="text-sm font-semibold">Company Info</h2>
        <div className="flex items-center gap-1">
          {onExtract && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={onExtract}
              disabled={extracting}
              data-tour="update-btn"
              title="Extract company profile facts from this folder's files"
            >
              <Sparkles className="size-3 text-[oklch(0.567_0.173_359.7)]" />
              {extracting ? "Updating…" : "Update"}
            </Button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {loading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {!loading && !error && !profile && (
          <p className="text-xs text-muted-foreground">
            No profile yet. Use “Update” after opening this folder.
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
                      {row.label === "Registered Address" ||
                      row.label === "Business Address" ? (
                        <AddressValue profile={profile} label={row.label} />
                      ) : (
                        row.value ?? <span className="text-muted-foreground">—</span>
                      )}
                      {row.source && (
                        <span className="block text-[10px] text-muted-foreground">
                          from {fileName(row.source)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(profile.business_nature?.length ?? 0) > 0 && (
              <>
                <h3 className="mt-2 text-xs font-semibold">Business Nature</h3>
                <table className="mt-1 w-full text-xs">
                  <tbody>
                    {profile.business_nature!.map((n, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-1 pr-2">
                          {n.description}
                          {n.no && (
                            <span className="block text-[10px] text-muted-foreground">
                              {n.no}
                            </span>
                          )}
                          {n.source && (
                            <span className="block text-[10px] text-muted-foreground">
                              from {fileName(n.source)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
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
                          {o.source && (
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
                          {s.source && (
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
            {(profile.auditors?.length ?? 0) > 0 && (
              <>
                <h3 className="mt-2 text-xs font-semibold">Auditors</h3>
                <table className="mt-1 w-full text-xs">
                  <tbody>
                    {profile.auditors!.map((a, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-1 pr-2">
                          {a.name}
                          {a.firm_no && (
                            <span className="block text-[10px] text-muted-foreground">
                              {a.firm_no}
                            </span>
                          )}
                          {a.source && (
                            <span className="block text-[10px] text-muted-foreground">
                              from {fileName(a.source)}
                            </span>
                          )}
                        </td>
                        <td className="py-1">{a.address ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {(profile.beneficial_owners?.length ?? 0) > 0 && (
              <>
                <h3 className="mt-2 text-xs font-semibold">Beneficial Owners</h3>
                <table className="mt-1 w-full text-xs">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-1 pr-2 font-medium">Name</th>
                      <th className="py-1 pr-2 font-medium">NRIC</th>
                      <th className="py-1 pr-2 font-medium">Ownership</th>
                      <th className="py-1 font-medium">Type / Criteria</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.beneficial_owners!.map((b, i) => (
                      <tr key={i} className="border-t">
                        <td className="py-1 pr-2">
                          {b.name}
                          {b.source && (
                            <span className="block text-[10px] text-muted-foreground">
                              from {fileName(b.source)}
                            </span>
                          )}
                        </td>
                        <td className="py-1 pr-2">{b.nric ?? "—"}</td>
                        <td className="py-1 pr-2">
                          {b.ownership_pct != null ? `${b.ownership_pct}%` : "—"}
                        </td>
                        <td className="py-1">
                          {[b.type, b.criteria].filter(Boolean).join(" / ") || "—"}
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
