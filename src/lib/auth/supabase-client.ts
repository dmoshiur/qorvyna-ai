"use client";

import { createClient, type Session, type User as SupabaseUser } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
export const supabase = createClient(url || "http://127.0.0.1:8000", key || "missing-public-key", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
});

export type UserCompat = SupabaseUser & { uid: string; displayName?: string; photoURL?: string; emailVerified?: boolean; providerData: Array<{ providerId: string }>; getIdToken: (forceRefresh?: boolean) => Promise<string> };
export type User = UserCompat;
export type MultiFactorUser = ReturnType<typeof multiFactor>;
export type TotpSecret = { secret: string; uri: string; factorId: string; challengeId: string; generateQrCodeUrl: (email: string, issuer: string) => string };
export type MultiFactorResolver = { hints: Array<{ uid: string; factorId: string }>; resolveSignIn: (assertion: unknown) => Promise<{ user: UserCompat }> };
export type AuthCompat = { currentUser: UserCompat | null; authStateReady: () => Promise<void>; onAuthStateChanged: typeof onAuthStateChangedCompat };
function userCompat(user: SupabaseUser | null): UserCompat | null {
  if (!user) return null;
  const compat = user as UserCompat;
  compat.uid = user.id;
  compat.displayName = String(user.user_metadata?.full_name ?? user.user_metadata?.name ?? "");
  compat.photoURL = String(user.user_metadata?.avatar_url ?? "");
  compat.emailVerified = Boolean(user.email_confirmed_at);
  compat.providerData = (user.app_metadata?.providers ?? []).map((providerId) => ({ providerId }));
  compat.getIdToken = async () => (await supabase.auth.getSession()).data.session?.access_token ?? "";
  return compat;
}

let currentSession: Session | null = null;
const listeners = new Set<(user: UserCompat | null) => void>();
let initialized: Promise<void> | null = null;
function emit(session: Session | null) { currentSession = session; for (const listener of [...listeners]) listener(userCompat(session?.user ?? null)); }
if (typeof window !== "undefined") {
  supabase.auth.onAuthStateChange((_event, session) => {
    emit(session);
    if (session?.access_token) void fetch("/api/auth/session", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: session.access_token }) }).catch(() => {});
    else void fetch("/api/auth/session", { method: "DELETE", credentials: "same-origin" }).catch(() => {});
  });
}

export function fbAuth(): AuthCompat {
  const auth: AuthCompat = {
    get currentUser() { return userCompat(currentSession?.user ?? null); },
    authStateReady: async () => {
      if (!initialized) initialized = supabase.auth.getSession().then(({ data }) => { emit(data.session); });
      await initialized;
    },
    onAuthStateChanged: onAuthStateChangedCompat,
  };
  return auth;
}

export function onAuthStateChangedCompat(_auth: unknown, callback: (user: UserCompat | null) => void): () => void {
  void fbAuth().authStateReady().then(() => callback(userCompat(currentSession?.user ?? null)));
  listeners.add(callback);
  return () => listeners.delete(callback);
}

