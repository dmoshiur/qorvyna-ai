// Transitional import path retained while the application moves from Firebase
// APIs to the self-hosted Supabase Auth + Postgres services. No Firebase Admin
// client is initialized here; all persistence/auth requests are local.
import "server-only";
import { Timestamp } from "@/lib/server/timestamp";
import type { Firestore } from "firebase-admin/firestore";
import { adminDeleteUser, adminGetUser, adminListUsers, adminUpdateUser, getAuthUser, supabaseAuthConfigured } from "@/lib/server/supabase-auth";
import { SupabaseDocumentStore } from "@/lib/server/supabase-document-store";

let cachedDb: Firestore | null = null;
export function adminConfigured(): boolean { return supabaseAuthConfigured(); }
export function adminDb(): Firestore {
  if (!adminConfigured()) throw new Error("SUPABASE_NOT_CONFIGURED");
  if (!cachedDb) cachedDb = new SupabaseDocumentStore() as unknown as Firestore;
  return cachedDb;
}

function asRecord(user: Awaited<ReturnType<typeof adminGetUser>>) {
  return {
    ...user,
    uid: user.id,
    displayName: typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : "",
    photoURL: typeof user.user_metadata?.avatar_url === "string" ? user.user_metadata.avatar_url : "",
    emailVerified: Boolean(user.email_confirmed_at || user.confirmed_at),
    disabled: Boolean(user.banned_until && Date.parse(user.banned_until) > Date.now()),
    customClaims: (user.app_metadata ?? {}) as Record<string, unknown>,
    metadata: { lastSignInTime: user.last_sign_in_at ?? null, creationTime: user.created_at ?? null },
    multiFactor: { enrolledFactors: (user as typeof user & { factors?: Array<{ id: string; factor_type: string; friendly_name?: string }> }).factors?.map((factor) => ({ uid: factor.id, factorId: factor.factor_type, displayName: factor.friendly_name })) ?? [] },
  };
}

export function adminAuth() {
  return {
    async getUser(uid: string) { return asRecord(await adminGetUser(uid)); },
    async verifyIdToken(token: string) {
      const user = await getAuthUser(token);
      const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
      return { ...payload, uid: user.id, sub: user.id, email: user.email, email_verified: Boolean(user.email_confirmed_at || user.confirmed_at), name: user.user_metadata?.full_name };
    },
    async setCustomUserClaims(uid: string, claims: Record<string, unknown>) {
      const current = await adminGetUser(uid);
      await adminUpdateUser(uid, { app_metadata: { ...(current.app_metadata ?? {}), ...claims } });
    },
    async updateUser(uid: string, attributes: { disabled?: boolean; displayName?: string; photoURL?: string; email?: string; password?: string }) {
      const body: Record<string, unknown> = {};
      if (attributes.disabled !== undefined) body.ban_duration = attributes.disabled ? "876000h" : "none";
      if (attributes.displayName !== undefined || attributes.photoURL !== undefined) {
        const current = await adminGetUser(uid);
        body.user_metadata = { ...(current.user_metadata ?? {}), ...(attributes.displayName !== undefined ? { full_name: attributes.displayName } : {}), ...(attributes.photoURL !== undefined ? { avatar_url: attributes.photoURL } : {}) };
      }
      if (attributes.email !== undefined) body.email = attributes.email;
      if (attributes.password !== undefined) body.password = attributes.password;
      return asRecord(await adminUpdateUser(uid, body));
    },
    async deleteUser(uid: string) { return adminDeleteUser(uid); },
    async revokeRefreshTokens(uid: string) { await adminUpdateUser(uid, { ban_duration: "876000h" }); },
    async listUsers(maxResults = 500) { const result = await adminListUsers(maxResults); return { users: result.users.map((user) => asRecord(user)) }; },
  };
}

export type Db = Firestore;
export function nowTs(): Timestamp { return Timestamp.now(); }
const MAX_DATE_MS = 8_640_000_000_000_000;
export function safeTimestampMillis(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "number") return Number.isFinite(value) && Math.abs(value) <= MAX_DATE_MS ? value : 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") { const n = Date.parse(value); return Number.isFinite(n) ? n : 0; }
  if (typeof value === "object") {
    const x = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number; _seconds?: number; nanoseconds?: number; _nanoseconds?: number };
    if (typeof x.toMillis === "function") return x.toMillis();
    if (typeof x.toDate === "function") return x.toDate().getTime();
    const seconds = x.seconds ?? x._seconds;
    if (typeof seconds === "number") return seconds * 1000 + ((x.nanoseconds ?? x._nanoseconds ?? 0) / 1e6);
  }
  return 0;
}
export function iso(value: unknown): string { const ms = safeTimestampMillis(value); return ms ? new Date(ms).toISOString() : ""; }
export function toTs(value: string | Date | Timestamp | undefined | null): Timestamp { return !value ? nowTs() : typeof value === "string" ? Timestamp.fromDate(new Date(value)) : value instanceof Date ? Timestamp.fromDate(value) : value; }
