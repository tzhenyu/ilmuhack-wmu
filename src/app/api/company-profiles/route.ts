import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /api/company-profiles?company=<folder name>
 *   Returns the merged company_profiles row for the company folder.
 * GET /api/company-profiles
 *   Returns a light list of all profiles (for pickers/dropdowns).
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const rawCompany = new URL(request.url).searchParams.get("company");
  // Profiles change only on explicit extraction — safe to cache a bit longer.
  const cacheHeaders = {
    "Cache-Control": "private, max-age=30, stale-while-revalidate=120",
  };
  if (!rawCompany) {
    const { data, error } = await supabase
      .from("company_profiles")
      .select("id, folder_name, company_name, registration_no")
      .order("company_name", { ascending: true });
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ companies: data ?? [] }, { headers: cacheHeaders });
  }

  // Strip the user-folder prefix if the client passed the folder id echoed
  // from the file listing ("{uid}/company ab" → "company ab").
  const company = rawCompany
    .replace(/^\/+|\/+$/g, "")
    .replace(new RegExp(`^${auth.user.id}/`), "");

  // Match the explorer folder this profile was built from (or the company
  // name / registration no. for direct lookups).
  const { data, error } = await supabase
    .from("company_profiles")
    .select("*")
    .or(
      [
        `folder_name.eq.${company}`,
        `company_name.eq.${company}`,
        `registration_no.eq.${company}`,
      ].join(","),
    )
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ profile: data?.[0] ?? null }, { headers: cacheHeaders });
}
