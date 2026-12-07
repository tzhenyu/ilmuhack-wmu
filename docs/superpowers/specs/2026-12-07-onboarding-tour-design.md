# Onboarding Spotlight Tour — Design

Date: 2026-12-07

## Intent

New users of ILMU Workspace (specifically **guest accounts**) get an interactive,
spotlighted tour of the full happy path so they can self-learn the app without
documentation.

## Goals

- Tour runs the full happy path: upload → folders → file preview → Company Info
  extract → chat.
- Spotlight-style: page is dimmed, the active UI element is highlighted, popover
  explains it, Next / Back / Skip controls.
- Shows only for guest accounts (the shared `test@example.com` login).
- Skippable at any step.

## Non-goals

- No tour for real signed-in users.
- No persistent Help center / docs page (separate future feature).
- No backend changes.

## Constraints

- Guest sign-in is a **shared** Supabase account, so "tour seen" cannot be
  stored on the user row — every guest would share it. Use **localStorage**
  (`ilmu.tourDone = "1"`): once per browser. Real users never trigger it
  because they are not guests.
- Some tour targets (Company Info panel, chat) only exist after a file is
  open. Steps for those must wait for their element to appear.

## Approaches considered

1. **driver.js (~10KB)** — ready-made spotlight overlay, popovers, navigation,
   scroll-into-view. We supply steps + selectors. *Chosen:* tour value is copy
   and targeting, not overlay plumbing; ~1 day.
2. Hand-rolled with Base UI + SVG cutout overlay — full style control but
   scroll/resize repositioning is fiddly; ~2–3 days. Rejected.

## Design

- Dependency: `driver.js`.
- Trigger: after guest sign-in redirect to `/`, if
  `localStorage["ilmu.tourDone"]` is unset and the session user is the guest
  account, auto-start the tour.
- Skip / finishing any path writes `ilmu.tourDone = "1"`.
- Steps (selectors to be confirmed against DOM):
  1. Toolbar: upload button
  2. Folders panel: create / open folder
  3. File list: open a file (preview)
  4. Company Info panel: Extract
  5. Chat panel: ask about the doc
- "Wait for element" step logic so panel-dependent steps work.
- Tour copy: Claude drafts; user reviews.
- Re-run: expose a "Take the tour" entry point (e.g. in the header menu) so the
  tour is replayable, handy for testing.

## Left to the builder

- Exact selectors and copy per step.
- Guest-user check implementation (compare session email to `test@example.com`
  or a constant).
- Panel-visible timing for steps 4–5.
