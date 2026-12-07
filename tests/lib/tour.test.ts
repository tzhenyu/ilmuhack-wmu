import { describe, it, expect, vi } from "vitest";
import { isGuest, shouldAutoStartTour, markTourDone } from "../../src/lib/tour";

// Node 22+ has localStorage behind --localstorage-file; provide a minimal
// stub since tour.ts only needs get/set. Hoisted above imports is fine:
// tour.ts touches localStorage only inside function bodies at call time.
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

  it("auto-starts only for guests without the per-tour done flag", () => {
    expect(shouldAutoStartTour("test@example.com", "workspace")).toBe(true);
    expect(shouldAutoStartTour("someone@else.com", "workspace")).toBe(false);
    expect(shouldAutoStartTour(undefined, "editor")).toBe(false);
  });

  it("markTourDone persists per tour and suppresses auto-start", () => {
    markTourDone("workspace");
    markTourDone("editor");
    expect(store.get("ilmu.tourDone.workspace")).toBe("1");
    expect(store.get("ilmu.tourDone.editor")).toBe("1");
    expect(shouldAutoStartTour("test@example.com", "workspace")).toBe(false);
    expect(shouldAutoStartTour("test@example.com", "editor")).toBe(false);
  });
});
