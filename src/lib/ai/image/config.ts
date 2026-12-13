// =============================================================================
// Image provider configuration — server-side only.
//
// SECURITY CONTRACT
//   · The API key is stored encrypted (AES-256-GCM) in
//     `system_settings/image_provider` and is NEVER returned to the browser.
//   · The public projection exposes only: configured, provider, model, last4.
//   · The browser calls QORVYNA; QORVYNA calls the configured image provider. The key is never in
//     client JS, localStorage, a NEXT_PUBLIC_ variable or the HTML source.
//   · Audit entries record that the configuration changed — never the key.
//
// If nothing is saved, TOGETHER_API_KEY from the environment is used.
// =============================================================================

import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Db } from "@/lib/firebase/admin";
import { privateSupabase } from "@/lib/server/supabase-private";
import { RpcError } from "@/lib/server/errors";
import { isRealSecret, type ImageProviderCredentials, type ImageProviderId } from "@/lib/ai/image/provider";
import { getImageProvider } from "@/lib/ai/image/registry";
import { TOGETHER_DEFAULT_MODEL } from "@/lib/ai/image/together-provider";
import { CLOUDFLARE_IMAGE_MODEL } from "@/lib/ai/image/cloudflare-provider";

const DOC_ID = "image_provider";

/** Public, browser-safe view. Contains no secret material. */
export type PublicImageProviderConfig = {
  configured: boolean;
  enabled: boolean;
  provider: ImageProviderId;
  provider_label: string;
  model: string;
  api_key_set: boolean;
  /** Last four characters only — enough to recognise which key is installed. */
  api_key_last4: string;
  source: "database" | "environment" | "none";
  updated_by: string;
  updated_at: string;
  available_models: Array<{ id: string; label: string }>;
};

// --- encryption --------------------------------------------------------------
// Reuses the deployment's existing secret material so no new env var is
// mandatory: the GitHub token key when present, otherwise the Firebase service
// account private key (both are already server-only secrets).
function encryptionSecret(): string {
  return (
    process.env.PROVIDER_SECRET_KEY?.trim() ||
    process.env.GITHUB_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    ""
  );
}

export function canEncryptSecrets(): boolean {
  return encryptionSecret().length >= 16;
}

function key(): Buffer {
  return createHash("sha256").update(encryptionSecret()).digest();
}

export function encryptSecret(value: string): string {
  if (!canEncryptSecrets()) throw new RpcError("SECRET_STORAGE_UNAVAILABLE", 500);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptSecret(value: string): string {
  const [version, ivRaw, tagRaw, dataRaw] = value.split(".");
  if (version !== "v1" || !ivRaw || !tagRaw || !dataRaw) return "";
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(ivRaw, "base64url"));
    decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(dataRaw, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

// --- storage -----------------------------------------------------------------
function asIso(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  const ts = value as { toDate?: () => Date };
  return typeof ts.toDate === "function" ? ts.toDate().toISOString() : "";
}

type StoredRecord = {
  enabled?: boolean;
  provider?: string;
  model?: string;
  api_key_encrypted?: string;
  api_key_last4?: string;
  account_id?: string;
  credentials_by_provider?: Partial<Record<ImageProviderId, { api_key_encrypted?: string; api_key_last4?: string; account_id?: string }>>;
  updated_by?: string;
  updated_at?: unknown;
};

async function readRecord(d: Db): Promise<StoredRecord> {
  void d;
  const rows = await privateSupabase<Array<{ payload?: StoredRecord }>>(`qorvyna_secret_records?select=payload&namespace=eq.image_provider&record_id=eq.${DOC_ID}&limit=1`);
  return rows[0]?.payload ?? {};
}

async function writeRecord(d: Db, record: StoredRecord): Promise<void> {
  void d;
  await privateSupabase("qorvyna_secret_records?on_conflict=namespace,record_id", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{ namespace: "image_provider", record_id: DOC_ID, payload: record, updated_at: new Date().toISOString() }]),
  });
}

function normalizeProvider(value: unknown): ImageProviderId {
  return value === "cloudflare" ? "cloudflare" : "together";
}

function defaultModelFor(provider: ImageProviderId): string {
  return provider === "cloudflare" ? CLOUDFLARE_IMAGE_MODEL : TOGETHER_DEFAULT_MODEL;
}

function chooseModel(provider: ImageProviderId, requested?: string): string {
  return getImageProvider(provider).models.some((item) => item.id === requested) ? requested! : defaultModelFor(provider);
}

