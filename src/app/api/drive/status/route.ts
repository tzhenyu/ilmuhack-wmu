import { NextResponse } from "next/server";
import { getDriveConnectionStatus } from "@/lib/google/drive";

/**
 * GET — Drive connection status for the signed-in user: whether the account
 * is linked to Google and whether the Drive token currently works. The
 * import UI uses this to offer a reconnect flow instead of a dead-end error.
 */
export async function GET() {
  const status = await getDriveConnectionStatus();
  return NextResponse.json(status);
}
