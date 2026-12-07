import { convertToModelMessages, streamText, tool, type UIMessage } from "ai";
import { stepCountIs } from "ai";
import { z } from "zod";
import { ilmuModels } from "@/lib/ai/provider";
import {
  listWorkspaceFolders,
  listWorkspaceTemplates,
  templateFields,
} from "@/lib/chat-tools";

const CHAT_SYSTEM = `You are the workspace assistant. You can search the user's workspace
folders and document templates with the provided tools.

When the user asks you to create a document from a template:
1. listFolders to find the target folder (match by name).
2. listTemplates to pick the template (match by name).
3. getTemplateFields to see what the template asks for.
4. Map the user's stated values onto field tags. Where a field's profileValue
   matches what the user references (e.g. "current address" = the stored
   profile value), use that profileValue VERBATIM — never output a placeholder
   like "<replace with profile value>"; either the real value or leave the
   tag out and list it in "unresolved". Values the user did not state and
   that have no profileValue go in "unresolved".
   If getTemplateFields fails, say so and ask the user to retry — never
   invent field tags or guess the template's structure.
5. Output exactly one proposal by ending your reply with this exact JSON block on its own lines:
   <<<PROPOSAL
   { templatePath, folderPath, docName, fieldValues, unresolved }
   fieldValues maps tag -> { value, alias }. unresolved is a list of tags left blank.
   Nothing may follow the closing <<<PROPOSAL marker (a closing >>>PROPOSAL line is allowed).`;

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json();
  const cookie = req.headers.get("cookie");

  const modelMessages = await convertToModelMessages(messages);

  const result = streamText({
    model: ilmuModels.mini,
    messages: modelMessages,
    system: CHAT_SYSTEM,
    // Allow the model to chain tools across multiple steps:
    // listFolders → listTemplates → getTemplateFields → proposal.
    stopWhen: stepCountIs(8),
    tools: {
      listFolders: tool({
        description: "List the user's workspace folders",
        inputSchema: z.object({}),
        execute: async () => {
          try {
            return { folders: await listWorkspaceFolders() };
          } catch (err) {
            return { error: err instanceof Error ? err.message : "Could not list folders." };
          }
        },
      }),
      listTemplates: tool({
        description: "List the user's document templates",
        inputSchema: z.object({}),
        execute: async () => {
          try {
            return { templates: await listWorkspaceTemplates() };
          } catch (err) {
            return { error: err instanceof Error ? err.message : "Could not list templates." };
          }
        },
      }),
      getTemplateFields: tool({
        description: "List the fillable fields of a template (templatePath from listTemplates)",
        inputSchema: z.object({ templatePath: z.string().min(1) }),
        execute: async ({ templatePath }) => {
          try {
            return { fields: await templateFields(cookie, templatePath) };
          } catch (err) {
            return { error: err instanceof Error ? err.message : "Could not read template fields." };
          }
        },
      }),
    },
  });

  return result.toUIMessageStreamResponse();
}
