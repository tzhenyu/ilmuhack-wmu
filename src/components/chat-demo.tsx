"use client";

import { useState } from "react";
import { useChat } from "@ai-sdk/react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

export function ChatDemo() {
  const chat = useChat();
  const { messages, status, sendMessage } = chat;

  const [input, setInput] = useState("");
  const disabled = status !== "ready";

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!input.trim() || disabled) return;
    sendMessage({ text: input });
    setInput("");
  }

  return (
    <Card className="flex min-h-0 w-full flex-1 flex-col">
      <CardHeader>
        <CardTitle>AI Chat Demo</CardTitle>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-4">
        <div className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto">
          {messages.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Ask anything to test the AI SDK streaming.
            </p>
          )}
          {messages.map((message) => (
            <div
              key={message.id}
              className={
                message.role === "user"
                  ? "text-right text-sm"
                  : "text-sm text-muted-foreground"
              }
            >
              {message.parts
                .filter((part) => part.type === "text")
                .map((part, index) => (
                  <span key={index}>{part.text}</span>
                ))}
            </div>
          ))}
        </div>
        <form onSubmit={onSubmit} className="flex gap-2">
          <Textarea
            value={input}
            placeholder="Type a message..."
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                onSubmit(event);
              }
            }}
            rows={1}
          />
          <Button type="submit" disabled={disabled}>
            Send
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
