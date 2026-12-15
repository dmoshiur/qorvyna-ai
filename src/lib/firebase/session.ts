// QORVYNA's self-hosted Supabase Auth session adapter. The historical module
// path is kept temporarily so existing routes can migrate without weakening
// their authorization checks.
import "server-only";
import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { adminConfigured } from "@/lib/firebase/admin";
import { getAuthUser } from "@/lib/server/supabase-auth";

export const SESSION_COOKIE = "__session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
export type SessionUser = { uid: string; email: string | null; emailVerified: boolean; deviceId?: string; scopes?: string[] };
type TokenClaims = { exp?: number; email_verified?: boolean; app_metadata?: { providers?: string[] }; user_metadata?: Record<string, unknown> };

export function requiresVerifiedEmail(claims: TokenClaims): boolean {
  const providers = claims.app_metadata?.providers ?? [];
  return providers.includes("email") && claims.email_verified !== true;
}

function decode(token: string): TokenClaims & Record<string, unknown> {
  const part = token.split(".")[1];
  if (!part) throw new Error("INVALID_SESSION");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as TokenClaims & Record<string, unknown>;
}

export async function createSessionCookie(accessToken: string): Promise<string> {
  const user = await getAuthUser(accessToken);
  const claims = decode(accessToken);
  // Supabase access tokens do not consistently carry Firebase's
  // `email_verified` claim. Use the authenticated Auth user record as the
  // source of truth, or already-confirmed email accounts cannot mint sessions.
  const emailVerified = Boolean(user.email_confirmed_at || user.confirmed_at);
  if (requiresVerifiedEmail({ ...claims, email_verified: emailVerified, app_metadata: user.app_metadata })) {
    throw new Error("EMAIL_VERIFICATION_REQUIRED");
  }
  return accessToken;
}

export async function verifySession(token: string): Promise<SessionUser> {
  const claims = decode(token);
  if (typeof claims.exp === "number" && claims.exp * 1000 <= Date.now()) throw new Error("SESSION_EXPIRED");
  const user = await getAuthUser(token);
  const emailVerified = Boolean(user.email_confirmed_at || user.confirmed_at);
  if (requiresVerifiedEmail({ ...claims, email_verified: emailVerified, app_metadata: user.app_metadata })) {
    throw new Error("EMAIL_VERIFICATION_REQUIRED");
  }
  return { uid: user.id, email: user.email ?? null, emailVerified: Boolean(user.email_confirmed_at || user.confirmed_at) };
}

export const extractBearerToken = (header: string | null | undefined): string | null => {
  const match = header?.trim().match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
};
export async function verifyIdToken(token: string): Promise<SessionUser> { return verifySession(token); }

function extractCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    try { return decodeURIComponent(rest.join("=")); } catch { return rest.join("="); }
  }
  return null;
}

export async function getSessionUser(request?: Request): Promise<SessionUser | null> {
  if (!adminConfigured()) return null;
  const authorization = request?.headers.get("authorization") ?? (await headers()).get("authorization");
  const token = authorization !== null ? extractBearerToken(authorization) : request
    ? ((request as Partial<NextRequest>).cookies?.get?.(SESSION_COOKIE)?.value ?? extractCookie(request.headers.get("cookie"), SESSION_COOKIE))
    : (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try { return await verifySession(token); } catch { return null; }
}

export function sessionCookieOptions(req?: NextRequest) {
  const forwarded = req?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = (req?.headers.get("host") ?? req?.nextUrl.hostname ?? "").toLowerCase().replace(/:\d+$/, "");
  const secure = forwarded === "https" || req?.nextUrl.protocol === "https:" || (process.env.NODE_ENV === "production" && forwarded !== "http" && host !== "localhost" && host !== "127.0.0.1");
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: SESSION_MAX_AGE_SECONDS };
}
