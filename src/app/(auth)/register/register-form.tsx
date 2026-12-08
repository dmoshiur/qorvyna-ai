"use client";

// QORVYNA registration: create the Auth account, then require email verification
// before any authenticated QORVYNA session is established.
// Profile details (name, photo, optional identity) live in Settings.

import { useEffect, useRef, useState } from "react";
import {
  createUserWithEmailAndPassword,
  updateProfile,
  sendEmailVerification,
} from "firebase/auth";
import { fbAuth, firebaseBrowserConfigured } from "@/lib/firebase/client";
import { describeAuthError } from "@/lib/firebase/auth-errors";
import { mintSessionCookie } from "@/lib/client/api";
import { isValidEmail } from "@/lib/utils";
import { Alert, Button, Field, Input, Spinner } from "@/components/ui";
import { PasswordInput } from "@/components/password-input";
import { AuthFooterLink, AuthUnavailable, Divider, OAuthButtons } from "@/components/auth/login-screen";
import {
  postAuthPath,
  startOAuthSignIn,
  type OAuthProviderId,
} from "@/lib/auth/oauth";
import {
  markSessionEstablished,
  recordPostLoginNavigation,
  resetPostLoginNavigationGuard,
  retryAuthLifecycle,
} from "@/lib/auth/lifecycle";
import { useAuthLifecycle } from "@/components/auth/auth-provider";
import { logAuthDiagnostic } from "@/lib/auth/diagnostics";
import { emailVerificationActionSettings } from "@/lib/auth/email-verification";