export const firebaseBrowserConfigured = Boolean(url && key);
export const FIREBASE_NOT_CONFIGURED_MESSAGE = "SELF_HOSTED_AUTH_NOT_CONFIGURED: set the public Supabase URL and anon key.";
export async function waitForAuthUser(timeoutMs = 3000): Promise<UserCompat | null> {
  await Promise.race([fbAuth().authStateReady(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
  return userCompat(currentSession?.user ?? null);
}
export async function getFirebaseIdToken(forceRefresh = false, timeoutMs = 2000): Promise<string | null> {
  if (!firebaseBrowserConfigured) return null;
  if (forceRefresh) await supabase.auth.refreshSession().catch(() => null);
  const session = (await supabase.auth.getSession()).data.session;
  if (session) { currentSession = session; return session.access_token; }
  await waitForAuthUser(timeoutMs);
  return currentSession?.access_token ?? null;
}

export const browserLocalPersistence = "local" as const;
export async function setPersistence(_auth: unknown, _persistence: unknown): Promise<void> { /* Supabase persists sessions in local storage by default. */ }
export function onAuthStateChanged(auth: unknown, callback: (user: UserCompat | null) => void): () => void { return onAuthStateChangedCompat(auth, callback); }

export async function signInWithEmailAndPassword(_auth: unknown, email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw Object.assign(error, { code: error.code ?? "auth/invalid-credential" });
  emit(data.session); return { user: userCompat(data.user)!, operationType: "signIn" };
}
export async function createUserWithEmailAndPassword(_auth: unknown, email: string, password: string) {
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) throw Object.assign(error, { code: error.code ?? "auth/internal-error" });
  emit(data.session); return { user: userCompat(data.user)! };
}
export async function updateProfile(user: UserCompat, profile: { displayName?: string; photoURL?: string }) {
  const { error } = await supabase.auth.updateUser({ data: { ...(profile.displayName ? { full_name: profile.displayName } : {}), ...(profile.photoURL ? { avatar_url: profile.photoURL } : {}) } });
  if (error) throw error; if (currentSession) emit(currentSession);
}
export async function sendEmailVerification(user: UserCompat, settings?: { url?: string }) {
  const { error } = await supabase.auth.resend({ type: "signup", email: user.email ?? "", options: { emailRedirectTo: settings?.url } });
  if (error) throw error;
}
export async function sendPasswordResetEmail(_auth: unknown, email: string, settings?: { url?: string }) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: settings?.url }); if (error) throw error;
}
export async function confirmPasswordReset(_auth: unknown, _code: string, password: string) { const { error } = await supabase.auth.updateUser({ password }); if (error) throw error; }
export async function verifyPasswordResetCode(_auth: unknown, _code: string) { return (await supabase.auth.getUser()).data.user?.email ?? ""; }
export async function applyActionCode(_auth: unknown, tokenHash: string, type: "signup" | "email" | "recovery" | "email_change" = "signup") {
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type }); if (error) throw error;
}
export async function reload(_user: UserCompat) { const { data, error } = await supabase.auth.getUser(); if (error) throw error; if (currentSession && data.user) emit({ ...currentSession, user: data.user }); }
export async function signOut(_auth?: unknown) { await supabase.auth.signOut(); emit(null); }
export function getMultiFactorResolver(_auth: unknown, rawError: any): MultiFactorResolver {
  const factors = rawError?.mfa?.totp ?? currentSession?.user.factors?.filter((factor) => factor.factor_type === "totp") ?? [];
  return {
    hints: factors.map((factor: any) => ({ uid: factor.id, factorId: "totp" })),
    resolveSignIn: async (assertion: any) => {
      const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: assertion.uid });
      if (challengeError) throw challengeError;
      const { data, error } = await supabase.auth.mfa.verify({ factorId: assertion.uid, challengeId: challenge.id, code: assertion.code });
      if (error) throw error;
      const { data: session, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const user = session.session?.user ?? currentSession?.user;
      if (!user) throw new Error("MFA_SESSION_MISSING");
      return { user: userCompat(user)! };
    },
  };
}

export const TotpMultiFactorGenerator = {
  assertionForSignIn: (_uid: string, code: string) => ({ code }),
  assertionForEnrollment: (secret: any, code: string) => ({ factorId: secret?.factorId, challengeId: secret?.challengeId, code }),
  generateSecret: async (_session?: unknown) => {
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "QORVYNA authenticator" });
    if (error) throw error;
    const challenge = await supabase.auth.mfa.challenge({ factorId: data.id });
    if (challenge.error) throw challenge.error;
    return { ...data.totp, factorId: data.id, challengeId: challenge.data.id, generateQrCodeUrl: (email: string, issuer: string) => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${data.totp.secret}&issuer=${encodeURIComponent(issuer)}` } as TotpSecret;
  },
};
export function multiFactor(_user: UserCompat): {
  enrolledFactors: Array<{ uid: string; factorId: string; displayName?: string }>;
  getSession: () => Promise<unknown>;
  enroll: (assertion: { factorId: string; challengeId: string; code: string }, displayName: string) => Promise<unknown>;
  unenroll: (factor: string | { uid: string }) => Promise<void>;
} {
  return {
    get enrolledFactors() { return ((currentSession?.user.factors ?? []) as Array<{ id: string; friendly_name?: string; factor_type: string }>).map((f) => ({ uid: f.id, displayName: f.friendly_name, factorId: f.factor_type })); },
    getSession: async () => ({}),
    enroll: async (assertion: any, displayName: string) => {
      const { error } = await supabase.auth.mfa.verify({ factorId: assertion.factorId, challengeId: assertion.challengeId, code: assertion.code }); if (error) throw error;
      return supabase.auth.mfa.listFactors();
    },
    unenroll: async (factor: string | { uid: string }) => { const uid = typeof factor === "string" ? factor : factor.uid; const { error } = await supabase.auth.mfa.unenroll({ factorId: uid }); if (error) throw error; },
  };
}
export async function updatePassword(_user: UserCompat, password: string) { const { error } = await supabase.auth.updateUser({ password }); if (error) throw error; }
