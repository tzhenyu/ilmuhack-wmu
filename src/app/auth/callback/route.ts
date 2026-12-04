import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { readDriveGrant, saveDriveGrant } from "@/lib/google/drive-token";

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const requestedNext = searchParams.get("next");
  const next = requestedNext === "/?import=drive" ? requestedNext : "/";

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const session = data.session;
      if (session?.provider_token) {
        const previous = await readDriveGrant(session.user.id);
        // Google normally issues an access token for one hour; refresh early.
        await saveDriveGrant({ uid: session.user.id, accessToken: session.provider_token, refreshToken: session.provider_refresh_token ?? previous?.refreshToken, expiresAt: Date.now() + 50 * 60 * 1000 });
      }
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth`);
}
