import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { ilmuModels } from "@/lib/ai/provider";

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json();

  const modelMessages = await convertToModelMessages(messages);

  const result = streamText({
    model: ilmuModels.mini,
    messages: modelMessages,
  });

  return result.toUIMessageStreamResponse();
}
