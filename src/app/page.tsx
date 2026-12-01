import { ChatDemo } from "@/components/chat-demo";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-8 p-8 font-sans">
      <div className="flex flex-col items-center gap-3 text-center">
        <h1 className="text-3xl font-semibold tracking-tight">
          Next.js + AI SDK + shadcn/ui
        </h1>
        <div className="flex gap-2">
          <Badge variant="secondary">Next.js 16</Badge>
          <Badge variant="secondary">AI SDK</Badge>
          <Badge variant="secondary">shadcn/ui</Badge>
          <Badge variant="secondary">Supabase</Badge>
        </div>
      </div>
      <Separator className="max-w-2xl" />
      <ChatDemo />
    </div>
  );
}
