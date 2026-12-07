import { createOpenAI } from "@ai-sdk/openai";

// Ilmu AI is OpenAI-compatible: https://docs.ilmu.ai
// Use the .chat factory (Chat Completions); the OpenAI Responses API
// is only in beta on Ilmu and not all parameters are supported.
export const ilmu = createOpenAI({
  baseURL: "https://api.ilmu.ai/v1",
  apiKey: process.env.ILMU_API_KEY,
});

export const docexModels = {
  // Recommended default: high-volume, pay-as-you-go friendly
  mini: ilmu("ilmu-mini-v3.3"),
  // Flagship reasoning, 200k context
  flagship: ilmu("ilmu-v3.1"),
  // Coding/agentic, 1M context
  code: ilmu("ilmu-glm-5.3"),
  codeFlash: ilmu("ilmu-glm-5.3-flash"),
} as const;
