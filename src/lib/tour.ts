const GUEST_EMAIL = "test@example.com";

export function isGuest(email: string | undefined): boolean {
  return email === GUEST_EMAIL;
}

// Per-tour done flags: `ilmu.tourDone.workspace` / `ilmu.tourDone.editor`.
export function shouldAutoStartTour(
  email: string | undefined,
  tour: "workspace" | "editor",
): boolean {
  if (!isGuest(email)) return false;
  try {
    return localStorage.getItem(`ilmu.tourDone.${tour}`) !== "1";
  } catch {
    return false;
  }
}

export function markTourDone(tour: "workspace" | "editor"): void {
  try {
    localStorage.setItem(`ilmu.tourDone.${tour}`, "1");
  } catch {}
}
