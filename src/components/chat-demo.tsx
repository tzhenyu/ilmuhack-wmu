"use client";

import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "cn";
import { Bot, SendHorizonal, User } from "lucide-react";

export function ChatDemo() {
  const chat = useChat();
  const { messages, status, sendMessage } = chat;

  const [input, setInput] = useState("");
  const disabled = status !== "ready";
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view as the conversation grows.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, status]);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!input.trim() || disabled) return;
    sendMessage({ text: input });
    setInput("");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-lg border bg-card">
      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {messages.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-gradient-to-br from-[#1D356D] to-[#C23E73]">
              <Bot className="size-5 text-white" />
            </div>
            <p className="text-sm font-medium">Ask about your documents</p>
            <p className="max-w-[220px] text-xs text-muted-foreground">
              The assistant can answer questions about your workspace files.
            </p>
          </div>
        )}
        {messages.map((message) => {
          const isUser = message.role === "user";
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
                {message.parts
                  .filter((part) => part.type === "text")
                  .map((part, index) => (
                    <span key={index}>{part.text}</span>
                  ))}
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
      </div>
      <form onSubmit={onSubmit} className="flex items-end gap-2 border-t p-2">
        <Textarea
          value={input}
          placeholder="Type a message…"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              onSubmit(event);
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
