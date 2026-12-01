import { redirect } from "next/navigation";
import { ChatDemo } from "@/components/chat-demo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { createClient } from "@/lib/supabase/server";
import { verifyDriveAccess } from "@/lib/google/drive";

export default async function Home() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();

  if (!data.user) {
    redirect("/login");
  }

  const drive = await verifyDriveAccess();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-8 p-8 font-sans">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="flex w-full max-w-2xl items-center justify-between">
          <span className="text-sm text-muted-foreground">
            {data.user.email}
          </span>
          <form action="/auth/signout" method="post">
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </div>
        <h1 className="text-3xl font-semibold tracking-tight">
          Next.js + AI SDK + shadcn/ui
        </h1>
        <div className="flex gap-2">
          <Badge variant="secondary">Next.js 16</Badge>
          <Badge variant="secondary">AI SDK</Badge>
          <Badge variant="secondary">shadcn/ui</Badge>
          <Badge variant="secondary">Supabase</Badge>
          <Badge variant={drive.connected ? "default" : "secondary"}>
            Google Drive {drive.connected ? "connected" : "not connected"}
          </Badge>
        </div>
      </div>
      <Separator className="max-w-2xl" />
      <ChatDemo />
    </div>
  );
}
