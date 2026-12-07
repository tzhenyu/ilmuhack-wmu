const GUEST_EMAIL = "test@example.com";
const TOUR_DONE_KEY = "ilmu.tourDone";

export function isGuest(email: string | undefined): boolean {
  return email === GUEST_EMAIL;
}

export function shouldAutoStartTour(email: string | undefined): boolean {
  if (!isGuest(email)) return false;
  try {
    return localStorage.getItem(TOUR_DONE_KEY) !== "1";
  } catch {
    return false;
  }
}

export function markTourDone(): void {
  try {
    localStorage.setItem(TOUR_DONE_KEY, "1");
  } catch {}
}
