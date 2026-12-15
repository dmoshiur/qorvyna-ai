// Provider account manager.
//
// Administrators can connect several provider credentials — multiple Groq keys
// (whose organization is not verified, so rate-limit windows are conservatively
// shared) and credentials for other providers (OpenAI, Anthropic, Google, any
// OpenAI-compatible endpoint). This module is the one place that knows about
// them:
//
//   • where the keys come from (environment + encrypted admin records),
//   • what each Groq account's limits currently are — read from the rate-limit
//     headers Groq returns on every response, never guessed,
//   • which Groq account a request should use, and which to try next when one
//     is limited, rejected or failing.
//
// Rotation is Groq-only: `groqAccounts()` feeds the rotation helpers below and
// the Groq client, while `listAccounts()` returns every connected account for
// the admin panel. Rate limits are shared across Groq credentials of unknown
// organization identity. Authentication failures remain key-specific;
// process-local state is not a substitute for a distributed organization-level
// quota service.
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Db } from "@/lib/firebase/admin";
import { privateSupabase, privateSupabaseConfigured, privateSupabaseRpc } from "@/lib/server/supabase-private";
import { canEncryptSecrets, decryptSecret, encryptSecret } from "@/lib/ai/image/config";
import { RpcError } from "@/lib/server/errors";
import {
  providerInfo,
  validateProviderKey,
  type ProviderType,
} from "@/lib/ai/providers";
import { canBeMainGateway, defaultGatewayModel, keyHint as providerKeyHint, normalizeProviderBaseUrl, sanitizeGatewayModel } from "@/lib/ai/provider-types";

export type ProviderAccount = {
  id: string;
  label: string;
  /** Which provider family this credential belongs to. */
  provider: ProviderType;
  /** API base URL (Groq accounts use the Groq default). */
  baseUrl: string;
  source: "env" | "admin";
  key: string;
  enabled: boolean;
  /** Chat model this account serves when it is the main gateway (admin accounts only). */
  model?: string;
  /** True when the administrator made this account the MAIN AI gateway. */
  main?: boolean;
};

type Window = {
  limitRequests: number | null;
  remainingRequests: number | null;
  requestsResetAt: number;
  limitTokens: number | null;
  remainingTokens: number | null;
  tokensResetAt: number;
  cooldownUntil: number;
  rateLimitHits: number;
  /** Consecutive transport/server failures for this model, and the pause they earned. */
  failures: number;
  failingUntil: number;
  observedAt: number;
};

type AccountState = {
  windows: Map<string, Window>;
  /** Account-wide pause (rejected key). */
  pausedUntil: number;
  invalid: boolean;
  lastError: string | null;
  lastErrorAt: number | null;
  lastOkAt: number | null;
  lastUsedAt: number;
  /** Requests in the last minute: [at, tokens]. */
  recent: Array<[number, number]>;
  requests: number;
  rotationsAway: number;
};

const INVALID_RETRY_MS = 10 * 60_000;
const MAX_COOLDOWN_MS = 10 * 60_000;
const ADMIN_CACHE_MS = 60_000;

let adminAccounts: ProviderAccount[] = [];
let adminLoadedAt = 0;
let adminLoading: Promise<void> | null = null;
const states = new Map<string, AccountState>();
// Organization identity is unknown: share all observed quota state rather than
// treating different keys as independent quota. This is per process only.
const sharedWindows = new Map<string, Window>();
let clock: () => number = () => Date.now();

function secret(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  return trimmed.length >= 8 ? trimmed : "";
}

