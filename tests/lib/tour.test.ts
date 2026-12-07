import { describe, it, expect, vi } from "vitest";
import {
  isGuest,
  shouldAutoStartTour,
  markTourDone, markTourSkipped,
  setTourLeg,
  getTourLeg,
  peekTourLeg,
  clearTourLeg,
} from "../../src/lib/tour";

// Node 22+ has localStorage behind --localstorage-file; provide a minimal
// stub since tour.ts only needs get/set/remove.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
});

describe("tour state", () => {
  it("treats only test@example.com as guest", () => {
    expect(isGuest("test@example.com")).toBe(true);
    expect(isGuest("someone@else.com")).toBe(false);
    expect(isGuest(undefined)).toBe(false);
  });

  it("auto-starts only for guests without the done flag", () => {
    expect(shouldAutoStartTour("test@example.com")).toBe(true);
    expect(shouldAutoStartTour("someone@else.com")).toBe(false);
    expect(shouldAutoStartTour(undefined)).toBe(false);
  });

  it("markTourDone persists versioned flag and suppresses auto-start", () => {
    markTourDone();
    expect(store.get("docex.tourDone.v2")).toBe("1");
    expect(shouldAutoStartTour("test@example.com")).toBe(false);
  });

  it("skip suppresses only for the session, not permanently", () => {
    store.clear();
    clearTourLeg();
    // The skip flag lives in sessionStorage — stub it alongside localStorage.
    const session = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => void session.set(k, v),
      removeItem: (k: string) => void session.delete(k),
    });
    expect(shouldAutoStartTour("test@example.com")).toBe(true);
    markTourSkipped();
    expect(shouldAutoStartTour("test@example.com")).toBe(false);
    session.clear();
    expect(shouldAutoStartTour("test@example.com")).toBe(true); // fresh session
  });

  it("legs round-trip, peek does not consume, get consumes", () => {
    clearTourLeg();
    expect(getTourLeg()).toBeNull();
    setTourLeg("editor1");
    expect(peekTourLeg()).toBe("editor1");
    expect(peekTourLeg()).toBe("editor1"); // still there
    expect(getTourLeg()).toBe("editor1");
    expect(getTourLeg()).toBeNull(); // consumed
    setTourLeg("home2");
    expect(peekTourLeg()).toBe("home2");
    setTourLeg("editor2");
    expect(peekTourLeg()).toBe("editor2");
    clearTourLeg();
    expect(peekTourLeg()).toBeNull();
  });
});
