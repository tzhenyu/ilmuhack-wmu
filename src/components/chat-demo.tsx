"use client";

import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/components/markdown";
import { ProposalCard } from "@/components/proposal-card";
import { parseProposal, type ProposalData } from "@/lib/chat-create";
import { cn } from "cn";
import { Bot, SendHorizonal, User } from "lucide-react";

export function ChatDemo() {
  const chat = useChat();
  const { messages, status, sendMessage, error, clearError } = chat;

  const [input, setInput] = useState("");
  const disabled = status === "submitted" || status === "streaming";
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view as the conversation grows.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, status]);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!input.trim() || disabled) return;
    if (error) clearError();
    void sendMessage({ text: input.trim() });
    setInput("");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-xl border bg-card shadow-sm">
      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {messages.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <div className="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#1D356D] to-[#52366F] shadow-md">
              <Bot className="size-5 text-white" />
            </div>
            <p className="text-sm font-medium">How can I help?</p>
            <p className="max-w-[220px] text-xs text-muted-foreground">
              Chat with ILMU AI. Include the relevant text from your documents when asking questions.
            </p>
            <div className="mt-4 grid w-full gap-2 text-left">{["Help me summarise a document", "Draft a professional email", "Explain a business concept"].map(prompt => <button type="button" key={prompt} onClick={() => setInput(prompt)} className="rounded-lg border bg-background p-3 text-xs text-primary transition-colors hover:bg-muted">{prompt}</button>)}</div>
          </div>
        )}
        {messages.map((message) => {
          const isUser = message.role === "user";
          // Assistant text may end with a proposal block — render the chat
          // text without it and the confirmation card below it. Tool results
          // render as cards (folders/templates/fields), not raw text.
          let textParts: string[] = [];
          let proposal: ProposalData | null = null;
          const toolCards: {
            name: string;
            state: string;
            output: unknown;
          }[] = [];
          if (!isUser) {
            const joined = message.parts
              .filter((part) => part.type === "text")
              .map((part) => (part as { text?: string }).text ?? "")
              .join("");
            const split = parseProposal(joined);
            if (split) {
              textParts = split.text ? [split.text] : [];
              proposal = split.proposal;
            } else {
              textParts = joined ? [joined] : [];
            }
            for (const part of message.parts) {
              if (
                part.type === "tool-listFolders" ||
                part.type === "tool-listTemplates" ||
                part.type === "tool-getTemplateFields"
              ) {
                const p = part as { state?: string; output?: unknown };
                toolCards.push({
                  name: part.type.replace("tool-", ""),
                  state: p.state ?? "input-available",
                  output: p.output,
                });
              }
            }
          }
          return (
            <div
              key={message.id}
              className={cn("flex items-start gap-2", isUser && "flex-row-reverse")}
            >
              <div
                className={cn(
                  "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full",
                  isUser
                    ? "bg-[oklch(0.392_0.097_305)] text-white"
                    : "bg-gradient-to-br from-[#1D356D] to-[#C23E73] text-white",
                )}
              >
                {isUser ? <User className="size-3" /> : <Bot className="size-3" />}
              </div>
              <div
                className={cn(
                  "max-w-[80%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap",
                  isUser
                    ? "rounded-tr-sm bg-gradient-to-r from-[#1D356D] to-[#52366F] text-white"
                    : "rounded-tl-sm bg-muted text-foreground",
                )}
              >
                {toolCards.length > 0 && (
                  <div className="mb-2 space-y-1.5">
                    {toolCards.map((card, index) => (
                      <ToolResultCard key={index} name={card.name} state={card.state} output={card.output} />
                    ))}
                  </div>
                )}
                {isUser
                  ? message.parts
                      .filter((part) => part.type === "text")
                      .map((part, index) => <span key={index}>{part.text}</span>)
                  : textParts.map((text, index) => (
                      <Markdown
                        key={index}
                        className={cn("[&_code]:bg-foreground/10")}
                      >
                        {text}
                      </Markdown>
                    ))}
                {!isUser && proposal && (
                  <ProposalCard
                    proposal={proposal}
                    onDone={(msg) => {
                      if (msg) void sendMessage({ text: msg });
                    }}
                  />
                )}
              </div>
            </div>
          );
        })}
        {status === "submitted" && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <div className="flex size-6 items-center justify-center rounded-full bg-gradient-to-br from-[#1D356D] to-[#C23E73]">
              <Bot className="size-3 text-white" />
            </div>
            <span className="animate-pulse">Thinking…</span>
          </div>
        )}
        {error && <div role="alert" className="rounded-lg border border-destructive/30 p-3 text-xs text-destructive">Unable to complete the request. {error.message}<button type="button" className="ml-2 underline" onClick={clearError}>Dismiss</button></div>}
      </div>
      <form onSubmit={onSubmit} className="flex items-end gap-2 border-t p-3">
        <Textarea
          value={input}
          placeholder="Ask about your files…"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (input.trim() && !disabled) { if (error) clearError(); void sendMessage({ text: input.trim() }); setInput(""); }
            }
          }}
          rows={1}
          className="max-h-32 min-h-9 flex-1 resize-none"
        />
        <Button
          type="submit"
          size="icon"
          disabled={disabled || !input.trim()}
          className="bg-gradient-to-r from-[#1D356D] to-[#52366F] text-white hover:opacity-95"
          aria-label="Send message"
        >
          <SendHorizonal />
        </Button>
      </form>
    </div>
  );
}

type ToolOutput = {
  folders?: { name: string }[];
  templates?: { name: string }[];
  fields?: { tag: string; alias: string }[];
  error?: string;
};

const TOOL_LABELS: Record<string, string> = {
  listFolders: "Folders in your workspace",
  listTemplates: "Available templates",
  getTemplateFields: "Template fields",
};

/** Renders one tool invocation as a compact card: results as chips, errors inline. */
function ToolResultCard({ name, state, output }: { name: string; state: string; output: unknown }) {
  const data = (typeof output === "object" && output !== null ? output : {}) as ToolOutput;
  const items: string[] = (
    data.folders?.map((f) => f.name) ??
    data.templates?.map((t) => t.name) ??
    data.fields?.map((f) => f.alias || f.tag) ??
    []
  );
  const label = TOOL_LABELS[name] ?? name;
  const error = data.error;
  return (
    <div className="rounded-lg border bg-background/60 p-2">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <span>{state === "output-available" ? "✓" : "◌"}</span>
        <span>{label}</span>
      </div>
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
      {!error && items.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {items.map((label2, i) => (
            <span
              key={i}
              className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
            >
              {label2}
            </span>
          ))}
        </div>
      )}
      {!error && state === "output-available" && items.length === 0 && (
        <p className="mt-1 text-xs text-muted-foreground">Nothing found.</p>
      )}
    </div>
  );
}
