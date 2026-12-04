import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { LoginForm } from "@/components/login-form";

async function LoginRedirectIfAuthenticated() {
  // Defer to request time: the prerender must not evaluate the auth check
  // (supabase-js reads Date.now() internally for session expiry).
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();

  if (data.user) {
    redirect("/");
  }

  return null;
}

export default function LoginPage() {
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center gap-6 p-8"
      style={{
        background:
          "linear-gradient(135deg, #1D356D 0%, #52366F 40%, #86396E 70%, #C23E73 100%)",
      }}
    >
      <div className="flex flex-col items-center gap-1 text-center text-white">
        <h1 className="text-2xl font-semibold tracking-tight drop-shadow">
          ILMU Files
        </h1>
        <p className="text-sm text-white/80">
          Company documents, extracted and organized
        </p>
      </div>
      <Suspense fallback={null}>
        <LoginRedirectIfAuthenticated />
      </Suspense>
      <LoginForm />
    </div>
  );
}