export function accountIdForKey(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/** Keys from the environment: GROQ_API_KEY, GROQ_API_KEY_2 … _8, and GROQ_API_KEYS (comma separated). */
export function envAccounts(): ProviderAccount[] {
  const keys: string[] = [];
  const add = (value: string | undefined) => {
    const key = secret(value);
    if (key && !keys.includes(key)) keys.push(key);
  };
  add(process.env.GROQ_API_KEY);
  for (let i = 2; i <= 8; i += 1) add(process.env[`GROQ_API_KEY_${i}`]);
  for (const part of (process.env.GROQ_API_KEYS ?? "").split(",")) add(part);
  return keys.map((key, index) => ({
    id: accountIdForKey(key),
    label: index === 0 ? "Primary (environment)" : `Environment account ${index + 1}`,
    provider: "groq" as const,
    baseUrl: providerInfo("groq")!.defaultBaseUrl,
    source: "env" as const,
    key,
    enabled: true,
  }));
}

/** Every connected account, environment first. One entry per distinct key. */
export function listAccounts(): ProviderAccount[] {
  const seen = new Set<string>();
  const out: ProviderAccount[] = [];
  for (const account of [...envAccounts(), ...adminAccounts]) {
    if (seen.has(account.id)) continue;
    seen.add(account.id);
    out.push(account);
  }
  return out;
}

/**
 * The Groq accounts only. Rotation, quota windows and the Groq client work on
 * this subset — non-Groq credentials are never sent to the Groq API.
 */
export function groqAccounts(): ProviderAccount[] {
  return listAccounts().filter((account) => account.provider === "groq");
}

/**
 * The account the administrator made the MAIN AI gateway (e.g. Arena AI), or
 * null when none is set, it is disabled, or it has no model to call. Only
 * admin-registered accounts of a main-capable provider qualify.
 */
export function mainGatewayAccount(): ProviderAccount | null {
  return (
    listAccounts().find(
      (account) => account.source === "admin" && account.main === true && account.enabled && canBeMainGateway(account.provider) && Boolean(account.model),
    ) ?? null
  );
}

function state(id: string): AccountState {
  let current = states.get(id);
  if (!current) {
    current = { windows: sharedWindows, pausedUntil: 0, invalid: false, lastError: null, lastErrorAt: null, lastOkAt: null, lastUsedAt: 0, recent: [], requests: 0, rotationsAway: 0 };
    states.set(id, current);
  }
  return current;
}

function windowFor(id: string, model: string): Window {
  const account = state(id);
  let current = account.windows.get(model);
  if (!current) {
    current = { limitRequests: null, remainingRequests: null, requestsResetAt: 0, limitTokens: null, remainingTokens: null, tokensResetAt: 0, cooldownUntil: 0, rateLimitHits: 0, failures: 0, failingUntil: 0, observedAt: 0 };
    account.windows.set(model, current);
  }
  return current;
}

/** "2m59.56s", "7.66s", "1h2m3s", "450ms" or plain seconds → milliseconds. */
export function parseResetDuration(value: string | null | undefined): number | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  let total = 0;
  let matched = false;
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const amount = Number(match[1]);
    total += match[2] === "h" ? amount * 3_600_000 : match[2] === "m" ? amount * 60_000 : match[2] === "s" ? amount * 1000 : amount;
  }
  return matched ? Math.round(total) : null;
}

/** When this account can next serve `model`, or 0 when it can now. */
function availableAt(account: ProviderAccount, model: string, tokens: number, now: number): number {
  const current = state(account.id);
  let at = 0;
  if (current.pausedUntil > now) at = Math.max(at, current.pausedUntil);
  const window = current.windows.get(model);
  if (window) {
    if (window.cooldownUntil > now) at = Math.max(at, window.cooldownUntil);
    if (window.failingUntil > now) at = Math.max(at, window.failingUntil);
    if (window.remainingRequests !== null && window.remainingRequests <= 0 && window.requestsResetAt > now) at = Math.max(at, window.requestsResetAt);
    if (window.remainingTokens !== null && window.remainingTokens < tokens && window.tokensResetAt > now) {
      // A request larger than the whole per-minute allowance can never fit;
      // waiting does not help, so let the provider answer for itself.
      if (window.limitTokens === null || tokens <= window.limitTokens) at = Math.max(at, window.tokensResetAt);
    }
  }
  return at;
}

export type AccountChoice = { account: ProviderAccount | null; nextAvailableAt: number | null; considered: number };

/**
 * The account a request should use: among the accounts that can serve it now,
 * the one with the most token headroom, then the least recently used.
 */
export function selectAccount(model: string, estimatedTokens: number, exclude: ReadonlySet<string> = new Set()): AccountChoice {
  const now = clock();
  const candidates = groqAccounts().filter((account) => account.enabled && !exclude.has(account.id));
  let best: { account: ProviderAccount; headroom: number; used: number } | null = null;
  let soonest: number | null = null;
  for (const account of candidates) {
    const at = availableAt(account, model, estimatedTokens, now);
    if (at > now) {
      soonest = soonest === null ? at : Math.min(soonest, at);
      continue;
    }
    const window = state(account.id).windows.get(model);
    const fresh = window && window.tokensResetAt > now && window.remainingTokens !== null;
    const headroom = fresh ? (window.remainingTokens as number) : Number.MAX_SAFE_INTEGER;
    const used = state(account.id).lastUsedAt;
    if (!best || headroom > best.headroom || (headroom === best.headroom && used < best.used)) best = { account, headroom, used };
  }
  if (best) state(best.account.id).lastUsedAt = now;
  return { account: best?.account ?? null, nextAvailableAt: best ? null : soonest, considered: candidates.length };
}

