import { describe, it, expect, beforeAll, vi } from "vitest";

// Node 22+ has localStorage behind --localstorage-file; provide a minimal
// stub since tour.ts only needs get/set.
const store = new Map<string, string>();
const localStorageStub: Storage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, v),
  removeItem: (k) => void store.delete(k),
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

beforeAll(() => {
  vi.stubGlobal("localStorage", localStorageStub);
});

import { isGuest, shouldAutoStartTour, markTourDone } from "../../src/lib/tour";

describe("tour state", () => {
  it("treats only test@example.com as guest", () => {
    expect(isGuest("test@example.com")).toBe(true);
    expect(isGuest("someone@else.com")).toBe(false);
    expect(isGuest(undefined)).toBe(false);
  });

  it("auto-starts only for guests without the done flag", () => {
    expect(shouldAutoStartTour("test@example.com")).toBe(true);
    expect(shouldAutoStartTour("someone@else.com")).toBe(false);
  });

  it("markTourDone persists and suppresses auto-start", () => {
    markTourDone();
    expect(localStorage.getItem("ilmu.tourDone")).toBe("1");
    expect(shouldAutoStartTour("test@example.com")).toBe(false);
  });
});
