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

/**
 * Full connection status for the Drive import UI. Distinguishes "signed in
 * without Google" (needs OAuth reconnect) from "Google linked but the token
 * no longer works" (needs re-consent) from a healthy connection.
 */
export async function getDriveConnectionStatus(): Promise<{
  googleLinked: boolean;
  driveConnected: boolean;
  error?: string;
}> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getSession();
  const session = data.session;
  const identities = session?.user?.identities ?? [];
  const googleLinked = identities.some((i) => i.provider === "google");
  if (!googleLinked) {
    return {
      googleLinked: false,
      driveConnected: false,
      error:
        "Your account is not linked to Google. Reconnect Google Drive to import your files.",
    };
  }
  if (!session?.provider_token) {
    return {
      googleLinked: true,
      driveConnected: false,
      error:
        "Google Drive access has expired. Reconnect Google Drive to restore it.",
    };
  }
  const res = await fetch(
    "https://www.googleapis.com/drive/v3/about?fields=user",
    { headers: { Authorization: `Bearer ${session.provider_token}` } },
  );
  if (!res.ok) {
    return {
      googleLinked: true,
      driveConnected: false,
      error: `Google Drive returned an error (${res.status}). Your access may have been revoked — reconnect Google Drive.`,
    };
  }
  return { googleLinked: true, driveConnected: true };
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