/** Earliest moment any connected account can serve `model` again (null = now / unknown). */
export function nextAvailability(model: string, estimatedTokens = 0): number | null {
  const now = clock();
  let soonest: number | null = null;
  for (const account of groqAccounts().filter((item) => item.enabled)) {
    const at = availableAt(account, model, estimatedTokens, now);
    if (at <= now) return null;
    soonest = soonest === null ? at : Math.min(soonest, at);
  }
  return soonest;
}

/** Record the limits the provider reported on a response. */
export function observeHeaders(id: string, model: string, headers: Headers | null | undefined): void {
  if (!headers || typeof headers.get !== "function") return;
  const now = clock();
  const window = windowFor(id, model);
  const number = (name: string): number | null => {
    const raw = headers.get(name);
    if (raw === null || raw === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const limitRequests = number("x-ratelimit-limit-requests");
  const remainingRequests = number("x-ratelimit-remaining-requests");
  const limitTokens = number("x-ratelimit-limit-tokens");
  const remainingTokens = number("x-ratelimit-remaining-tokens");
  const resetRequests = parseResetDuration(headers.get("x-ratelimit-reset-requests"));
  const resetTokens = parseResetDuration(headers.get("x-ratelimit-reset-tokens"));
  if (limitRequests !== null) window.limitRequests = limitRequests;
  if (remainingRequests !== null) window.remainingRequests = remainingRequests;
  if (limitTokens !== null) window.limitTokens = limitTokens;
  if (remainingTokens !== null) window.remainingTokens = remainingTokens;
  if (resetRequests !== null) window.requestsResetAt = now + resetRequests;
  if (resetTokens !== null) window.tokensResetAt = now + resetTokens;
  if (remainingRequests !== null || remainingTokens !== null) window.observedAt = now;
}

export function markOk(id: string, model: string, tokens: number): void {
  const now = clock();
  const current = state(id);
  current.invalid = false;
  current.lastOkAt = now;
  current.requests += 1;
  current.recent = [...current.recent.filter(([at]) => now - at < 60_000), [now, Math.max(0, tokens)]];
  const window = windowFor(id, model);
  window.rateLimitHits = 0;
  window.failures = 0;
  window.failingUntil = 0;
}

/**
 * The provider said this account is limited for `model`. It is not selected
 * again until the provider's own retry time has passed; without one the pause
 * doubles on each consecutive limit (30 s, 60 s, … up to 10 min).
 */
export function markRateLimited(id: string, model: string, retryAfterMs: number | null, detail?: string): number {
  const now = clock();
  const window = windowFor(id, model);
  window.rateLimitHits += 1;
  const backoff = Math.min(MAX_COOLDOWN_MS, 30_000 * 2 ** (window.rateLimitHits - 1));
  const wait = retryAfterMs && retryAfterMs > 0 ? Math.min(retryAfterMs, 24 * 3_600_000) : backoff;
  window.cooldownUntil = now + wait;
  const current = state(id);
  current.lastError = `Rate limited${detail ? `: ${detail.slice(0, 160)}` : ""}`;
  current.lastErrorAt = now;
  current.rotationsAway += 1;
  return window.cooldownUntil;
}

/** The key was rejected. The account is skipped, then probed again later in case the rejection was temporary. */
export function markInvalid(id: string, detail: string): void {
  const now = clock();
  const current = state(id);
  current.invalid = true;
  current.pausedUntil = now + INVALID_RETRY_MS;
  current.lastError = `Credential rejected: ${detail.slice(0, 160)}`;
  current.lastErrorAt = now;
  current.rotationsAway += 1;
}

/**
 * Transport or server failure for one model on one account. A single failure
 * changes nothing (the caller's own retry policy handles it); from the third
 * consecutive failure the pair is rested briefly (2 s, 4 s, … 60 s) so other
 * accounts are preferred. Other models on the account are unaffected.
 */
export function markFailure(id: string, model: string, detail: string): void {
  const now = clock();
  const current = state(id);
  const window = windowFor(id, model);
  window.failures += 1;
  if (window.failures >= 3) window.failingUntil = now + Math.min(60_000, 2000 * 2 ** (window.failures - 3));
  current.lastError = detail.slice(0, 200);
  current.lastErrorAt = now;
  current.rotationsAway += 1;
}

/** Why no account can serve `model` right now. */
export function unavailableReason(model: string): "rate_limit" | "authentication" | "provider_unavailable" {
  const now = clock();
  const accounts = groqAccounts().filter((item) => item.enabled);
  let invalid = 0;
  for (const account of accounts) {
    const current = state(account.id);
    const window = current.windows.get(model);
    if (window && (window.cooldownUntil > now || (window.remainingRequests !== null && window.remainingRequests <= 0 && window.requestsResetAt > now) || (window.remainingTokens !== null && window.tokensResetAt > now && window.failingUntil <= now && current.pausedUntil <= now))) return "rate_limit";
    if (current.invalid && current.pausedUntil > now) invalid += 1;
  }
  return accounts.length > 0 && invalid === accounts.length ? "authentication" : "provider_unavailable";
}

export type AccountStatus = {
  id: string;
  label: string;
  provider: ProviderType;
  provider_label: string;
  base_url: string;
  source: "env" | "admin";
  key_hint: string;
  enabled: boolean;
  /** Chat model used when this account is the main gateway ("" = not applicable). */
  model: string;
  /** Whether this account is the MAIN AI gateway. */
  main: boolean;
  /** Whether this provider family can be promoted to the main gateway. */
  can_be_main: boolean;
  state: "ready" | "rate_limited" | "paused" | "invalid" | "disabled";
  available_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  last_ok_at: string | null;
  requests_last_minute: number;
  tokens_last_minute: number;
  requests_total: number;
  rotations_away: number;
  models: Array<{
    model: string;
    limit_requests: number | null;
    remaining_requests: number | null;
    limit_tokens: number | null;
    remaining_tokens: number | null;
    cooldown_until: string | null;
    observed_at: string | null;
  }>;
};

const iso = (value: number | null): string | null => (value ? new Date(value).toISOString() : null);

/** Admin view. Never includes a key — only its last four characters. */
export function accountStatuses(): AccountStatus[] {
  const now = clock();
  return listAccounts().map((account) => {
    const current = state(account.id);
    // Quota windows are only observed for Groq accounts; a non-Groq credential
    // must never inherit another provider's shared window state.
    const windows = account.provider === "groq" ? [...current.windows.entries()] : [];
    const recent = current.recent.filter(([at]) => now - at < 60_000);
    const cooling = windows.map(([, window]) => window.cooldownUntil).filter((at) => at > now);
    const failing = windows.map(([, window]) => window.failingUntil).filter((at) => at > now);
    const status: AccountStatus["state"] = !account.enabled ? "disabled" : current.invalid && current.pausedUntil > now ? "invalid" : cooling.length ? "rate_limited" : failing.length ? "paused" : "ready";
    const until = Math.max(current.pausedUntil > now ? current.pausedUntil : 0, ...cooling, ...failing, 0);
    return {
      id: account.id,
      label: account.label,
      provider: account.provider,
      provider_label: providerInfo(account.provider)?.label ?? account.provider,
      base_url: account.baseUrl,
      source: account.source,
      key_hint: providerKeyHint(account.key),
      enabled: account.enabled,
      model: account.model ?? "",
      main: account.main === true,
      can_be_main: account.source === "admin" && canBeMainGateway(account.provider),
      state: status,
      available_at: until ? iso(until) : null,
      last_error: current.lastError,
      last_error_at: iso(current.lastErrorAt),
      last_ok_at: iso(current.lastOkAt),
      requests_last_minute: recent.length,
      tokens_last_minute: recent.reduce((sum, [, tokens]) => sum + tokens, 0),
      requests_total: current.requests,
      rotations_away: current.rotationsAway,
      models: windows.map(([model, window]) => ({
        model,
        limit_requests: window.limitRequests,
        remaining_requests: window.requestsResetAt > now ? window.remainingRequests : null,
        limit_tokens: window.limitTokens,
        remaining_tokens: window.tokensResetAt > now ? window.remainingTokens : null,
        cooldown_until: window.cooldownUntil > now ? iso(window.cooldownUntil) : null,
        observed_at: iso(window.observedAt || null),
      })),
    };
  });
}

// ---------------------------------------------------------------------------
// Admin-registered accounts (encrypted at rest)
// ---------------------------------------------------------------------------

const COLLECTION = "provider_accounts";

/** Collection name of the admin-registered accounts (shared with sibling modules). */
export const PROVIDER_ACCOUNTS_COLLECTION = COLLECTION;

/** Load admin-registered accounts into memory (cached; safe to call on every request). */
export type SupabaseProviderAccountRow = {
  id: string; account_id: string; provider: string; label: string; base_url: string; api_key_encrypted: string; key_hint?: string;
  enabled?: boolean; model?: string; main?: boolean; main_model_doc_id?: string | null; created_at?: string; added_by?: string;
  last_test_at?: string | null; last_test_ok?: boolean | null; last_test_status?: number | null; last_test_category?: string | null;
  last_test_detail?: string | null; last_test_model?: string | null; last_test_latency_ms?: number | null; last_ok_at?: string | null; updated_at?: string;
};

async function supabaseProviderRows(query = "select=*"): Promise<SupabaseProviderAccountRow[]> {
  return privateSupabase<SupabaseProviderAccountRow[]>(`qorvyna_provider_accounts?${query}`);
}

// The application uses the private Supabase provider table in every configured
// deployment. Keep the Db adapter as a no-service fallback for isolated tests
// and local tooling, where callers explicitly supply an in-memory Db.
async function documentProviderRows(d: Db): Promise<SupabaseProviderAccountRow[]> {
  const snapshot = await d.collection(COLLECTION).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() ?? {}) })) as SupabaseProviderAccountRow[];
}

