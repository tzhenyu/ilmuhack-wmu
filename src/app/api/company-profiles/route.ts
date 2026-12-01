import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /api/company-profiles?company=<folder name>
 * Returns the merged company_profiles row for the company folder.
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const company = new URL(request.url).searchParams.get("company");
  if (!company) {
    return NextResponse.json({ error: "company is required" }, { status: 400 });
  }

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
    .limit(1);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ profile: data?.[0] ?? null });
}
