# Selection → Field popup + merged Template fields panel

Date: 2026-12-06
Status: approved (approach A)

## Intent

Make manual field creation intuitive: the user highlights text in the
document canvas and a floating popup appears near the selection with
"Make a field" — clicking it lets them name the field inline; the field
then appears in the Template fields panel. The Automatic/Custom tab split
in the sidebar is removed; one merged list holds every field (AI-discovered
and manual) with full CRUD.

## Goals

- Highlight text → floating popup near the selection (Google-Docs style)
- Popup: name input (auto-snake_cased into a tag) + optional profile-key
  link chip (powers autofill) + Create
- New field appears immediately in the Template fields list
- One panel, no tabs: all fields listed, each with value input, delete,
  profile suggestion chip (existing behaviors preserved)
- AI "Discover fields" stays in the panel as a button

## Non-goals

- No renaming of existing tags (delete + recreate covers it)
- No custom-fields DB change: the user-defined "custom fields" DB table and
  its global CRUD stay as-is; the merged panel lists document content
  controls (the custom tab's global fields are dropped from this panel)

## Approach (A — floating popup)

- Listen for `selectionchange` on the editor container. Non-empty selection
  → compute `getRangeAt(0).getBoundingClientRect()` → render a fixed-position
  popover below the selection (flip above when near viewport bottom).
- Popup contains: text input (name), optional "link to profile field"
  select (PROFILE_KEYS), Create button.
- Create: snake_case the name into a tag, `doc.selection.current()` →
  `create.contentControl({kind:"inline", controlType:"text", tag, alias, at})`,
  refresh fields, dismiss popup.
- Guard: selection inside an existing content control → Create still works
  (nested) — Superdoc handles it; failure shows the existing fieldNotice.
- Dismiss on: click outside, empty selection, Escape, scroll (reposition).

## Sidebar (merged panel)

- Remove Automatic/Custom tab buttons and the custom-fields CRUD block from
  this panel.
- Keep: Discover fields button, fields list (value input, delete, auto-filled
  badge, suggestion chip), "no fields" hint updated to describe the popup.
- The old "Profile field select + Make field from selection" button pair is
  replaced by the popup.
- Custom-fields DB features (add global field, insert into document) are no
  longer reachable from this panel; the API and other consumers are untouched.

## Constraints

- All work in `drive-editor.tsx` (+ its CSS if needed); no new dependencies.
- Follows the existing pattern: inline content controls, refreshFields,
  markDirty/autosave.

## Left to the builder

- Exact popup styling (consistent with existing shadcn tokens).
- selectionchange debounce (aim for <100ms added latency).
- Edge cases: selection spanning paragraphs (still one field), selection in
  preview-only areas (popup suppressed when selection is outside the editor
  container).
