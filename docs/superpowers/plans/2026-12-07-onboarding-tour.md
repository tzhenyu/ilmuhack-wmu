# Onboarding Spotlight Tour Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A skippable spotlight tour of the full happy path that auto-starts once per browser for guest accounts only.

**Architecture:** One client component (`OnboardingTour`) mounts in the authenticated workspace, checks guest + localStorage flag, and drives `driver.js` through a step array targeting existing workspace UI. Panel-dependent steps wait for their element via driver.js's async element lookup.

**Tech Stack:** Next.js 16, React 19, driver.js, Tailwind 4, localStorage.

**Spec:** `docs/superpowers/specs/2026-12-07-onboarding-tour-design.md`

## Global Constraints

- Guest account email constant: `test@example.com` (matches `login-form.tsx:65`).
- localStorage key: `ilmu.tourDone`, value `"1"` when written.
- No backend changes. Real (non-guest) sessions never trigger the tour.
- Tour must be skippable at every step (driver.js `allowClose`).

## Review Focus

- Non-guest user never sees the auto tour — the email gate must run before localStorage check; a real user who clears storage must not get the tour. (Pinned by unit test in Task 1.)
- Tour must not re-open after skip even on route re-mount. (Pinned by test in Task 1.)
- Panel-dependent steps (Company Info, chat) whose elements don't exist yet must not crash or hang the tour. (Manual check in Task 3, step for waiting logic.)
- Tour popover must be legible in dark mode. (Manual check, Task 3.)

---

### Task 1: Tour state helper

**Files:**
- Create: `src/lib/tour.ts`
- Test: `tests/lib/tour.test.ts`

**Interfaces:**
- Produces: `isGuest(email: string | undefined): boolean`; `shouldAutoStartTour(email: string | undefined): boolean`; `markTourDone(): void` (writes localStorage `ilmu.tourDone = "1"`).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { isGuest, shouldAutoStartTour, markTourDone } from "@/lib/tour";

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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/lib/tour.test.ts`
Expected: FAIL — module `@/lib/tour` not found.

- [ ] **Step 3: Implement `src/lib/tour.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/lib/tour.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/tour.ts tests/lib/tour.test.ts
git commit -m "feat: tour state helper for guest onboarding"
```

### Task 2: Install driver.js

**Files:**
- Modify: `package.json` (via npm)

- [ ] **Step 1: Install**

```bash
npm install driver.js
```

- [ ] **Step 2: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: add driver.js dependency"
```

### Task 3: OnboardingTour component

**Files:**
- Create: `src/components/onboarding-tour.tsx`
- Modify: `src/components/workspace-shell.tsx` (render the component once, near the root of its returned tree)

**Interfaces:**
- Consumes: `shouldAutoStartTour`, `markTourDone`, `isGuest` from `@/lib/tour`; browser Supabase client from `@/lib/supabase/browser` (to fetch `user.email`); `driver()` from `driver.js`.
- Produces: `<OnboardingTour replaySignal?: unknown />` — mounts invisibly; auto-starts the tour when `shouldAutoStartTour(email)` is true. Also exported: `startOnboardingTour(): void` (starts the tour regardless of flags; used by the replay entry point) and `TOUR_DONE_KEY` consumers via lib only.

- [ ] **Step 1: Implement `src/components/onboarding-tour.tsx`**

Behavior contract:
- On mount: get Supabase session email; if `shouldAutoStartTour(email)`, call `startOnboardingTour()`.
- `startOnboardingTour()` builds a `driver()` config with `allowClose: true`, `nextBtnText: "Next"`, `prevBtnText: "Back"`, `doneBtnText: "Got it"`, and steps in this order (selectors are the implementer's call after inspecting the DOM; keep the targets named in the spec):
  1. Upload button in the toolbar — copy: "Upload your documents here. ILMU reads PDFs, Word files and more."
  2. Folders panel / new-folder control — copy: "Organize files into folders. Create one with New Folder."
  3. File list item — copy: "Click a file to preview it."
  4. Company Info panel (may not exist yet — use driver.js async element support or a short polling retry; skip the step gracefully if the panel can't appear) — copy: "Open a file, then Extract to pull company info automatically."
  5. Chat panel — copy: "Ask ILMU questions about your documents."
- `onDestroyed` callback calls `markTourDone()`.
- Export `startOnboardingTour` and render nothing to the DOM (`return null`).

- [ ] **Step 2: Wire into workspace**

In `src/components/workspace-shell.tsx`, import `OnboardingTour` and render `<OnboardingTour />` once at the top of the shell's JSX.

- [ ] **Step 3: Manual verification**

Run: `npm run dev`, sign in via "Continue as guest".
Expected: tour starts on workspace load; Next/Back/Skip all work; Skip persists across reload (no restart); each spotlighted element exists.

- [ ] **Step 4: Commit**

```bash
git add src/components/onboarding-tour.tsx src/components/workspace-shell.tsx
git commit -m "feat: guest onboarding spotlight tour"
```

### Task 4: Replay entry point

**Files:**
- Modify: `src/components/workspace-shell.tsx` (header menu item — reuse existing `MenuDropdownButton`/`MenuItem` in `three-dot-menu` or shell menu, whichever holds Settings)
- Modify: `src/components/onboarding-tour.tsx` (expose replay via prop `replaySignal` or a module-level function import)

- [ ] **Step 1: Add menu item**

Add a "Take the tour" menu item that calls `startOnboardingTour()` (imported from `@/components/onboarding-tour`). Only show it for guests (`isGuest(email)` from the shell's session); real users don't need it.

- [ ] **Step 2: Manual verification**

Run: `npm run dev`, as guest, skip the tour, then click menu → Take the tour.
Expected: tour restarts; after finishing, flag stays `"1"`.

- [ ] **Step 3: Commit**

```bash
git add src/components/workspace-shell.tsx src/components/onboarding-tour.tsx
git commit -m "feat: replayable onboarding tour menu entry"
```