/** Load admin-registered accounts from the private Supabase key store. */
export async function ensureAccounts(d: Db | null | undefined, force = false): Promise<void> {
  if (!privateSupabaseConfigured() && !d) return;
  const now = Date.now();
  if (!force && now - adminLoadedAt < ADMIN_CACHE_MS) return;
  if (adminLoading) return adminLoading;
  adminLoading = (async () => {
    try {
      const rows = privateSupabaseConfigured()
        ? await supabaseProviderRows("select=id,account_id,provider,label,base_url,api_key_encrypted,enabled,model,main&order=created_at.asc")
        : await documentProviderRows(d!);
      const next: ProviderAccount[] = [];
      for (const row of rows) {
        const provider = providerInfo(String(row.provider ?? ""));
        if (!provider || !row.api_key_encrypted) continue;
        const key = secret(decryptSecret(row.api_key_encrypted));
        if (!key) continue;
        const baseUrl = normalizeProviderBaseUrl(provider.type, String(row.base_url ?? "")) || provider.defaultBaseUrl;
        next.push({
          id: String(row.account_id), label: String(row.label ?? `${provider.label} account`).slice(0, 60),
          provider: provider.type, baseUrl, source: "admin", key, enabled: row.enabled !== false,
          model: sanitizeGatewayModel(row.model) || defaultGatewayModel(provider.type), main: row.main === true,
        });
      }
      adminAccounts = next;
      adminLoadedAt = Date.now();
    } catch (error) {
      console.error("[QORVYNA] Supabase provider-key store unavailable", error instanceof Error ? error.name : "unknown");
      adminLoadedAt = Date.now() - ADMIN_CACHE_MS + 5_000;
    } finally { adminLoading = null; }
  })();
  return adminLoading;
}

