import { streamText } from "ai";
import { ilmuModels } from "@/lib/ai/provider";

export async function POST(req: Request) {
  const { messages } = await req.json();

  const result = streamText({
    model: ilmuModels.mini,
    messages,
  });

  return result.toTextStreamResponse();
}
