import { createClient } from "@/lib/supabase/server";
import { readDriveGrant, refreshDriveGrant, type DriveGrant } from "@/lib/google/drive-token";

/** Use the Google grant belonging to the verified Supabase user, not merely an unverified cookie. */
export async function getGoogleAccessToken(): Promise<string | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const stored = await readDriveGrant(user.id);
  if (stored && stored.expiresAt > Date.now()) return stored.accessToken;
  const { data } = await supabase.auth.getSession();
  const session = data.session;
  if (session?.user.id !== user.id) return null;
  if (stored?.refreshToken || session.provider_refresh_token) {
    const grant: DriveGrant = stored ?? { uid: user.id, accessToken: session.provider_token ?? "", refreshToken: session.provider_refresh_token ?? undefined, expiresAt: 0 };
    const refreshed = await refreshDriveGrant(grant);
    if (refreshed) return refreshed.accessToken;
  }
  // Backwards-compatible fallback for deployments without token persistence.
  return session.provider_token ?? null;
}

export async function getDriveConnectionStatus(): Promise<{
  googleLinked: boolean;
  driveConnected: boolean;
  error?: string;
}> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const googleLinked = !!user?.identities?.some(identity => identity.provider === "google");
  if (!user) return { googleLinked: false, driveConnected: false, error: "Sign in to your workspace first." };
  const token = await getGoogleAccessToken();
  if (!token) return { googleLinked, driveConnected: false, error: googleLinked ? "Google Drive access has expired. Reconnect Google Drive to restore it." : "Connect your Google account to browse and import your Drive documents." };
  try {
    const res = await fetch("https://www.googleapis.com/drive/v3/about?fields=user", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!res.ok) return { googleLinked, driveConnected: false, error: `Google Drive could not authorize the request (${res.status}). Reconnect Google Drive and grant access.` };
    return { googleLinked, driveConnected: true };
  } catch { return { googleLinked, driveConnected: false, error: "Unable to reach Google Drive. Check your connection and retry." }; }
}

export async function verifyDriveAccess(): Promise<{ connected: boolean; error?: string }> {
  const status = await getDriveConnectionStatus();
  return { connected: status.driveConnected, error: status.error };
}