export type StoredAccount = {
  doc_id: string; id: string; label: string; provider: ProviderType; provider_label: string; base_url: string; enabled: boolean;
  key_hint: string; created_at: string | null; readable: boolean; model: string; main_model_doc_id: string | null;
  main: boolean; can_be_main: boolean; last_test_at: string | null; last_test_ok: boolean | null; last_test_status: number | null;
  last_test_category: string | null; last_test_detail: string | null; last_test_model: string | null;
  last_test_latency_ms: number | null; last_ok_at: string | null;
};

function storedAccount(row: SupabaseProviderAccountRow): StoredAccount {
  const provider = providerInfo(String(row.provider ?? ""))?.type ?? "groq";
  return {
    doc_id: row.id, id: String(row.account_id ?? ""), label: String(row.label ?? "Provider account"), provider,
    provider_label: providerInfo(provider)?.label ?? provider,
    base_url: normalizeProviderBaseUrl(provider, String(row.base_url ?? "")) || providerInfo(provider)?.defaultBaseUrl || "",
    enabled: row.enabled !== false, key_hint: String(row.key_hint ?? ""), created_at: row.created_at ?? null,
    readable: Boolean(row.api_key_encrypted && decryptSecret(row.api_key_encrypted)),
    model: sanitizeGatewayModel(row.model) || defaultGatewayModel(provider), main: row.main === true,
    main_model_doc_id: row.main_model_doc_id ?? null, can_be_main: canBeMainGateway(provider),
    last_test_at: row.last_test_at ?? null, last_test_ok: typeof row.last_test_ok === "boolean" ? row.last_test_ok : null,
    last_test_status: typeof row.last_test_status === "number" ? row.last_test_status : null,
    last_test_category: row.last_test_category ?? null, last_test_detail: row.last_test_detail ?? null,
    last_test_model: row.last_test_model ?? null, last_test_latency_ms: row.last_test_latency_ms ?? null, last_ok_at: row.last_ok_at ?? null,
  };
}

