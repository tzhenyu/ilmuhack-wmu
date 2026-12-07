/**
 * Read-only workspace lookups the chatbot's tools call. All paths are
 * relative to the user's folder in the `documents` Supabase bucket
 * (uid-scoped server-side, same convention as /api/supabase-files).
 */
import { createClient } from "@/lib/supabase/server";

const TEMPLATE_FOLDER = "template";

export type WorkspaceEntry = { name: string; path: string };

async function listTopLevel(): Promise<{ name: string }[]> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Sign in to use the chat tools.");
  const { data, error } = await supabase.storage
    .from("documents")
    .list(`${auth.user.id}/`, { limit: 100, sortBy: { column: "name", order: "asc" } });
  if (error) throw new Error(error.message);
  return (data ?? []).filter((f) => !f.name.endsWith("/") && f.name !== ".placeholder");
}

/** User's workspace folders (the `template` folder is reserved, not a data folder). */
export async function listWorkspaceFolders(): Promise<WorkspaceEntry[]> {
  const entries = await listTopLevel();
  return entries
    .filter((f) => f.name !== TEMPLATE_FOLDER)
    .map((f) => ({ name: f.name, path: f.name }));
}

/** Available templates: .docx files under the `template/` folder. */
export async function listWorkspaceTemplates(): Promise<WorkspaceEntry[]> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Sign in to use the chat tools.");
  const { data, error } = await supabase.storage
    .from("documents")
    .list(`${auth.user.id}/${TEMPLATE_FOLDER}`, {
      limit: 100,
      sortBy: { column: "name", order: "asc" },
    });
  if (error) throw new Error(error.message);
  return (data ?? [])
    .filter((f) => f.name.toLowerCase().endsWith(".docx") && f.name !== ".placeholder")
    .map((f) => ({ name: f.name, path: `${TEMPLATE_FOLDER}/${f.name}` }));
}

export type TemplateField = {
  tag: string;
  alias: string;
  profileValue: string | null;
};

/** Fillable fields for a template, via the existing discovery route (cookie-carried). */
export async function templateFields(cookie: string | null, templatePath: string): Promise<TemplateField[]> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) throw new Error("Sign in to use the chat tools.");
  const res = await fetch(`${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/api/templates/discover-fields`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ id: templatePath }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Field discovery failed (${res.status})`);
  }
  const data = (await res.json()) as { fields?: { tag: string; alias: string; profileValue: string | null }[] };
  return (data.fields ?? []).map((f) => ({
    tag: f.tag,
    alias: f.alias,
    profileValue: f.profileValue,
  }));
}
