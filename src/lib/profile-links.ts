/**
 * Validation + resolution of LLM-proposed links between discovered template
 * fields and company_profiles values.
 *
 * The discovery LLM may attach profile_key: either a scalar company_profiles
 * column ("company_name") or "parent.field" into a jsonb list ("officers.ic_no").
 * resolveProfileLink turns that into the concrete string to fill; anything
 * unknown or missing resolves to null so a hallucinated link never fills a
 * wrong value.
 */
import { extractionSchema } from "./extraction-schema";

const GATE_KEY = "is_profile_document";

// jsonb list columns linkable as "parent.field".
export const LIST_PARENTS = ["officers", "shareholders", "auditors", "beneficial_owners", "business_nature"] as const;

// Scalar profile columns the discovery LLM may link to.
export const PROFILE_KEY_ALLOWLIST: string[] = Object.keys(extractionSchema.shape).filter(
  (key) => key !== GATE_KEY && !(LIST_PARENTS as readonly string[]).includes(key),
);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// jsonb objects (addresses) flatten to their string subfields joined by ", "
// so a template fill never pastes "[object Object]". Address facts are
// stored as arrays of printed LINES — those join with real newlines so
// template line tags can map 1:1 to address lines.
function flattenValue(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() === "" ? null : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    const lines = v.filter((s): s is string => typeof s === "string" && s.trim() !== "");
    return lines.length ? lines.join("\n") : null;
  }
  if (isRecord(v)) {
    const parts = Object.values(v)
      .filter((s): s is string => typeof s === "string" && s.trim() !== "");
    if (parts.length === 0) return null;
    // Subfields often end with their own comma ("2nd Floor,"); joining with
    // ", " would double them ("Floor,, Assyakirin") and never match the doc.
    return parts.join(", ").replace(/,(?:\s*,)+/g, ",");
  }
  return null;
}

function elementFieldValid(parent: string, field: string): boolean {
  const parentSchema = (extractionSchema.shape as Record<string, { element?: { shape?: Record<string, unknown> } }>)[parent];
  return Boolean(parentSchema?.element?.shape && field in parentSchema.element.shape);
}

export function resolveProfileLink(
  profile: Record<string, unknown> | null,
  key: string | null | undefined,
  hint: string | null | undefined,
): string | null {
  if (!profile || !key) return null;
  const trimmed = key.trim();
  if (!trimmed) return null;

  if (trimmed in extractionSchema.shape && trimmed !== GATE_KEY) {
    return flattenValue(profile[trimmed]);
  }

  const dot = trimmed.indexOf(".");
  if (dot > 0) {
    const parent = trimmed.slice(0, dot);
    const field = trimmed.slice(dot + 1);
    if (!(LIST_PARENTS as readonly string[]).includes(parent)) return null;
    if (!elementFieldValid(parent, field)) return null;
    const list = profile[parent];
    if (!Array.isArray(list)) return null;
    const entries = list.filter(isRecord);
    if (entries.length === 0) return null;
    const name = typeof hint === "string" ? hint.trim().toLowerCase() : "";
    let entry: Record<string, unknown> | undefined;
    if (name) {
      entry = entries.find(
        (e) => typeof e.name === "string" && e.name.trim().toLowerCase() === name,
      );
    } else if (entries.length === 1) {
      entry = entries[0];
    }
    return entry ? flattenValue(entry[field]) : null;
  }

  return null;
}

// Compact "key: value" serialization of a company profile for the discovery
// prompt; jsonb lists render as JSON lines so the LLM can quote exact values.
export function serializeProfileForPrompt(profile: Record<string, unknown>): string {
  return Object.entries(profile)
    .map(([key, value]) => {
      if (Array.isArray(value)) return `${key}: ${JSON.stringify(value)}`;
      if (isRecord(value)) return `${key}: ${JSON.stringify(value)}`;
      return `${key}: ${value ?? "null"}`;
    })
    .join("\n");
}

// Deterministic pass: find the profile's own values verbatim in the document
// text and emit them as fields tagged with the exact column name — no LLM
// inventing "registration_number" when the table has new_company_reg_no.
// First allowlist column wins when two columns share a value.
//
// Matching is whitespace-flexible: a stored value is often comma/space-joined
// ("... Floor, Assyakirin ...") while the document breaks it across lines.
// The emitted pattern is the document's own span so the editor's verbatim
// search still succeeds.
export function deterministicProfileFields(
  profile: Record<string, unknown> | null,
  text: string,
): { tag: string; alias: string; patterns: string[]; profileValue: string }[] {
  if (!profile) return [];
  const fields: { tag: string; alias: string; patterns: string[]; profileValue: string }[] = [];
  const claimed = new Set<string>();
  for (const key of PROFILE_KEY_ALLOWLIST) {
    const value = flattenValue(profile[key]);
    if (!value || value.trim().length < 2 || claimed.has(value)) continue;
    const span = findValueSpan(text, value);
    if (!span) continue;
    claimed.add(value);
    fields.push({
      tag: key,
      alias: key.replace(/_/g, " "),
      patterns: [span],
      profileValue: value,
    });
  }
  return fields;
}

// Exact match first; otherwise every whitespace AND comma in the stored
// value becomes flexible ("97000, Bintulu" matches "97000 Bintulu",
// "2nd Floor," matches "2nd Floor,\n"). Returns the matched document span.
function findValueSpan(text: string, value: string): string | null {
  if (text.includes(value)) return value;
  // Split into word fragments on whitespace; commas live at fragment edges
  // and become optional inside the separator.
  const fragments = value
    .split(/\s+/)
    .map((w) => w.replace(/^[,;]+|[,;]+$/g, ""))
    .filter(Boolean);
  if (fragments.length < 2) return null;
  const pattern = fragments
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s,;]+");
  const match = new RegExp(pattern, "i").exec(text);
  return match ? match[0] : null;
}