export async function listStoredAccounts(d: Db): Promise<StoredAccount[]> {
  const rows = privateSupabaseConfigured() ? await supabaseProviderRows("select=*&order=created_at.asc") : await documentProviderRows(d);
  return rows.map(storedAccount);
}

export async function recordStoredAccountVerification(d: Db, docId: string, result: {
  ok: boolean; status: number | null; category: string | null; detail: string | null; model: string | null; latency_ms: number | null;
}, testedAt = new Date().toISOString()): Promise<void> {
  if (!privateSupabaseConfigured()) {
    await d.collection(COLLECTION).doc(docId).update({
      last_test_at: testedAt, last_test_ok: result.ok, last_test_status: result.status,
      last_test_category: result.category, last_test_detail: (result.detail ?? "").slice(0, 400),
      last_test_model: result.model, last_test_latency_ms: result.latency_ms,
      ...(result.ok ? { last_ok_at: testedAt } : {}), updated_at: testedAt,
    });
    return;
  }
  await privateSupabase(`qorvyna_provider_accounts?id=eq.${encodeURIComponent(docId)}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ last_test_at: testedAt, last_test_ok: result.ok, last_test_status: result.status,
      last_test_category: result.category, last_test_detail: (result.detail ?? "").slice(0, 400),
      last_test_model: result.model, last_test_latency_ms: result.latency_ms,
      ...(result.ok ? { last_ok_at: testedAt } : {}), updated_at: testedAt }),
  });
}

/** Encrypt before persistence; the encrypted value is never returned by admin APIs. */
export async function addStoredAccount(d: Db, input: { label: string; apiKey: string; addedBy: string; provider?: string; baseUrl?: string; model?: string }): Promise<{ doc_id: string; id: string }> {
  const provider = providerInfo(input.provider ?? "groq");
  if (!provider) throw new RpcError("INVALID_PROVIDER", 400, "That provider type is not supported.");
  const key = validateProviderKey(provider.type, input.apiKey);
  if (!key) throw new RpcError("INVALID_API_KEY", 400, `That does not look like a ${provider.label} API key (${provider.keyHint}).`);
  const baseUrl = input.baseUrl?.trim() ? normalizeProviderBaseUrl(provider.type, input.baseUrl) : provider.defaultBaseUrl;
  if (!baseUrl || !/^https?:\/\//.test(baseUrl)) throw new RpcError("INVALID_PROVIDER_BASE_URL", 400, "The API base URL must be a valid http(s) address.");
  if (provider.baseUrlRequired && !input.baseUrl?.trim()) throw new RpcError("INVALID_PROVIDER_BASE_URL", 400, `${provider.label} needs an explicit API base URL.`);
  if (!canEncryptSecrets()) throw new RpcError("SECRET_STORAGE_UNAVAILABLE", 503, "Set PROVIDER_SECRET_KEY so keys can be stored encrypted.");
  const rawModel = typeof input.model === "string" ? input.model.trim() : "";
  const model = rawModel ? sanitizeGatewayModel(rawModel) : defaultGatewayModel(provider.type);
  if (rawModel && !model) throw new RpcError("INVALID_PROVIDER_MODEL", 400, "The model ID must be between 1 and 220 characters with no spaces.");
  const id = accountIdForKey(key);
  if (listAccounts().some((account) => account.id === id) || (await listStoredAccounts(d)).some((account) => account.id === id)) throw new RpcError("ACCOUNT_EXISTS", 409, "This key is already connected.");
  const docId = randomUUID();
  const row: SupabaseProviderAccountRow = {
      id: docId, account_id: id, provider: provider.type, label: input.label.trim().slice(0, 60) || `${provider.label} account`,
      base_url: baseUrl, api_key_encrypted: encryptSecret(key), key_hint: providerKeyHint(key), enabled: true,
      ...(model ? { model } : {}), main: false, added_by: input.addedBy, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  const rows = privateSupabaseConfigured()
    ? await privateSupabase<SupabaseProviderAccountRow[]>("qorvyna_provider_accounts", {
      method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([row]),
    })
    : (await d.collection(COLLECTION).doc(docId).set(row), [row]);
  await ensureAccounts(d, true);
  return { doc_id: rows[0]?.id ?? docId, id };
}

export async function updateStoredAccount(d: Db, docId: string, patch: { label?: string; enabled?: boolean; model?: string }): Promise<void> {
  const rows = privateSupabaseConfigured()
    ? await privateSupabase<SupabaseProviderAccountRow[]>(`qorvyna_provider_accounts?select=provider,model&id=eq.${encodeURIComponent(docId)}&limit=1`)
    : await documentProviderRows(d).then((items) => items.filter((item) => item.id === docId));
  const row = rows[0];
  if (!row) throw new RpcError("NOT_FOUND", 404);
  let model: string | undefined;
  if (typeof patch.model === "string") {
    model = patch.model.trim() ? sanitizeGatewayModel(patch.model) : defaultGatewayModel(String(row.provider ?? ""));
    if (!model) throw new RpcError("INVALID_PROVIDER_MODEL", 400, "The model ID must be between 1 and 220 characters with no spaces.");
  }
  const update = {
      ...(typeof patch.label === "string" ? { label: patch.label.trim().slice(0, 60) || "Provider account" } : {}),
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(model !== undefined ? { model, main_model_doc_id: null } : {}), updated_at: new Date().toISOString(),
  };
  if (!privateSupabaseConfigured()) await d.collection(COLLECTION).doc(docId).update(update);
  else await privateSupabase(`qorvyna_provider_accounts?id=eq.${encodeURIComponent(docId)}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      ...update,
    }),
  });
  await ensureAccounts(d, true);
}

