"use client";

// Firebase email-action handler: verifies email links
// (?mode=verifyEmail&oobCode=…) and completes OAuth redirects. When the
// verification succeeds we (re)mint the SSR session cookie so server
// components immediately see emailVerified=true.

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { applyActionCode, reload } from "@/lib/auth/supabase-client";
import { fbAuth, firebaseBrowserConfigured, waitForAuthUser } from "@/lib/firebase/client";
import { mintSessionCookie } from "@/lib/client/api";
import { AuthShell, AuthUnavailable } from "@/components/auth/login-screen";
import { Alert } from "@/components/ui";

function VerifyInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [status, setStatus] = useState<"working" | "done" | "error">("working");
  const [message, setMessage] = useState("Verifying your email…");

  useEffect(() => {
    if (!firebaseBrowserConfigured) {
      setStatus("error");
      setMessage("Authentication is not configured on this deployment yet.");
      return;
    }
    const next = params.get("next") ?? "/chat";
    const tokenHash = params.get("token_hash");
    const otpType = params.get("type");
    const auth = fbAuth();

    async function verify() {
      try {
        if (tokenHash && otpType === "recovery") {
          window.location.replace(`/reset-password?type=recovery&token_hash=${encodeURIComponent(tokenHash)}`);
          return;
        } else if (tokenHash && (otpType === "signup" || otpType === "email" || otpType === "email_change")) {
          await applyActionCode(auth, tokenHash, otpType);
          if (auth.currentUser) await reload(auth.currentUser).catch(() => {});
        } else {
          const user = await waitForAuthUser(4000);
          if (!user) {
            if (next.startsWith("/login?") && next.includes("verified=1")) {
              setStatus("done");
              setMessage("Email verification finished. Sign in to continue.");
              setTimeout(() => router.replace(next), 1100);
              return;
            }
            setStatus("error");
            setMessage("No verification link found. Check the link from your email, or sign in.");
            return;
          }
          await reload(user);
          if (!user.emailVerified) {
            setStatus("error");
            setMessage("Your email is not verified yet. Open the verification link from your inbox, then sign in.");
            return;
          }
        }
        await mintSessionCookie(undefined, { forceRefresh: true }).catch(() => {});
        setStatus("done");
        setMessage("Your email is verified. Welcome to QORVYNA!");
        setTimeout(() => router.push(next), 1100);
      } catch {
        setStatus("error");
        setMessage("Verification failed. Please try again with the link from your email.");
      }
    }
    void verify();
  }, [params, router]);

  return (
    <AuthShell title="Verification" subtitle="Confirming your account">
      {status === "working" && <p className="text-center text-sm text-ink-2">{message}</p>}
      {status === "done" && <Alert tone="success">{message}</Alert>}
      {status === "error" && (
        <div className="space-y-4">
          <Alert tone="danger">{message}</Alert>
          <Link href="/login" className="btn btn-outline w-full">Go to sign in</Link>
        </div>
      )}
    </AuthShell>
  );
}

export default function VerifyPage() {
  return (
    <Suspense fallback={null}>
      <VerifyInner />
    </Suspense>
  );
}