export function RegisterForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionRetry, setSessionRetry] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [starting, setStarting] = useState<OAuthProviderId | null>(null);
  const { decision, status, error: lifecycleError, retry, onboardingComplete } = useAuthLifecycle();

  // Navigate once, only after the lifecycle reports an established session —
  // never while Firebase is still restoring.
  const navigatedRef = useRef(false);
  const [loopBlocked, setLoopBlocked] = useState(false);
  useEffect(() => {
    if (decision !== "navigate" || navigatedRef.current || loopBlocked) return;
    if (!recordPostLoginNavigation()) {
      setLoopBlocked(true);
      return;
    }
    navigatedRef.current = true;
    const destination = postAuthPath(onboardingComplete);
    logAuthDiagnostic({ stage: "navigation", method: "session", detail: { path: destination, from: "register", status } });
    window.location.replace(destination);
  }, [decision, onboardingComplete, status, loopBlocked]);

  function clearLoopAndRetry() {
    resetPostLoginNavigationGuard();
    setLoopBlocked(false);
    navigatedRef.current = false;
    void retryAuthLifecycle();
  }

  async function retrySession() {
    setError(null);
    setBusy(true);
    try {
      const session = await mintSessionCookie();
      if (!recordPostLoginNavigation()) {
        setLoopBlocked(true);
        setBusy(false);
        return;
      }
      navigatedRef.current = true;
      markSessionEstablished({
        uid: session.uid,
        onboardingComplete: session.onboarding_complete,
        profileLoaded: session.profile_loaded,
        profile: session.profile ?? null,
      });
      window.location.replace(postAuthPath(session.onboarding_complete));
    } catch {
      setError("Signed in with your account, but the server could not create your session. Tap Retry session — you will not create a second account.");
      setSessionRetry(true);
      setBusy(false);
    }
  }

  async function submitBasic(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!fullName.trim()) return setError("Please enter your full name.");
    if (!isValidEmail(email.trim())) return setError("Please enter a valid email address.");
    if (password.length < 8) return setError("Password must be at least 8 characters.");
    setBusy(true);
    let accountCreated = false;
    try {
      const auth = fbAuth();
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      accountCreated = true;
      if (fullName.trim()) await updateProfile(cred.user, { displayName: fullName.trim() }).catch(() => {});
      await sendEmailVerification(cred.user, emailVerificationActionSettings(window.location.origin));
      setPassword("");
      setNotice(`We sent a verification link to ${email.trim()}. Verify your email before signing in.`);
      setBusy(false);
      return;
    } catch (err) {
      setBusy(false);
      if (accountCreated) {
        setError("Your account was created, but we could not send the verification email. Go to sign in and try again to request a new link.");
        return;
      }
      const code = (err as { code?: string }).code ?? "";
      if (code === "SESSION_MINT_FAILED" || code === "PROFILE_PROVISION_FAILED" || code === "PROFILE_LOAD_FAILED" || code === "INTERNAL") {
        setSessionRetry(true);
        return setError("Your account was created, but the server could not create your session. Tap Retry session.");
      }
      if (code === "auth/email-already-in-use") return setError("An account with this email already exists. Try signing in.");
      if (code === "auth/weak-password") return setError("Password must be at least 8 characters.");
      if (code === "auth/operation-not-allowed") return setError("Email sign-up is not enabled in Firebase yet (Authentication → Sign-in method).");
      return setError(describeAuthError(err, "We couldn't create your account. Please try again."));
    }
  }

  async function oauth(provider: OAuthProviderId) {
    setError(null);
    setNotice(null);
    setSessionRetry(false);
    setStarting(provider);
    const result = await startOAuthSignIn(provider, { next: "/chat" });
    setStarting(null);
    if (result.status === "ok") {
      if (!recordPostLoginNavigation()) {
        setLoopBlocked(true);
        return;
      }
      navigatedRef.current = true;
      markSessionEstablished({
        uid: result.uid,
        onboardingComplete: result.onboardingComplete,
        profileLoaded: result.profileLoaded,
        profile: result.profile ?? null,
      });
      window.location.replace(postAuthPath(result.onboardingComplete));
      return;
    }
    if (result.status === "cancelled") {
      setNotice(result.message);
      return;
    }
    if (result.status === "redirecting") {
      // App-shell WebView: navigating to Google and back; the redirect result
      // is consumed automatically on return by the registered resolver.
      setNotice(result.message);
      setStarting(provider);
      return;
    }
    if (result.status === "session-failed") {
      setError(result.message);
      setSessionRetry(true);
      return;
    }
    if (result.status === "error") setError(result.message);
  }

  if (!firebaseBrowserConfigured) {
    return <AuthUnavailable />;
  }

  // INITIALIZING / PROFILE_LOADING → wait. READY/AUTHENTICATED → the
  // navigation effect above is taking over.
  if ((decision === "wait" || decision === "navigate") && !loopBlocked) {
    const finishingTrip = decision === "navigate" || status === "PROFILE_LOADING";
    return (
      <div className="space-y-3 py-2 text-center" role="status" aria-live="polite">
        <div className="flex justify-center"><Spinner /></div>
        <p className="text-sm font-medium text-ink">{finishingTrip ? "Finishing sign-in…" : "Restoring your session…"}</p>
        <p className="text-[13px] leading-relaxed text-ink-2">
          {finishingTrip
            ? "Confirming your account and starting your QORVYNA session. This takes a moment — please don't close this tab."
            : "Checking whether you are already signed in to QORVYNA."}
        </p>
      </div>
    );
  }

  return (
    <div>
      {loopBlocked ? (
        <div className="mb-4 space-y-2">
          <Alert tone="danger">
            Your sign-in could not be verified by the server, so QORVYNA stopped returning you to the dashboard to avoid a
            redirect loop. Tap Try again — you will not create a second account.
          </Alert>
          <Button type="button" variant="outline" className="w-full" onClick={clearLoopAndRetry}>
            Try again
          </Button>
        </div>
      ) : null}
      {decision === "error" && lifecycleError ? (
        <div className="mb-4 space-y-2">
          <Alert tone="danger">{lifecycleError.message}</Alert>
          <Button type="button" variant="outline" className="w-full" onClick={retry}>
            {lifecycleError.stage === "session-mint" ? "Retry session" : "Retry sign-in"}
          </Button>
        </div>
      ) : null}
      <form onSubmit={submitBasic} className="space-y-4" noValidate>
        <Field label="Full name" htmlFor="full-name">
          <Input id="full-name" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your name" required />
        </Field>
        <Field label="Email" htmlFor="email">
          <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
        </Field>
        <Field label="Password" htmlFor="password" hint="At least 8 characters. Make it a passphrase you can remember.">
          <PasswordInput id="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required />
        </Field>
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {sessionRetry ? (
          <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={() => void retrySession()}>
            {busy ? <Spinner /> : "Retry session"}
          </Button>
        ) : null}
        <Button type="submit" className="w-full" disabled={busy}>{busy ? <Spinner /> : "Create account"}</Button>
      </form>
      <Divider />
      {starting ? (
        <Alert tone="info">Completing sign-in with Google in the popup window…</Alert>
      ) : null}
      {notice && !error ? <Alert tone="info">{notice}</Alert> : null}
      <OAuthButtons onGoogle={() => oauth("google")} busyProvider={starting} disabled={busy} />
      <AuthFooterLink href="/login">Already have an account? Sign in</AuthFooterLink>
    </div>
  );
}
