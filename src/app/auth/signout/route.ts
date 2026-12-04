import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { clearDriveGrant } from "@/lib/google/drive-token";

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  await supabase.auth.signOut();
  await clearDriveGrant();
  return NextResponse.redirect(new URL("/login", request.url), { status: 302 });
}
