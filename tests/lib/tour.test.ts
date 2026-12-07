import { describe, it, expect, vi } from "vitest";
import {
  isGuest,
  shouldAutoStartTour,
  markTourDone,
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

  it("markTourDone persists one flag and suppresses auto-start", () => {
    markTourDone();
    expect(store.get("docex.tourDone")).toBe("1");
    expect(shouldAutoStartTour("test@example.com")).toBe(false);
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
