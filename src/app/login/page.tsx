import { Suspense } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { LoginForm } from "@/components/login-form";

async function LoginRedirectIfAuthenticated() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();

  if (data.user) {
    redirect("/");
  }

  return null;
}

export default function LoginPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-8">
      <Suspense fallback={null}>
        <LoginRedirectIfAuthenticated />
      </Suspense>
      <LoginForm />
    </div>
  );
}