export async function setMainGateway(d: Db, docId: string | null, selectedModel?: string, modelDocId?: string): Promise<void> {
  const initialModel = selectedModel === undefined ? undefined : sanitizeGatewayModel(selectedModel);
  if (selectedModel !== undefined && !initialModel) throw new RpcError("INVALID_PROVIDER_MODEL", 400);
  if (!privateSupabaseConfigured()) {
    const rows = await documentProviderRows(d);
    const target = docId ? rows.find((item) => item.id === docId) : null;
    if (docId && !target) throw new RpcError("NOT_FOUND", 404);
    if (target && !canBeMainGateway(String(target.provider))) throw new RpcError("INVALID_PROVIDER", 400);
    let model = initialModel ?? "";
    let selectedModelDocId = "";
    if (target) {
      const accountId = String(target.account_id ?? "");
      const registered = (await import("@/lib/ai/provider-models")).listModelsForAccount(d, accountId);
      const models = await registered;
      const explicit = modelDocId ? models.find((item) => item.doc_id === modelDocId) : undefined;
      if (modelDocId && (!explicit || !explicit.enabled)) throw new RpcError("INVALID_PROVIDER_MODEL", 400);
      if (explicit) {
        model = explicit.model_id;
        selectedModelDocId = explicit.doc_id;
      } else if (String(target.provider) === "openai_compatible") {
        const selected = model
          ? models.find((item) => item.enabled && item.model_id === model)
          : models.find((item) => item.enabled);
        if (selected) {
          model = selected.model_id;
          selectedModelDocId = selected.doc_id;
        } else if (!model) {
          throw new RpcError("INVALID_PROVIDER_MODEL", 400, "Add a model before making this account the main gateway.");
        }
      } else {
        model ||= sanitizeGatewayModel(String(target.model ?? "")) || defaultGatewayModel(String(target.provider));
        if (model) selectedModelDocId = models.find((item) => item.enabled && item.model_id === model)?.doc_id ?? "";
      }
      if (!model) throw new RpcError("INVALID_PROVIDER_MODEL", 400, "Add a model before making this account the main gateway.");
    }
    for (const item of rows) {
      const isMain = item.id === docId;
      await d.collection(COLLECTION).doc(item.id).update({
        main: isMain,
        ...(isMain ? { enabled: true } : {}),
        ...(isMain ? { model, main_model_doc_id: selectedModelDocId || null } : { main_model_doc_id: null }),
      });
    }
    await ensureAccounts(d, true);
    return;
  }
  if (docId) {
    const rows = await privateSupabase<SupabaseProviderAccountRow[]>(`qorvyna_provider_accounts?select=id,account_id,provider,model&id=eq.${encodeURIComponent(docId)}&limit=1`);
    const target = rows[0];
    if (!target) throw new RpcError("NOT_FOUND", 404);
    if (!canBeMainGateway(target.provider)) throw new RpcError("INVALID_PROVIDER", 400, `${providerInfo(target.provider)?.label ?? "This provider"} cannot be the main AI gateway.`);
    if (modelDocId) {
      const models = await privateSupabase<Array<{ id: string; account_id: string; model_id: string; enabled: boolean }>>(`qorvyna_provider_models?select=id,account_id,model_id,enabled&id=eq.${encodeURIComponent(modelDocId)}&limit=1`);
      if (!models[0] || models[0].account_id !== target.account_id || models[0].enabled === false || !sanitizeGatewayModel(models[0].model_id)) throw new RpcError("INVALID_PROVIDER_MODEL", 400);
    }
  }
  try {
    await privateSupabaseRpc("qorvyna_set_main_gateway", { p_doc_id: docId, p_model: initialModel ?? "", p_model_doc_id: modelDocId ?? null });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.includes("NOT_FOUND")) throw new RpcError("NOT_FOUND", 404);
    if (code.includes("INVALID_PROVIDER_MODEL")) throw new RpcError("INVALID_PROVIDER_MODEL", 400);
    if (code.includes("INVALID_PROVIDER")) throw new RpcError("INVALID_PROVIDER", 400);
    throw error;
  }
  await ensureAccounts(d, true);
}

