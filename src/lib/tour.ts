const GUEST_EMAIL = "test@example.com";

export function isGuest(email: string | undefined): boolean {
  return email === GUEST_EMAIL;
}

// Per-tour done flags: `docex.tourDone.workspace` / `docex.tourDone.editor`.
export function shouldAutoStartTour(
  email: string | undefined,
  tour: "workspace" | "editor",
): boolean {
  if (!isGuest(email)) return false;
  try {
    return localStorage.getItem(`docex.tourDone.${tour}`) !== "1";
  } catch {
    return false;
  }
}

export function markTourDone(tour: "workspace" | "editor"): void {
  try {
    localStorage.setItem(`docex.tourDone.${tour}`, "1");
  } catch {}
}
