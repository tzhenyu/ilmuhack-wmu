import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { docexModels } from "@/lib/ai/provider";

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json();

  const modelMessages = await convertToModelMessages(messages);

  const result = streamText({
    model: docexModels.mini,
    messages: modelMessages,
  });

  return result.toUIMessageStreamResponse();
}
