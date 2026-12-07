import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { WorkspaceShell } from "@/components/workspace-shell";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";

async function AuthenticatedHome() {
  // Defer to request time: the prerender must not evaluate the auth check
  // (supabase-js reads Date.now() internally for session expiry).
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();

  if (!data.user) {
    redirect("/login");
  }

  return (
    <>
      <header
        className="flex h-14 shrink-0 items-center justify-between border-b bg-card px-4 sm:px-6"
      >
        <span className="flex items-center gap-2 text-sm font-semibold tracking-tight text-primary"><span className="size-2 rounded-full bg-[#C23E73]" /> DocEx <span className="hidden font-normal text-muted-foreground sm:inline">/ Workspace</span></span>
        <div className="flex items-center gap-3">
          <span
            className="flex size-7 items-center justify-center rounded-full bg-[#52366F] text-xs font-medium text-white ring-2 ring-[#52366F]/15"
            title={data.user.email ?? "User"}
          >
            {(data.user.email ?? "U").charAt(0).toUpperCase()}
          </span>
          <span className="hidden text-sm text-muted-foreground sm:inline">
            {data.user.email}
          </span>
          <form action="/auth/signout" method="post">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              className="border-border text-primary hover:bg-muted"
            >
              Sign out
            </Button>
          </form>
        </div>
      </header>
      <WorkspaceShell />
    </>
  );
}

export default function Home() {
  return (
    <div className="flex h-dvh overflow-hidden flex-col bg-background font-sans">
      <Suspense
        fallback={
          <header
            className="flex h-14 shrink-0 items-center justify-between border-b bg-card px-4 sm:px-6"
          >
            <span className="flex items-center gap-2 text-sm font-semibold tracking-tight text-primary"><span className="size-2 rounded-full bg-[#C23E73]" /> DocEx <span className="hidden font-normal text-muted-foreground sm:inline">/ Workspace</span></span>
          </header>
        }
      >
        <AuthenticatedHome />
      </Suspense>
    </div>
  );
}
