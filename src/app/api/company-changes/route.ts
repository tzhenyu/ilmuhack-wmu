import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Company change events (notifications).
 *
 * GET /api/company-changes
 *   { changes: [...], unread: n } — newest first; dismissed rows excluded.
 *   Optional ?company=<folder> filters to one company.
 * POST /api/company-changes   { id, status: "read" | "dismissed" }
 *   Marks one event read (opened) or dismissed (never resurfaces).
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const company = new URL(request.url).searchParams.get("company");
  let query = supabase
    .from("company_changes")
    .select("*")
    .neq("status", "dismissed")
    .order("created_at", { ascending: false })
    .limit(100);
  if (company) {
    // Strip the uid prefix the client may echo back from folder ids.
    const bare = company
      .replace(/^\/+|\/+$/g, "")
      .replace(new RegExp(`^${auth.user.id}/`), "");
    query = query.eq("company", bare);
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const changes = data ?? [];
  return NextResponse.json({
    changes,
    unread: changes.filter((c) => c.status === "unread").length,
  });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const { id, status }: { id?: string; status?: string } = await request
    .json()
    .catch(() => ({}));
  if (!id || (status !== "read" && status !== "dismissed")) {
    return NextResponse.json(
      { error: "Pass { id, status: \"read\" | \"dismissed\" }" },
      { status: 400 },
    );
  }

  const { error } = await supabase
    .from("company_changes")
    .update({ status })
    .eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
