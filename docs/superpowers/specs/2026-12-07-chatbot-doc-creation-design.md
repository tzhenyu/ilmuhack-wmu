# Chatbot document creation via tool calling — design

Date: 2026-12-07

## Intent & why

Users ask the workspace chatbot in natural language — e.g. "help me create a residential change file in the Contoh Jaya folder, change the address from current to '112 Seri Austin Taman Seri Austin 1'" — and the chatbot finds the right folder and template, proposes the filled form, and creates the document in Drive after the user confirms. Goal: remove the manual click-path of pick folder → pick template → fill fields.

## Goals

- Chatbot can search folders and templates and map user text onto template fields.
- Document creation happens only after explicit user confirmation in chat.
- Field values come from the user's message and, when referenced ("current address"), from the stored company profile.

## Non-goals

- No multi-step workflows or scheduled automation.
- No editing or deleting existing documents via chat.
- No silent auto-create (deliberately excluded — wrong template/folder picks are likely with fuzzy names).

## Constraints

- Runs in the existing AI SDK chat route (`src/app/api/chat/route.ts`), model `ilmuModels.mini`.
- Drive writes must use the verified-user Google grant (`src/lib/google/drive.ts` pattern).
- The model must never be able to write Drive/Supabase state without a user click.

## Approaches considered

1. **Model-driven tools including create** — the model chains `listFolders`/`listTemplates` and calls `createDocument` itself. Rejected: no human gate; model can write on its own.
2. **Strict wizard UI** (chatbot only answers questions, user clicks through an existing create-form). Rejected: loses the "say it and it's done" value.
3. **Read-only tools + confirmation card (chosen)** — model gets read-only tools, emits a proposal (template, folder, field values) rendered as a card with Confirm/Edit; creation happens from the user's click hitting a create API route. Human gate by construction; chat UX keeps the natural-language flow.

## Design (chosen approach 3)

- **Tools (read-only, AI SDK `tools` in the chat route):**
  - `listFolders` — user's Drive folders (name + id).
  - `listTemplates` — available templates (name + id).
  - `listTemplateFields` — fillable fields for a template (reuses discover-fields logic).
- **Proposal card:** a chat message part carrying `{ templateId, folderId, fieldValues, unresolved[] }`. Rendered with Confirm and Edit buttons; ambiguous fields shown flagged. Confirm → `POST /api/documents/create` → creates the document in the folder and returns the new doc link into chat.
- **Fill logic:** model maps user text to fields; "current X" pulls from company profile; unmapped fields go in `unresolved[]` and are left blank.
- **Reuse:** Drive token/folder access, discover-fields field extraction, existing AI SDK chat plumbing.

## Left to the builder

- Exact tool schemas and message-part type shape.
- Where the create route lives and how it verifies the grant (follow `drive.ts`).
- Card UI placement in the existing chat component.
