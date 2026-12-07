/**
 * Shared proposal validation for chat-driven document creation, and the
 * ProposalData type used by the chat UI, the chat route, and the editor.
 */
export type FieldValue = { value: string; alias?: string };

export type ProposalData = {
  templatePath: string;
  folderPath: string;
  docName: string;
  fieldValues: Record<string, FieldValue>;
  unresolved: string[];
};

export function validateCreateProposal(p: ProposalData): { ok: boolean; error?: string } {
  if (!p.templatePath.startsWith("template/") || !p.templatePath.toLowerCase().endsWith(".docx"))
    return { ok: false, error: "templatePath must be a template/*.docx path" };
  if (!p.docName.trim() || /[\/\\]/.test(p.docName))
    return { ok: false, error: "docName must be non-empty and contain no slashes" };
  if (!p.folderPath.trim() || p.folderPath.includes("..") || /[\/\\]/.test(p.folderPath))
    return { ok: false, error: "folderPath must be a single existing top-level folder name" };
  for (const v of Object.values(p.fieldValues ?? {})) {
    if (typeof v.value !== "string" || v.value.length > 300)
      return { ok: false, error: "Field values must be text of at most 300 characters" };
  }
  if (!Array.isArray(p.unresolved)) return { ok: false, error: "unresolved must be a list" };
  return { ok: true };
}

const PROPOSAL_OPEN = "<<<PROPOSAL";
const PROPOSAL_CLOSE = ">>>PROPOSAL";

/**
 * Extract a trailing proposal block from assistant text and parse it.
 * Returns { text, proposal } or null when no complete proposal is present.
 * Tolerates a missing closing marker (stream cutoff).
 */
export function parseProposal(
  text: string,
): { text: string; proposal: ProposalData } | null {
  const openIdx = text.lastIndexOf(PROPOSAL_OPEN);
  if (openIdx === -1) return null;
  const closeIdx = text.indexOf(PROPOSAL_CLOSE, openIdx);
  const jsonPart = text
    .slice(openIdx + PROPOSAL_OPEN.length, closeIdx === -1 ? undefined : closeIdx)
    .trim();
  const before = text.slice(0, openIdx).trimEnd();
  try {
    const proposal = JSON.parse(jsonPart) as ProposalData;
    return { text: before, proposal };
  } catch {
    return null;
  }
}