function environmentCredentials(provider: ImageProviderId): ImageProviderCredentials | null {
  if (provider === "cloudflare") {
    const apiKey = (process.env.CLOUDFLARE_API_TOKEN ?? "").trim();
    const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID ?? "").trim();
    if (!isRealSecret(apiKey) || !/^[a-f0-9]{32}$/i.test(accountId)) return null;
    return { apiKey, accountId, model: process.env.CLOUDFLARE_IMAGE_MODEL?.trim() || CLOUDFLARE_IMAGE_MODEL };
  }
  const apiKey = (process.env.TOGETHER_API_KEY ?? "").trim();
  if (!isRealSecret(apiKey)) return null;
  return { apiKey, model: process.env.TOGETHER_IMAGE_MODEL?.trim() || TOGETHER_DEFAULT_MODEL };
}

function storedCredentials(record: StoredRecord, provider: ImageProviderId) {
  if (record.credentials_by_provider) return record.credentials_by_provider[provider] ?? null;
  if (normalizeProvider(record.provider) !== provider || !record.api_key_encrypted) return null;
  return { api_key_encrypted: record.api_key_encrypted, api_key_last4: record.api_key_last4, account_id: record.account_id };
}

/**
 * Resolve the credentials the server should use right now.
 * Priority: provider-specific encrypted Supabase record → matching env config.
 * A record saved for a provider that no longer exists (GLM) is left in the
 * database untouched but is never used: its key belongs to another service.
 */
export async function resolveImageCredentials(
  d: Db,
): Promise<{ provider: ImageProviderId; credentials: ImageProviderCredentials; source: "database" | "environment" } | null> {
  const record = await readRecord(d).catch(() => ({}) as StoredRecord);
  if (record.enabled === false) return null;
  const selectedProvider = normalizeProvider(record.provider ?? (environmentCredentials("cloudflare") ? "cloudflare" : "together"));
  const stored = storedCredentials(record, selectedProvider);
  if (stored?.api_key_encrypted) {
    const apiKey = decryptSecret(stored.api_key_encrypted);
    const accountId = stored.account_id?.trim() || (selectedProvider === "cloudflare" ? process.env.CLOUDFLARE_ACCOUNT_ID?.trim() : undefined);
    const credentials = { apiKey, model: record.model?.trim() || defaultModelFor(selectedProvider), ...(accountId ? { accountId } : {}) };
    if (isRealSecret(apiKey) && getImageProvider(selectedProvider).validate(credentials).ok) {
      return { provider: selectedProvider, credentials, source: "database" };
    }
  }
  const env = environmentCredentials(selectedProvider);
  if (env) return { provider: selectedProvider, credentials: { ...env, model: chooseModel(selectedProvider, record.model?.trim()) }, source: "environment" };
  const alternateProvider = selectedProvider === "cloudflare" ? "together" : "cloudflare";
  const alternate = environmentCredentials(alternateProvider);
  if (!alternate) return null;
  return { provider: alternateProvider, credentials: alternate, source: "environment" };
}

/** Is image generation usable at all? (configuration presence, not liveness) */
export async function isImageGenerationConfigured(d: Db): Promise<boolean> {
  return (await resolveImageCredentials(d)) !== null;
}

export type ImageGenerationStatus = "online" | "disabled" | "not-configured";

/**
 * Distinguish an intentionally disabled image provider (a record exists with
 * `enabled: false`) from one that was never provisioned, so the admin surface
 * can show a deliberate "Disabled by configuration" state rather than a
 * generic "Not configured" (review P0-3).
 */
export async function imageGenerationStatus(d: Db): Promise<ImageGenerationStatus> {
  const record = await readRecord(d).catch(() => ({}) as StoredRecord);
  if (record.enabled === false) return "disabled";
  return (await resolveImageCredentials(d)) ? "online" : "not-configured";
}

/** Admin-facing config view. Never includes the key. */
export async function getImageProviderConfigPublic(d: Db): Promise<PublicImageProviderConfig> {
  const record = await readRecord(d);
  const resolved = await resolveImageCredentials(d);
  const providerId = resolved?.provider ?? normalizeProvider(record.provider ?? "cloudflare");
  const provider = getImageProvider(providerId);
  const stored = storedCredentials(record, providerId);

  return {
    configured: resolved !== null,
    enabled: record.enabled !== false,
    provider: providerId,
    provider_label: provider.label,
    model: resolved?.credentials.model || chooseModel(providerId, record.model?.trim()),
    api_key_set: resolved !== null,
    api_key_last4: stored?.api_key_last4 ?? (resolved?.source === "environment" ? resolved.credentials.apiKey.slice(-4) : ""),
    source: resolved?.source ?? "none",
    updated_by: record.updated_by ?? "",
    updated_at: asIso(record.updated_at),
    available_models: [...provider.models],
  };
}

