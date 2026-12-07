# Chatbot document creation via tool calling — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The workspace chatbot finds a template and folder, proposes a filled document, and creates it after the user confirms.

**Architecture:** Read-only AI SDK tools in the chat route let the model list Supabase folders/templates and template fields. The model emits a proposal as a chat message part, rendered as a card with Confirm/Edit. Confirm calls the existing `createFromTemplate` API, stores the proposed field values in sessionStorage keyed by the new doc path, and routes to the editor — where an existing one-pass autofill now consumes the proposed values first.

**Tech Stack:** AI SDK v7 (`streamText`, `tool`), Next.js route handlers, Supabase Storage, Superdoc content controls, existing `chat-demo.tsx` / `drive-editor.tsx`.

**Spec:** `docs/superpowers/specs/2026-12-07-chatbot-doc-creation-design.md`

## Global Constraints

- Model is `ilmuModels.mini` from `src/lib/ai/provider.ts`.
- The model must have NO write tools — only `listFolders`, `listTemplates`, `getTemplateFields`.
- Templates live in the Supabase `documents` bucket under `template/` (`TEMPLATE_FOLDER`); documents are created via `POST /api/supabase-files` action `createFromTemplate` (`src/app/api/supabase-files/route.ts:282`).
- Field discovery reuses `POST /api/templates/discover-fields` (returns `{ tag, alias, patterns, profileValue }[]`).
- All Supabase paths are uid-scoped server-side (`makeScope`); client passes relative paths.
- Editor fill goes through Superdoc `doc.contentControls.selectByTag` / `replaceContent` (`fillTagControls`, `drive-editor.tsx:865`).

## Review Focus

- Model picks a folder/template id it invented → confirm request fails clearly, not silently creating in root. Test: Task 3 asserts 404/400 for unknown ids.
- Template fields differ from the model's proposed keys → editor must fill only tags that exist and skip unknown tags without crashing. Test: Task 5 fills unknown tag, expects no throw and other fields still filled.
- User edits values on the card → edited values, not the model's originals, land in the document. Test: Task 4 renders editable inputs, Task 5 consumes edited values.
- Not signed in / Drive-less session → chat tools return a friendly error message part, not a stack trace. Test: Task 2 tool returns error string; Task 6 card confirms.
- Same doc path already exists → `createFromTemplate` 409 surfaces in chat as a retryable error. Test: Task 3 asserts 409 mapping.

---

### Task 1: Chat tools (read-only) in the chat route

**Files:**
- Modify: `src/app/api/chat/route.ts`
- Create: `src/lib/chat-tools.ts`
- Test: `src/lib/chat-tools.test.ts`

**Interfaces:**
- Produces: `listWorkspaceFolders(): Promise<{ name: string; path: string }[]>` and `listWorkspaceTemplates(): Promise<{ name: string; path: string }[]>` — Supabase Storage `documents` bucket listing; folders via root listing incl. `template/` children, templates = `template/*.docx`. `templateFields(templatePath: string): Promise<{ tag: string; alias: string; profileValue: string | null }[]>` — calls the discover-fields logic (direct call or internal fetch to `/api/templates/discover-fields`).
- Consumes: `createClient()` from `@/lib/supabase/server`, `ilmuModels` from `@/lib/ai/provider`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/chat-tools.test.ts
import { describe, it, expect, vi } from "vitest";

const listMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    storage: { from: () => ({ list: listMock }) },
  }),
}));

import { listWorkspaceFolders, listWorkspaceTemplates } from "./chat-tools";

