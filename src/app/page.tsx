import { Suspense } from "react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { WorkspaceShell } from "@/components/workspace-shell";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";

async function AuthenticatedHome() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();

  if (!data.user) {
    redirect("/login");
  }

  return (
    <>
      <header className="flex items-center justify-between border-b px-4 py-2">
        <span className="text-sm font-semibold">ILMU Files</span>
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">{data.user.email}</span>
          <Link href="/editor">
            <Button variant="outline" size="sm">
              Editor
            </Button>
          </Link>
          <form action="/auth/signout" method="post">
            <Button type="submit" variant="outline" size="sm">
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
          <header className="flex items-center justify-between border-b px-4 py-2">
            <span className="text-sm font-semibold">ILMU Files</span>
          </header>
        }
      >
        <AuthenticatedHome />
      </Suspense>
    </div>
  );
}
