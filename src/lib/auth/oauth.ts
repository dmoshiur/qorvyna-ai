"use client";

import { supabase } from "@/lib/auth/supabase-client";
import { mintSessionCookie, type SessionProfileSummary } from "@/lib/client/api";
import { postAuthDestination } from "@/lib/routing";

export type OAuthProviderId = "google" | "github";
export type OAuthOk = { status: "ok"; uid: string; onboardingComplete: boolean; provider: OAuthProviderId; isNewUser: boolean; operation: "signIn" | "link"; profileLoaded?: boolean; profile?: SessionProfileSummary | null };
export type OAuthResult = OAuthOk | { status: "cancelled" | "session-failed" | "redirecting"; message: string; provider: OAuthProviderId } | { status: "error"; message: string; provider?: OAuthProviderId };
const KEY = "qorvyna.oauth.next";
export function rememberPostLoginPath(next?: string | null) { if (next?.startsWith("/") && !next.startsWith("//")) sessionStorage.setItem(KEY, JSON.stringify({ path: next, at: Date.now() })); }
export function rememberedPostLoginPath(): string | null { try { const x = JSON.parse(sessionStorage.getItem(KEY) ?? "null"); return x?.at + 600000 > Date.now() && x.path?.startsWith("/") && !x.path.startsWith("//") ? x.path : null; } catch { return null; } }
export function clearOAuthFlowMarkers() { try { sessionStorage.removeItem(KEY); } catch {} }
export function postAuthPath(onboardingComplete: boolean, next?: string | null) { return postAuthDestination(next ?? rememberedPostLoginPath()); }
export function isOAuthCancelled(error: unknown) { return /cancel|denied/i.test(error instanceof Error ? error.message : String(error)); }
export function isQorvynaWebView() { return typeof window !== "undefined" && Boolean((window as any).__TAURI__ || (window as any).__TAURI_INTERNALS__); }
export function canUseNativeGoogleSignIn() { return false; }
export function describeNativeGoogleFailure() { return "Use the browser sign-in flow."; }
export function describeOAuthFailure(error: unknown, provider: OAuthProviderId) { return `Could not complete ${provider} sign-in. ${error instanceof Error ? error.message : "Please try again."}`; }

export async function completeAuthenticatedSession(userOverride?: { uid: string; getIdToken: (force?: boolean) => Promise<string> } | null, options?: { forceRefresh?: boolean }): Promise<{ uid: string; onboardingComplete: boolean; profileLoaded?: boolean; profile?: SessionProfileSummary | null }> {
  const result = await mintSessionCookie(userOverride as never, options);
  void fetch("/api/rpc", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ action: "record_security_event", event_type: "login", metadata: {} }) }).catch(() => {});
  return { uid: result.uid, onboardingComplete: result.onboarding_complete, profileLoaded: result.profile_loaded, profile: result.profile };
}

export async function startOAuthSignIn(provider: OAuthProviderId, options: { next?: string | null } = {}): Promise<OAuthResult> {
  rememberPostLoginPath(options.next);
  const next = options.next?.startsWith("/") && !options.next.startsWith("//") ? options.next : "/chat";
  const callback = new URL("/auth/callback", window.location.origin);
  callback.searchParams.set("next", next);
  const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: callback.toString(), queryParams: provider === "google" ? { prompt: "select_account" } : undefined } });
  if (error) return { status: "error", message: describeOAuthFailure(error, provider), provider };
  return { status: "redirecting", message: `Opening ${provider} sign-in. You will return to QORVYNA when it finishes.`, provider };
}

export async function startOAuthLink(provider: OAuthProviderId): Promise<OAuthResult> {
  const callback = new URL("/auth/callback", window.location.origin);
  callback.searchParams.set("next", "/settings?tab=account");
  const { error } = await supabase.auth.linkIdentity({ provider, options: { redirectTo: callback.toString(), queryParams: provider === "google" ? { prompt: "select_account" } : undefined } });
  if (error) return { status: "error", message: describeOAuthFailure(error, provider), provider };
  return { status: "redirecting", message: `Opening ${provider} to link your account.`, provider };
}
