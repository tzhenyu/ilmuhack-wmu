const GUEST_EMAIL = "test@example.com";

export function isGuest(email: string | undefined): boolean {
  return email === GUEST_EMAIL;
}

// The tour spans three pages (workspace → editor → workspace → editor), so
// progress continues via a localStorage leg flag consumed on read:
//   editor1 — opened a template in the editor (discover fields / save / home)
//   home2   — back in the workspace (folders, company info, create from template)
//   editor2 — created a doc from template (autofill banner + finale)
export type TourLeg = "editor1" | "home2" | "editor2";

const LEG_KEY = "docex.tourLeg";

function isLeg(value: string | null): value is TourLeg {
  return value === "editor1" || value === "home2" || value === "editor2";
}

export function setTourLeg(leg: TourLeg): void {
  try {
    localStorage.setItem(LEG_KEY, leg);
  } catch {}
}

export function getTourLeg(): TourLeg | null {
  try {
    const leg = localStorage.getItem(LEG_KEY);
    localStorage.removeItem(LEG_KEY);
    if (isLeg(leg)) return leg;
  } catch {}
  return null;
}

// Read without consuming — each page consumes only the legs it owns.
export function peekTourLeg(): TourLeg | null {
  try {
    const leg = localStorage.getItem(LEG_KEY);
    if (isLeg(leg)) return leg;
  } catch {}
  return null;
}

export function clearTourLeg(): void {
  try {
    localStorage.removeItem(LEG_KEY);
  } catch {}
}

// Auto-start only for the guest account that hasn't completed or skipped
// the tour this session. Done flag is versioned so stale flags from
// earlier tour revisions are ignored.
export function shouldAutoStartTour(email: string | undefined): boolean {
  if (!isGuest(email)) return false;
  try {
    if (localStorage.getItem("docex.tourDone.v2") === "1") return false;
    if (sessionStorage.getItem("docex.tourSkipped") === "1") return false;
    return true;
  } catch {
    return false;
  }
}

export function markTourDone(): void {
  try {
    localStorage.setItem("docex.tourDone.v2", "1");
  } catch {}
}

// Skipping ends the tour for this browser session only; a fresh visit
// restarts it. Finishing the final step is what marks it done forever.
export function markTourSkipped(): void {
  try {
    sessionStorage.setItem("docex.tourSkipped", "1");
  } catch {}
}
