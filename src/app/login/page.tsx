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
    <div className="grid min-h-dvh bg-background lg:grid-cols-[1.05fr_1fr]">
      <section className="relative flex flex-col justify-between overflow-hidden bg-[#1D356D] p-8 text-white sm:p-14 lg:p-20" style={{background:"linear-gradient(145deg,#1D356D,#52366F 75%,#86396E)"}}>
        <div className="absolute -right-28 -top-28 size-96 rounded-full border border-white/10" aria-hidden />
        <div className="absolute -bottom-48 -left-24 size-[520px] rounded-full border border-white/10" aria-hidden />
        <div className="relative flex items-center gap-3"><span className="docex-logo font-bold">I</span><span className="text-xl font-semibold">DocEx Files</span></div>
        <div className="relative my-12 max-w-xl lg:my-24"><p className="mb-4 text-xs font-semibold tracking-[.2em] text-white/65">INTELLIGENT DOCUMENT WORKSPACE</p><h1 className="text-3xl font-semibold leading-tight tracking-tight sm:text-5xl">Your documents.<br />A clearer perspective.</h1><p className="mt-5 max-w-md text-sm leading-relaxed text-white/75 sm:text-base">Organise your files, explore company information and ask your AI assistant — all in one workspace.</p></div>
        <p className="relative text-xs text-white/55">DocEx Files · Document management and intelligence</p>
      </section>
      <section className="flex flex-col items-center justify-center p-6 sm:p-12"><div className="mb-6 w-full max-w-sm"><p className="docex-eyebrow">WELCOME BACK</p><h2 className="text-2xl font-semibold tracking-tight text-primary">Your workspace awaits</h2></div><Suspense fallback={null}><LoginRedirectIfAuthenticated /></Suspense><LoginForm /></section>
    </div>
  );
}
