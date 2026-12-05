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
// so a template fill never pastes "[object Object]".
function flattenValue(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() === "" ? null : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (isRecord(v)) {
    const parts = Object.values(v)
      .filter((s): s is string => typeof s === "string" && s.trim() !== "");
    return parts.length > 0 ? parts.join(", ") : null;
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
    if (!text.includes(value)) continue;
    claimed.add(value);
    fields.push({
      tag: key,
      alias: key.replace(/_/g, " "),
      patterns: [value],
      profileValue: value,
    });
  }
  return fields;
}
