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
        className="flex items-center justify-between px-4 py-2.5 text-white"
        style={{
          background:
            "linear-gradient(90deg, #1D356D 0%, #52366F 45%, #86396E 75%, #C23E73 100%)",
        }}
      >
        <span className="text-sm font-semibold tracking-tight">ILMU Files</span>
        <div className="flex items-center gap-3">
          <span
            className="flex size-7 items-center justify-center rounded-full bg-white/20 text-xs font-medium text-white ring-1 ring-white/40"
            title={data.user.email ?? "User"}
          >
            {(data.user.email ?? "U").charAt(0).toUpperCase()}
          </span>
          <span className="hidden text-sm text-white/85 sm:inline">
            {data.user.email}
          </span>
          <form action="/auth/signout" method="post">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              className="border-white/40 bg-white/10 text-white hover:bg-white/20 hover:text-white"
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
    <div className="flex h-screen flex-col bg-background font-sans">
      <Suspense
        fallback={
          <header
            className="flex items-center justify-between px-4 py-2.5 text-white"
            style={{
              background:
                "linear-gradient(90deg, #1D356D 0%, #52366F 45%, #86396E 75%, #C23E73 100%)",
            }}
          >
            <span className="text-sm font-semibold tracking-tight">ILMU Files</span>
          </header>
        }
      >
        <AuthenticatedHome />
      </Suspense>
    </div>
  );
}