export async function removeStoredAccount(d: Db, docId: string): Promise<void> {
  if (!privateSupabaseConfigured()) {
    const rows = await documentProviderRows(d);
    if (!rows.some((item) => item.id === docId)) throw new RpcError("NOT_FOUND", 404);
    await d.collection(COLLECTION).doc(docId).delete();
    await ensureAccounts(d, true);
    return;
  }
  const rows = await privateSupabase<Array<{ id: string }>>(`qorvyna_provider_accounts?select=id&id=eq.${encodeURIComponent(docId)}&limit=1`);
  if (!rows[0]) throw new RpcError("NOT_FOUND", 404);
  await privateSupabase(`qorvyna_provider_accounts?id=eq.${encodeURIComponent(docId)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  await ensureAccounts(d, true);
}

export async function storedAccountCredentials(d: Db, docId: string): Promise<{ provider: ProviderType; baseUrl: string; key: string; model: string } | null> {
  const rows = privateSupabaseConfigured()
    ? await privateSupabase<SupabaseProviderAccountRow[]>(`qorvyna_provider_accounts?select=provider,base_url,api_key_encrypted,model&id=eq.${encodeURIComponent(docId)}&limit=1`)
    : await documentProviderRows(d).then((items) => items.filter((item) => item.id === docId));
  const data = rows[0];
  const provider = providerInfo(String(data?.provider ?? ""));
  if (!provider || !data?.api_key_encrypted) return null;
  const key = secret(decryptSecret(data.api_key_encrypted));
  if (!key) return null;
  return { provider: provider.type, baseUrl: normalizeProviderBaseUrl(provider.type, String(data.base_url ?? "")) || provider.defaultBaseUrl, key, model: sanitizeGatewayModel(data.model) || defaultGatewayModel(provider.type) };
}

export async function persistAccountStatus(d: Db): Promise<void> {
  const statuses = accountStatuses();
  if (!statuses.length) return;
  if (!privateSupabaseConfigured()) {
    const batch = d.batch();
    for (const status of statuses) batch.set(d.collection("provider_account_status").doc(status.id), { payload: status, updated_at: new Date().toISOString() }, { merge: true });
    await batch.commit();
    return;
  }
  await privateSupabase("qorvyna_provider_account_status?on_conflict=id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(statuses.map((status) => ({ id: status.id, payload: status, updated_at: new Date().toISOString() }))),
  }).catch(() => undefined);
}
export function resetAccountsForTests(options: { clock?: () => number; admin?: ProviderAccount[] } = {}): void {
  states.clear();
  sharedWindows.clear();
  adminAccounts = options.admin ?? [];
  adminLoadedAt = options.admin ? Date.now() : 0;
  clock = options.clock ?? (() => Date.now());
}
