import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { cookies } from "next/headers";

// Optional encrypted, HTTP-only persistence for Google's provider grant.
// Supabase session refreshes do not refresh Google provider credentials.
const COOKIE = "docex-drive-grant";
const MAX_AGE = 30 * 24 * 60 * 60;
export type DriveGrant = { uid: string; accessToken: string; refreshToken?: string; expiresAt: number };

function key() {
  const value = process.env.GOOGLE_DRIVE_TOKEN_KEY;
  if (!value) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.length === 32 ? decoded : null;
}

export function sealDriveGrant(grant: DriveGrant, secret: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(grant), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

export function unsealDriveGrant(value: string, secret: Buffer): DriveGrant | null {
  try {
    const payload = Buffer.from(value, "base64url");
    if (payload.length <= 28) return null;
    const decipher = createDecipheriv("aes-256-gcm", secret, payload.subarray(0,12));
    decipher.setAuthTag(payload.subarray(12,28));
    const grant = JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8")) as DriveGrant;
    if (typeof grant.uid !== "string" || typeof grant.accessToken !== "string" || !Number.isFinite(grant.expiresAt) || (grant.refreshToken !== undefined && typeof grant.refreshToken !== "string")) return null;
    return grant;
  } catch { return null; }
}

export async function readDriveGrant(uid: string): Promise<DriveGrant | null> {
  const secret = key();
  if (!secret) return null;
  const value = (await cookies()).get(COOKIE)?.value;
  const grant = value ? unsealDriveGrant(value, secret) : null;
  return grant?.uid === uid ? grant : null;
}

export async function saveDriveGrant(grant: DriveGrant) {
  const secret = key();
  if (!secret) return;
  const value = sealDriveGrant(grant, secret);
  // Avoid exceeding browser cookie limits. Never log a token.
  if (value.length > 3500) return;
  (await cookies()).set(COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function clearDriveGrant() {
  (await cookies()).delete(COOKIE);
}

export async function refreshDriveGrant(grant: DriveGrant): Promise<DriveGrant | null> {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  if (!grant.refreshToken || !clientId || !clientSecret) return null;
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: grant.refreshToken, grant_type: "refresh_token" }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data.access_token !== "string" || !Number.isFinite(Number(data.expires_in))) return null;
    const updated: DriveGrant = { uid: grant.uid, accessToken: data.access_token, refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : grant.refreshToken, expiresAt: Date.now() + Math.max(0, Number(data.expires_in) - 60) * 1000 };
    await saveDriveGrant(updated);
    return updated;
  } catch { return null; }
}
