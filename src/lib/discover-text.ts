/**
 * Converts stored mammoth HTML (doc_contents.content_html) into plain text
 * for LLM field discovery. Table rows become one line each with cells joined
 * by " | ", so the key→value pairing in form-style documents survives the
 * conversion; paragraphs become their own lines.
 */

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m]);
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, "");
}

export function htmlToDiscoveryText(html: string): string {
  const lines: string[] = [];

  // Tables first: one line per row, cells joined with " | ".
  const withoutTables = html.replace(
    /<table[\s\S]*?<\/table>/gi,
    (table) => {
      table.replace(/<tr[\s\S]*?<\/tr>/gi, (row) => {
        const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
          .map((m) => decodeEntities(stripTags(m[1])).replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (cells.length > 0) lines.push(cells.join(" | "));
        return "";
      });
      return "";
    },
  );

  // Everything outside tables: block boundaries become newlines.
  const rest = withoutTables
    .replace(/<\/(p|h[1-6]|li|div|tr)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  for (const raw of rest.split("\n")) {
    const line = decodeEntities(raw).replace(/\s+/g, " ").trim();
    if (line) lines.push(line);
  }

  return lines.join("\n");
}
