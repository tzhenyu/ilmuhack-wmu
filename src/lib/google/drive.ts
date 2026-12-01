import { createClient } from "@/lib/supabase/server";

/**
 * Returns a Google access token with Drive scopes for the signed-in user.
 * Supabase refreshes the underlying Google grant, so this may differ from
 * the session's provider_token on each call.
 */
export async function getGoogleAccessToken(): Promise<string | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getSession();
  const session = data.session;
  if (!session?.provider_token) return null;
  return session.provider_token;
}

/** Simple smoke check that the token actually works against the Drive API. */
export async function verifyDriveAccess(): Promise<{
  connected: boolean;
  error?: string;
}> {
  const token = await getGoogleAccessToken();
  if (!token) return { connected: false, error: "No Google token in session" };

  const res = await fetch("https://www.googleapis.com/drive/v3/about?fields=user", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    return { connected: false, error: `Drive API error: ${res.status}` };
  }
  return { connected: true };
}
