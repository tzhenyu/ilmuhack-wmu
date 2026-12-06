# Selection-popup field creation + merged Template fields panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Highlight text in the document canvas → floating "Make a field" popup → name it → field appears in a single merged Template fields panel (no Automatic/Custom tabs).

**Architecture:** All UI lives in `drive-editor.tsx`. A document-level `selectionchange` listener positions a fixed-position popover anchored to the selection rect; field creation reuses the proven `doc.selection.current()` → `doc.create.contentControl` path from `handleMakeField`. The sidebar drops the tab state machine and the custom-fields CRUD block.

**Tech Stack:** React 19, Superdoc document API, shadcn/ui (Button, Input, Select), Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-12-06-selection-field-popup-design.md`

## Global Constraints

- No new dependencies; shadcn/Tailwind tokens for popup styling.
- No changes to `/api/custom-fields` routes or DB.
- Tag rule: `snakeCase(name)` = trim, lowercase, `\s+`/`-` → `_`, strip non `[a-z0-9_]`, max 40 chars; valid iff `/^[a-z][a-z0-9_]*$/` (same rule as the discovery route).
- Preserve: Discover fields, fill, delete, auto-filled badge, suggestion chip, autosave (`markDirty`), `customFields` fetch (still feeds `suggestionFor`).

## Review Focus

1. Selection inside an existing content control → Create must still work (Superdoc nests); failure surfaces via `fieldNotice`, never silent.
2. Selection outside the editor container, or a click/selection inside the popup itself → popup suppressed / not re-triggered (track popup element via `popupRef`).
3. Collapsed/empty selection → popup hidden immediately on every `selectionchange`.
4. Selection near viewport bottom (<120px below) → popup flips above the selection; never off-screen.
5. Invalid name (`"123"`, `""`, `"---"`) → inline error, no control created, popup stays open.

---

### Task 1: `snakeCase`/`isValidFieldTag` helpers

**Files:**
- Modify: `src/components/drive-editor.tsx` (module scope, after `PROFILE_KEYS`)

**Interfaces:**
- Produces: `snakeCase(name: string): string`, `isValidFieldTag(tag: string): boolean` — used by Task 2's `handlePopupCreate`.

- [ ] **Step 1: Write the helpers**

```ts
export function snakeCase(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 40);
}
export function isValidFieldTag(tag: string): boolean {
  return /^[a-z][a-z0-9_]*$/.test(tag);
}
```

- [ ] **Step 2: Typecheck**

Run: `npx tsc --noEmit` → no errors.

- [ ] **Step 3: Commit**

```bash
git add src/components/drive-editor.tsx && git commit -m "feat: field-name snakeCase helpers for manual field creation"
```

### Task 2: Selection popup (state, effect, JSX, create handler)

**Files:**
- Modify: `src/components/drive-editor.tsx`

**Interfaces:**
- Consumes: `containerRef`, `superdocRef`, `refreshFields`, `markDirty`, `fieldBusy`/`setFieldBusy`, `setFieldNotice`, `PROFILE_KEYS`, `profile` + `profileValue(profile, key)` (existing helper), `linkedValuesRef`, Task 1 helpers.
- Produces: state `popup: { x: number; y: number; above: boolean } | null`, `popupName: string`, `popupProfileKey: string`; handler `handlePopupCreate(): Promise<void>`; JSX block rendered after the aside.

- [ ] **Step 1: Add state + `popupRef`**

In the component next to the other field state:

```ts
const popupRef = useRef<HTMLDivElement | null>(null);
const [popup, setPopup] = useState<{ x: number; y: number; above: boolean } | null>(null);
const [popupName, setPopupName] = useState("");
const [popupProfileKey, setPopupProfileKey] = useState("");
const popupSelTextRef = useRef<string>(""); // selection text the popup was opened for
```

- [ ] **Step 2: Add the selectionchange effect**

```ts
useEffect(() => {
  if (status !== "ready") return;
  const onSelectionChange = () => {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    // A selection made inside the popup itself must not re-trigger/tear down the popup.
    if (node && popupRef.current?.contains(node)) return;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { setPopup(null); return; }
    const range = sel.getRangeAt(0);
    const container = containerRef.current;
    if (!container || !container.contains(range.commonAncestorContainer)) { setPopup(null); return; }
    const text = sel.toString();
    if (text === popupSelTextRef.current && popupRef.current) return; // same selection; keep popup + typed name
    popupSelTextRef.current = text;
    const rect = range.getBoundingClientRect();
    const above = window.innerHeight - rect.bottom < 120;
    setPopup({
      x: rect.left + rect.width / 2,
      y: above ? rect.top - 104 : rect.bottom + 8,
      above,
    });
    setPopupName("");
    setPopupProfileKey("");
  };
  const onMouseDown = (e: MouseEvent) => {
    const t = e.target as Node | null;
    if (t && !popupRef.current?.contains(t) && !containerRef.current?.contains(t)) setPopup(null);
  };
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("mousedown", onMouseDown);
  return () => {
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("mousedown", onMouseDown);
  };
}, [status]);
```

- [ ] **Step 3: Add `handlePopupCreate`**

```ts
async function handlePopupCreate() {
  const doc = superdocRef.current?.activeEditor?.doc;
  if (!doc || fieldBusy || !popup) return;
  const tag = snakeCase(popupName);
  if (!isValidFieldTag(tag)) {
    setFieldNotice(`"${popupName.trim()}" can't be a field name — use letters and numbers.`);
    return; // popup stays open
  }
  setFieldBusy(true); setFieldNotice(null);
  try {
    const selection = await doc.selection.current();
    const target = selection?.selectionTarget ?? null;
    if (!target) { setFieldNotice("Select the text first."); setPopup(null); return; }
    const receipt = await doc.create.contentControl({ kind: "inline", controlType: "text", tag, alias: popupName.trim(), at: target });
    if (receipt && receipt.success === false) { setFieldNotice("This selection can't become a field (try plain text)."); return; }
    if (popupProfileKey && profile) {
      const v = profileValue(profile, popupProfileKey);
      if (v) linkedValuesRef.current.set(tag, v);
    }
    setPopup(null);
    popupSelTextRef.current = "";
    await refreshFields();
    markDirty();
  } catch (err) {
    setFieldNotice(err instanceof Error ? err.message : "Could not create the field.");
  } finally { setFieldBusy(false); }
}
```

- [ ] **Step 4: Render the popup — insert after the closing `</aside>`, before the final wrapper close**

```tsx
{popup && (
  <div
    ref={popupRef}
    className="fixed z-50 flex w-64 flex-col gap-1.5 rounded-xl border bg-background p-2 shadow-lg"
    style={{ left: popup.x, top: popup.y, transform: "translateX(-50%)" }}
  >
    <Input
      autoFocus
      value={popupName}
      onChange={(e) => setPopupName(e.target.value)}
      placeholder="Field name (e.g. Tax No)"
      className="h-7 text-xs"
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); void handlePopupCreate(); }
        if (e.key === "Escape") setPopup(null);
      }}
    />
    <Select value={popupProfileKey} onValueChange={setPopupProfileKey}>
      <SelectTrigger className="h-7 w-full text-xs"><SelectValue placeholder="Link to profile field (optional)" /></SelectTrigger>
      <SelectContent>
        {PROFILE_KEYS.map((k) => (<SelectItem key={k} value={k} className="text-xs">{k}</SelectItem>))}
      </SelectContent>
    </Select>
    <div className="flex justify-end gap-1">
      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setPopup(null)}>Cancel</Button>
      <Button size="sm" className="h-7 rounded-full text-xs" disabled={!popupName.trim() || fieldBusy} onClick={() => void handlePopupCreate()}>
        {fieldBusy ? "Creating…" : "Create field"}
      </Button>
    </div>
  </div>
)}
```

- [ ] **Step 5: Typecheck + manual check**

Run: `npx tsc --noEmit`. Dev server: highlight text → popup appears; create "Tax No" → pill + panel row.

- [ ] **Step 6: Commit**

```bash
git add src/components/drive-editor.tsx && git commit -m "feat: highlight text → floating Make-a-field popup with name + optional profile link"
```

### Task 3: Merge tabs into one panel

**Files:**
- Modify: `src/components/drive-editor.tsx`

**Interfaces:**
- Consumes: Task 2 popup (replaces the "Profile field" Select + "Make field from selection" button).
- Produces: single panel — no `tab` state, no custom-fields CRUD JSX; `customFields` state + fetch effect kept (feeds `suggestionFor`).

- [ ] **Step 1: Remove the tab UI and conditional**

Delete the tab-button row (the `<div className="flex gap-1 rounded-full bg-muted p-0.5">…` block) and the `{tab === "auto" ? (<>` / `) : (custom block)}` wrapper — keep the former auto content unindented; delete the entire custom-tab JSX (add-field form + list). Delete the `tab`/`setTab` state. Delete handlers left with zero references after JSX removal (`handleAddCustomField`, `handleDeleteCustomField`, `handleUpdateCustomField`, `handleUseCustomField` — verify each with grep before deleting). KEEP: `customFields`, `customFieldsLoading`, the fetch effect, `suggestionFor`'s custom fallback.

- [ ] **Step 2: Remove the replaced controls**

Delete the "Profile field" `<Select>` and the "Make field from selection" `<Button>` (and `profileKey`/`setProfileKey` state + `handleMakeField` if now unreferenced — grep first). Update the empty-state hint to: "Highlight text in the document to make a field, or use Discover fields."

- [ ] **Step 3: Typecheck + verify**

Run: `npx tsc --noEmit`. Grep confirms no references to `setTab`, `tab ===`, deleted handlers.

- [ ] **Step 4: Commit**

```bash
git add src/components/drive-editor.tsx && git commit -m "refactor: merge Automatic/Custom tabs into one Template fields panel; popup replaces make-field-from-selection"
```

### Task 4: Manual verification pass

- [ ] Dev server: highlight → popup below selection; near viewport bottom → above; Escape/outside-click dismisses
- [ ] Create with valid name → pill + panel row; invalid name → notice, popup stays
- [ ] Link chip → suggestion chip shows in panel; Discover fields / fill / delete / badge / autosave all still work
- [ ] Fix anything found, then: `git add -A && git commit -m "fix: selection popup verification fixes"` (only if fixes were needed)
