"use client";

// Firebase password reset: the email link lands here with
// ?mode=resetPassword&oobCode=…&apiKey=… — we verify the code, set the new
// password, sign the user in, mint the session cookie and log the security
// event (same UX as the old Supabase recovery flow).

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/auth/supabase-client";
import { fbAuth, firebaseBrowserConfigured } from "@/lib/firebase/client";
import { describeAuthError } from "@/lib/firebase/auth-errors";
import { mintSessionCookie, rpc } from "@/lib/client/api";
import { AuthShell, AuthUnavailable } from "@/components/auth/login-screen";
import { PasswordInput } from "@/components/password-input";
import { Alert, Button, Field, Input, Spinner } from "@/components/ui";

function ResetPasswordInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [linkEmail, setLinkEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseBrowserConfigured) return;
    void (async () => {
      const tokenHash = params.get("token_hash");
      const type = params.get("type");
      if (tokenHash && type === "recovery") {
        const verified = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" });
        if (verified.error) throw verified.error;
      }
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) throw error ?? new Error("No recovery session");
      setLinkEmail(data.user.email ?? null);
      setReady(true);
    })().catch(() => setError("This password reset link is invalid or has expired. Request a new one."));
  }, [params]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) return setError("Password must be at least 8 characters.");
    if (password !== confirm) return setError("Passwords do not match.");
    if (!linkEmail) return setError("This password reset link is invalid or has expired.");
    setBusy(true);
    try {
      const updated = await supabase.auth.updateUser({ password });
      if (updated.error) throw updated.error;
      await mintSessionCookie().catch(() => {});
      await rpc("record_security_event", { event_type: "password_reset", metadata: {} }).catch(() => {});
      router.push("/chat?reset=1");
      router.refresh();
    } catch {
      setBusy(false);
      setError("We couldn't update your password. The link may have expired — request a new one.");
    }
  }

  if (!firebaseBrowserConfigured) {
    return (
      <AuthShell title="Reset password">
        <AuthUnavailable />
      </AuthShell>
    );
  }

  if (!ready && !error) {
    return <AuthShell title="Reset password"><p className="text-sm text-ink-2">Checking your reset link…</p></AuthShell>;
  }

  return (
    <AuthShell title="Choose a new password" subtitle="Make it a passphrase — 3–4 random words, at least 12 characters.">
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="New password" htmlFor="new-password">
          <PasswordInput id="new-password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Field label="Confirm new password" htmlFor="confirm-password">
          <PasswordInput id="confirm-password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </Field>
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <Button type="submit" className="w-full" disabled={busy}>{busy ? <Spinner /> : "Update password"}</Button>
      </form>
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordInner />
    </Suspense>
  );
}
