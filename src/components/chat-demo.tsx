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
          // text without it and the confirmation card below it. Tool calls
          // render as small step lines so the chain is visible.
          let textParts: string[] = [];
          let proposal: ProposalData | null = null;
          const toolSteps: { name: string; state: "running" | "done" }[] = [];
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
              if (part.type === "tool-listFolders" || part.type === "tool-listTemplates" || part.type === "tool-getTemplateFields") {
                const p = part as { state?: string };
                toolSteps.push({
                  name: part.type.replace("tool-", ""),
                  state: p.state === "output-available" ? "done" : "running",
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
                {toolSteps.length > 0 && (
                  <div className="mb-2 space-y-1">
                    {toolSteps.map((step, index) => (
                      <div key={index} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span>{step.state === "done" ? "✓" : "◌"}</span>
                        <span>
                          {step.name === "listFolders" && "Looking through your folders…"}
                          {step.name === "listTemplates" && "Checking your templates…"}
                          {step.name === "getTemplateFields" && "Reading the template fields…"}
                        </span>
                      </div>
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
