import "server-only";

import { privateSupabaseConfigured } from "@/lib/server/supabase-private";

type AuthUser = {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  banned_until?: string | null;
  is_sso_user?: boolean;
  created_at?: string;
  last_sign_in_at?: string | null;
};

type AuthSession = { access_token: string; refresh_token?: string; expires_at?: number; user: AuthUser };

function config() {
  const base = process.env.QORVYNA_SUPABASE_AUTH_URL?.trim().replace(/\/+$/, "");
  const key = process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base || !key) throw new Error("SUPABASE_AUTH_NOT_CONFIGURED");
  return { base, key };
}

export function supabaseAuthConfigured(): boolean {
  return privateSupabaseConfigured() && Boolean(process.env.QORVYNA_SUPABASE_AUTH_URL?.trim());
}

export async function authRequest<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  if (!/^\/(?:user|signup|token(?:\?.*)?|logout|recover|verify|admin\/users(?:\/[^/?]+)?(?:\?.*)?|admin\/users\?[^\s]*)$/.test(path)) {
    throw new Error("INVALID_AUTH_RESOURCE");
  }
  const { base, key } = config();
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  headers.set("Authorization", `Bearer ${accessToken || key}`);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${base}${path}`, { ...init, headers, cache: "no-store", signal: init.signal ?? AbortSignal.timeout(8000) });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof body.msg === "string" ? body.msg : typeof body.message === "string" ? body.message : "Authentication request failed.";
    const error = new Error(message) as Error & { code?: string; status?: number };
    error.code = typeof body.error_code === "string" ? body.error_code : typeof body.code === "string" ? body.code : "AUTH_ERROR";
    error.status = response.status;
    throw error;
  }
  return body as T;
}

export async function getAuthUser(accessToken: string): Promise<AuthUser> {
  return authRequest<AuthUser>("/user", {}, accessToken);
}

export async function verifyPasswordLogin(email: string, password: string): Promise<AuthUser> {
  const result = await authRequest<AuthSession>("/token?grant_type=password", { method: "POST", body: JSON.stringify({ email, password }) });
  return result.user;
}

export async function adminGetUser(id: string): Promise<AuthUser> {
  return authRequest<{ user: AuthUser }>(`/admin/users/${encodeURIComponent(id)}`).then((result) => result.user);
}

export async function adminUpdateUser(id: string, attributes: Record<string, unknown>): Promise<AuthUser> {
  return authRequest<{ user: AuthUser }>(`/admin/users/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(attributes) }).then((result) => result.user);
}

export async function adminDeleteUser(id: string): Promise<void> {
  await authRequest(`/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function adminListUsers(perPage = 500): Promise<{ users: AuthUser[] }> {
  return authRequest(`/admin/users?page=1&per_page=${Math.max(1, Math.min(perPage, 1000))}`);
}

export type { AuthSession, AuthUser };
