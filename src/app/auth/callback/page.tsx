"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/auth/supabase-client";
import { postAuthDestination } from "@/lib/routing";

export default function AuthCallbackPage() {
  const [message, setMessage] = useState("Completing secure sign-in…");
  useEffect(() => {
    let active = true;
    void (async () => {
      const { data, error } = await supabase.auth.getSession();
      if (!active) return;
      if (error || !data.session) { setMessage("Sign-in could not be completed. Return to QORVYNA and try again."); return; }
      const response = await fetch("/api/auth/session", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: data.session.access_token }) });
      if (!response.ok) { setMessage("Your identity was verified, but the QORVYNA session could not be created. Please try signing in again."); return; }
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.replace(postAuthDestination(next || "/chat"));
    })().catch(() => { if (active) setMessage("Sign-in could not be completed. Please try again."); });
    return () => { active = false; };
  }, []);
  return <main className="grid min-h-screen place-items-center bg-app text-ink"><p role="status" aria-live="polite">{message}</p></main>;
}