describe("chat tools", () => {
  it("lists folders and templates from the documents bucket", async () => {
    listMock.mockImplementation(async (prefix: string) =>
      prefix === "u1/"
        ? [{ name: "Contoh Jaya" }, { name: "template" }]
        : [{ name: "residential_change.docx" }],
    );
    const folders = await listWorkspaceFolders();
    const templates = await listWorkspaceTemplates();
    expect(folders).toEqual([{ name: "Contoh Jaya", path: "Contoh Jaya" }]);
    expect(templates).toEqual([
      { name: "residential_change.docx", path: "template/residential_change.docx" },
    ]);
  });

  it("throws a friendly error when not signed in", async () => {
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    const { listWorkspaceFolders: fresh } = await import("./chat-tools");
    await expect(fresh()).rejects.toThrow(/sign in/i);
    vi.doUnmock("@/lib/supabase/server");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/chat-tools.test.ts`
Expected: FAIL — `chat-tools` module does not exist.

- [ ] **Step 3: Implement `src/lib/chat-tools.ts`**

`listWorkspaceFolders`: storage.list of `documents` bucket at `${uid}/`; filter out `.placeholder` and `TEMPLATE_FOLDER = "template"`, keep folder-like entries as `{ name, path }`. `listWorkspaceTemplates`: same, include the `template/` subfolder's `.docx` entries as `{ name, path: "template/<name>" }`. `templateFields`: fetch `POST /api/templates/discover-fields` with `{ id: templatePath }` (same-origin, cookie-carried) and return `fields.map(f => ({ tag: f.tag, alias: f.alias, profileValue: f.profileValue }))`. All throw `Error("Sign in to use the chat tools.")` when no user.

- [ ] **Step 4: Wire tools into the chat route**

In `src/app/api/chat/route.ts`, add AI SDK `tools` to `streamText` using `tool()` with `zod` schemas:

- `listFolders` (no input) → `listWorkspaceFolders()`
- `listTemplates` (no input) → `listWorkspaceTemplates()`
- `getTemplateFields` (input: `templatePath` string) → `templateFields(templatePath)`

Each `execute` wraps the call in try/catch and returns `{ error: message }` instead of throwing. Extend the system prompt: "You can search the user's workspace folders and templates with the provided tools. When the user asks to create a document: find the folder, pick the template, fetch its fields, map the user's stated values (and stored profileValue where it matches a field) onto tags, then output one message part of type 'proposal' with { templatePath, folderPath, docName, fieldValues: {tag: value}, unresolved: [tags you could not map] }. Never claim to have created anything."

- [ ] **Step 5: Run tests and chat route lint**

Run: `npx vitest run src/lib/chat-tools.test.ts && npx eslint src/app/api/chat/route.ts src/lib/chat-tools.ts`
Expected: tests PASS, no lint errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/chat-tools.ts src/lib/chat-tools.test.ts src/app/api/chat/route.ts
git commit -m "feat: read-only workspace tools for the chatbot"
```

---

### Task 2: Proposal card in chat UI

**Files:**
- Create: `src/components/proposal-card.tsx`
- Modify: `src/components/chat-demo.tsx`

**Interfaces:**
- Consumes: message `parts` from `useChat()` (AI SDK v7 data parts).
- Produces: `ProposalCard({ part, onConfirm }: { part: ProposalData; onConfirm: (proposal: ProposalData) => Promise<void> })` where `ProposalData = { templatePath: string; folderPath: string; docName: string; fieldValues: Record<string, string>; unresolved: string[] }`.

- [ ] **Step 1: Implement `src/components/proposal-card.tsx`**

Renders: target folder + template names, doc name input (default `docName`), one text input per entry of `fieldValues` (editable, keyed by tag, labelled by `alias` if present — the model must include alias in `fieldValues` values context; keep the tag as the key), and `unresolved` tags listed as "will be left blank". A Confirm button calls `onConfirm` with the current edited state; a disabled state while confirming.

- [ ] **Step 2: Render the card from chat messages**

In `chat-demo.tsx`, when a message part has `type === "data-proposal"` (AI SDK data part naming), render `ProposalCard`. `onConfirm` does:

```ts
const res = await fetch("/api/chat/create-document", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(proposal),
});
const data = await res.json();
if (res.ok) {
  sessionStorage.setItem(`chat-fill:${data.path}`, JSON.stringify(proposal.fieldValues));
  window.location.href = `/editor/${encodeURIComponent(data.path)}?source=supabase`;
} else {
  void sendMessage({ text: `Create failed: ${data.error}. Please retry.` });
}
```

No test framework for this UI task (existing repo has no component tests); verification is manual: send "help me create a residential change file in Contoh Jaya, change the address to '112 Seri Austin Taman Seri Austin 1'" in the dev app and see the card.

- [ ] **Step 3: Verify manually and lint**

Run: `npx eslint src/components/proposal-card.tsx src/components/chat-demo.tsx && npm run dev`
Expected: card renders with editable fields; lint clean.

- [ ] **Step 4: Commit**

```bash
git add src/components/proposal-card.tsx src/components/chat-demo.tsx
git commit -m "feat: proposal confirmation card in chat"
```

---

### Task 3: Create-document API route

**Files:**
- Create: `src/app/api/chat/create-document/route.ts`
- Test: `tests/chat-create-document.test.ts` (if `tests/` has no server-route setup, verify by hand per Step 4 instead and skip the file)

**Interfaces:**
- Consumes: `POST /api/supabase-files` body `{ folderId: "documents", action: "createFromTemplate", id: templatePath, name: docName, path: folderPath }`.
- Produces: `POST /api/chat/create-document` with `ProposalData` body → `{ ok: true, path }` where `path` is the new doc's relative object path, or `{ error }` with 400/401/409.

- [ ] **Step 1: Implement the route**

Validate body shape (`templatePath` starts with `template/` and ends `.docx`, `docName` non-empty, no `/` or `\` in `docName`, `folderPath` has no `..`). Then call the Supabase-files handler logic by internal fetch (`fetch("/api/supabase-files", …)` — same-origin inside a route handler, cookies forwarded via `headers()` from `next/headers`) or by importing the storage copy directly; prefer the direct storage-copy path reusing `handleCreateFromTemplate`'s constants if exporting it is trivial, otherwise internal fetch. Map upstream 409 → 409 with a "name already exists" error, unknown template/folder → 404.

- [ ] **Step 2: Verify with the running app**

Run: `npm run dev`, send the chat request, click Confirm.
Expected: browser lands on `/editor/template/...?source=supabase` — wait, lands on `/editor/<folderPath>/<docName>.docx?source=supabase`; document exists in the folder in the workspace listing.

- [ ] **Step 3: Commit**

```bash
git add src/app/api/chat/create-document/route.ts
git commit -m "feat: confirmed chat document creation endpoint"
```

---

### Task 4: Editor consumes proposed field values

**Files:**
- Modify: `src/components/drive-editor.tsx`

**Interfaces:**
- Consumes: `fillTagControls(doc, tag, value)` (existing), `fillAllFields` autofill effect (existing, `drive-editor.tsx:1049`).
- Produces: proposed values from sessionStorage key `chat-fill:<docId>` fill before the default profile autofill, then the key is removed.

- [ ] **Step 1: Read proposed values before the autofill effect**

In the existing one-pass autofill `useEffect` (the `autofilledDocRef` one), before calling `fillAllFields`, read `sessionStorage.getItem("chat-fill:" + docId)` in a try/catch. If present: parse as `Record<string, string>`, for each entry call `fillTagControls(doc, tag, value)` (tag missing in the doc → returns false, skip silently), then `sessionStorage.removeItem(key)`, `await refreshFields()`, `markDirty()`, and skip the default `fillAllFields()` pass. Otherwise fall through to the existing behavior.

- [ ] **Step 2: Verify in the running app**

Confirm the chat flow from Task 3; the opened document has the proposed address filled, other profile fields autofilled as before, and reloading the page does not re-fill from stale sessionStorage.

- [ ] **Step 3: Commit**

```bash
git add src/components/drive-editor.tsx
git commit -m "feat: editor applies chat-proposed field values on open"
```

---

### Task 5: End-to-end check and graph change analysis

**Files:** none created.

- [ ] **Step 1: Run the full flow**

`npm run dev`; sign in; send the residential-change message; edit one value on the card; Confirm; verify the created document in the Contoh Jaya folder has the edited value and profile autofills; verify no proposal can create a document without a click (model emits proposal text only).

- [ ] **Step 2: Run detect-changes before committing**

Run: `node .gitnexus/run.cjs detect-changes --scope all --repo .`
Expected: no unaccounted changes (no `partial`/`truncated` flags).

- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "feat: chatbot creates filled documents from templates with confirmation"
```