/**
 * Save the image provider configuration.
 * A blank `api_key` means "keep the existing key" — the admin never has to
 * re-enter a secret to change the model.
 */
export async function saveImageProviderConfig(
  d: Db,
  updaterUid: string,
  input: { provider?: string; model?: string; api_key?: string; account_id?: string; enabled?: boolean },
): Promise<PublicImageProviderConfig> {
  const providerId = normalizeProvider(input.provider);
  const provider = getImageProvider(providerId);
  const model = (input.model ?? "").trim() || defaultModelFor(providerId);
  if (model.length > 200) throw new RpcError("IMAGE_PROVIDER_MODEL_INVALID", 400);

  const record = await readRecord(d);
  const newKey = (input.api_key ?? "").trim();
  const credentialMap: NonNullable<StoredRecord["credentials_by_provider"]> = { ...(record.credentials_by_provider ?? {}) };
  // Migrate the single-provider record in place without dropping its key when
  // a different provider is selected.
  if (!record.credentials_by_provider && record.api_key_encrypted) {
    const previous = normalizeProvider(record.provider);
    credentialMap[previous] = { api_key_encrypted: record.api_key_encrypted, api_key_last4: record.api_key_last4, account_id: record.account_id };
  }
  const priorCredentials = credentialMap[providerId];
  let encrypted = priorCredentials?.api_key_encrypted ?? "";
  let last4 = priorCredentials?.api_key_last4 ?? "";
  const accountId = input.account_id?.trim() || (providerId === "cloudflare" ? process.env.CLOUDFLARE_ACCOUNT_ID?.trim() : undefined) || priorCredentials?.account_id;

  if (newKey) {
    const check = provider.validate({ apiKey: newKey, model, ...(accountId ? { accountId } : {}) });
    if (!check.ok) throw new RpcError(`IMAGE_PROVIDER_${check.code}`, 400);
    if (!canEncryptSecrets()) throw new RpcError("SECRET_STORAGE_UNAVAILABLE", 500);
    encrypted = encryptSecret(newKey);
    last4 = newKey.slice(-4);
    credentialMap[providerId] = { api_key_encrypted: encrypted, api_key_last4: last4, ...(accountId ? { account_id: accountId } : {}) };
  } else if (!encrypted && !environmentCredentials(providerId)) {
    throw new RpcError("IMAGE_PROVIDER_API_KEY_REQUIRED", 400);
  }

  await writeRecord(d, {
      enabled: input.enabled !== false,
      provider: providerId,
      model,
      ...(providerId === "cloudflare" && accountId ? { account_id: accountId } : {}),
      credentials_by_provider: credentialMap,
      updated_by: updaterUid,
      updated_at: new Date().toISOString(),
  });

  return getImageProviderConfigPublic(d);
}

/** Remove the stored key entirely (falls back to the environment, if any). */
export async function clearImageProviderKey(d: Db, updaterUid: string): Promise<PublicImageProviderConfig> {
  const record = await readRecord(d);
  const provider = normalizeProvider(record.provider);
  const credentialMap = { ...(record.credentials_by_provider ?? {}) };
  delete credentialMap[provider];
  await writeRecord(d, { ...record, credentials_by_provider: credentialMap, updated_by: updaterUid, updated_at: new Date().toISOString() });
  return getImageProviderConfigPublic(d);
}

/**
 * Run a REAL connection test. The result is never fabricated: "Connected" is
 * only ever returned after the provider answered a live request.
 */
export async function testImageProviderConfig(
  d: Db,
): Promise<{ ok: boolean; code: string; provider: string; model: string; latency_ms: number }> {
  const resolved = await resolveImageCredentials(d);
  if (!resolved) {
    return { ok: false, code: "NOT_CONFIGURED", provider: "", model: "", latency_ms: 0 };
  }
  const provider = getImageProvider(resolved.provider);
  const status = await provider.getStatus(resolved.credentials);
  return {
    ok: status.ok,
    code: status.code,
    provider: provider.label,
    model: resolved.credentials.model,
    latency_ms: status.latencyMs,
  };
}
