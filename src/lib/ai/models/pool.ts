// The user's model pool: which registered models are really available on this
// deployment, and which of them the user has enabled.
//
// Availability is established from facts only:
//   configured  a server credential that can serve the model is installed
//   offered     the provider's live model catalog lists the model ID (or a
//               direct connectivity probe succeeded)
// Temporary discovery errors are NEVER cached as permanent unavailability.

import "server-only";
import { createHash } from "node:crypto";
import { adminDb, nowTs, type Db } from "@/lib/firebase/admin";
import { fetchModelCatalog } from "@/lib/ai/model-catalog";
import { QORVYNA_MODEL_BASE_URL } from "@/lib/ai/model";
import { ensureAccounts, mainGatewayAccount } from "@/lib/ai/accounts";
import { providerInfo } from "@/lib/ai/provider-types";
import { customRouteTargets } from "@/lib/server/provider-vault";
import {
  cloudflareConfigured,
  cloudflareCredentials,
  probeCloudflareCatalog,
  testCloudflareModel,
} from "@/lib/ai/cloudflare";
import { hostedProviderKey, mainGatewayRoute, routeForModel, type AIRouteTarget } from "@/lib/ai/config";
import {
  DEFAULT_MODEL_KEY,
  MODEL_REGISTRY,
  defaultModel,
  sanitizeModelKeys,
  type ModelSpec,
} from "@/lib/ai/models/registry";
import type { RouteIntent } from "@/lib/ai/routing-policy";
import { cooldownRemainingMs } from "@/lib/ai/orchestrator/scheduler";
import { AIProviderError, sanitizeProviderDetail } from "@/lib/ai/provider-error";
import {
  PROBE_STATE_LABEL,
  type ModelAvailability,
  type ModelDiagnosticError,
  type ModelProbeState,
  type ModelStatus,
  type PoolPreference,
} from "@/lib/ai/models/types";

export type { ModelAvailability, ModelDiagnosticError, ModelProbeState, ModelStatus, PoolPreference };

/** The most models that collaborate on a single request. */
export const MAX_ACTIVE_MODELS = 4;
const COLLECTION = "model_pools";

type Catalog = { ids: Map<string, number | undefined> } | { error: string; state: ModelProbeState } | null;
type IdCatalog =
  | { ids: Set<string> }
  | { error: string; state: ModelProbeState; status: number | null; code: string }
  | null;

type RuntimeModelHealth = {
  lastTestedAt: string | null;
  lastTestedOk: boolean | null;
  lastState: ModelProbeState | null;
  lastError: ModelDiagnosticError | null;
};

const runtimeHealth = new Map<string, RuntimeModelHealth>();

export async function recordModelProbeResult(
  modelKey: string,
  result: {
    ok: boolean;
    state: ModelProbeState;
    code: string;
    message: string;
    status: number | null;
    at?: string;
  },
): Promise<void> {
  const at = result.at ?? new Date().toISOString();
  const prev = runtimeHealth.get(modelKey);
  runtimeHealth.set(modelKey, {
    lastTestedAt: result.ok ? at : prev?.lastTestedAt ?? null,
    lastTestedOk: result.ok,
    lastState: result.state,
    lastError: result.ok
      ? null
      : { code: result.code, message: result.message, status: result.status, at },
  });
  // Verification must survive serverless instance changes and restarts. Failed
  // probes do not erase the most recent successful verification. Use a
  // transaction so a slow older request cannot overwrite a newer timestamp.
  if (result.ok) {
    try {
      const db = adminDb();
      const ref = db.collection("model_verifications").doc(modelKey);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const previous = snap.data()?.last_verified_at;
        if (typeof previous !== "string" || previous < at) tx.set(ref, { last_verified_at: at }, { merge: true });
      });
    } catch (error) {
      console.warn("[QORVYNA] Could not persist model verification", { modelKey, error: error instanceof Error ? error.name : "unknown" });
    }
  }
}

export function resetModelHealthForTests(): void {
  runtimeHealth.clear();
  cloudflareCatalogCache = null;
}

/**
 * Live connectivity probe for a registered model, used by "Refresh status".
 * Records the result so "Last verified" updates for every model, not just the
 * availability badges. Returns the probe outcome without throwing.
 */
export async function probeModelForRefresh(spec: ModelSpec): Promise<{ ok: boolean; state: ModelProbeState; code: string; message: string; status: number | null }> {
  const testedAt = new Date().toISOString();
  if (spec.provider === "cloudflare") {
    const creds = cloudflareCredentials();
    if (!creds) {
      await recordModelProbeResult(spec.key, { ok: false, state: "configuration_missing", code: "CLOUDFLARE_NOT_CONFIGURED", message: "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not configured on the server.", status: null, at: testedAt });
      return { ok: false, state: "configuration_missing", code: "CLOUDFLARE_NOT_CONFIGURED", message: "Cloudflare is not configured on the server.", status: null };
    }
    const result = await testCloudflareModel(creds, spec.id);
    await recordModelProbeResult(spec.key, { ok: result.ok, state: result.state, code: result.code, message: result.message, status: result.status, at: testedAt });
    return { ok: result.ok, state: result.state, code: result.code, message: result.message, status: result.status };
  }
  const route = routeForModel(spec);
  if (!route) {
    await recordModelProbeResult(spec.key, { ok: false, state: "configuration_missing", code: "PROVIDER_NOT_CONFIGURED", message: "No server credential is installed for this model.", status: null, at: testedAt });
    return { ok: false, state: "configuration_missing", code: "PROVIDER_NOT_CONFIGURED", message: "No server credential is configured for this model.", status: null };
  }
  const started = Date.now();
  try {
    const response = await route.client.chat({
      model: route.model,
      messages: [{ role: "user", content: "Reply with OK." }],
      maxTokens: 12,
      temperature: 0,
      signal: AbortSignal.timeout(15_000),
    });
    const ok = Boolean(response.content?.trim());
    const state: ModelProbeState = ok ? "available" : "temporarily_unavailable";
    const message = ok ? `${spec.label} responded cleanly.` : `${spec.label} returned an empty response.`;
    await recordModelProbeResult(spec.key, { ok, state, code: ok ? "OK" : "EMPTY_RESPONSE", message, status: 200, at: testedAt });
    return { ok, state, code: ok ? "OK" : "EMPTY_RESPONSE", message, status: 200 };
  } catch (error) {
    const state: ModelProbeState = error instanceof AIProviderError
      ? (error.code === "CLOUDFLARE_QUOTA_EXHAUSTED" || error.type === "billing" ? "out_of_capacity"
        : error.type === "authentication" ? (error.status === 403 ? "permission_denied" : "invalid_credentials")
        : error.type === "rate_limit" ? "rate_limited"
        : error.modelUnavailable ? "model_not_found"
        : "temporarily_unavailable")
      : "temporarily_unavailable";
    const code = error instanceof AIProviderError ? (error.code ?? error.type.toUpperCase()) : "PROVIDER_PROBE_FAILED";
    const message = error instanceof AIProviderError ? sanitizeProviderDetail(error.detail) : sanitizeProviderDetail(error instanceof Error ? error.message : "Connectivity check failed.");
    const status = error instanceof AIProviderError ? error.status ?? null : null;
    await recordModelProbeResult(spec.key, { ok: false, state, code, message, status, at: testedAt });
    return { ok: false, state, code, message, status };
  }
}

/** Live catalog for the hosted provider. null = no hosted credential. */
async function hostedCatalog(refresh = false): Promise<Catalog> {
  const key = hostedProviderKey();
  if (!key) return null;
  try {
    const result = await fetchModelCatalog({ baseUrl: QORVYNA_MODEL_BASE_URL, apiKey: key, provider: "Groq", refresh });
    return { ids: new Map(result.models.map((model) => [model.id.toLowerCase(), model.contextTokens])) };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 160) : "catalog request failed";
    const lower = message.toLowerCase();
    const state: ModelProbeState = /401|auth/.test(lower)
      ? "invalid_credentials"
      : /403|permission/.test(lower)
        ? "permission_denied"
        : /429|rate/.test(lower)
          ? "rate_limited"
          : "temporarily_unavailable";
    return { error: message, state };
  }
}

const CLOUDFLARE_CATALOG_TTL_MS = 5 * 60_000;
let cloudflareCatalogCache: { at: number; accountId: string; ids: Set<string> } | null = null;

/**
 * Live model list for this Cloudflare account (GET /ai/models/search).
 * null = Cloudflare is not configured.
 * Temporary lookup errors are NEVER cached as permanent unavailability.
 */
async function cloudflareCatalog(refresh = false): Promise<IdCatalog> {
  if (!cloudflareConfigured()) {
    cloudflareCatalogCache = null;
    return null;
  }
  const credentials = cloudflareCredentials();
  if (!credentials) {
    cloudflareCatalogCache = null;
    return null;
  }
  if (
    !refresh &&
    cloudflareCatalogCache &&
    cloudflareCatalogCache.accountId === credentials.accountId &&
    Date.now() - cloudflareCatalogCache.at < CLOUDFLARE_CATALOG_TTL_MS
  ) {
    return { ids: cloudflareCatalogCache.ids };
  }

  const probe = await probeCloudflareCatalog(credentials);
  if (probe.ok) {
    const ids = new Set(probe.models.map((model) => model.id.toLowerCase()));
    cloudflareCatalogCache = { at: Date.now(), accountId: credentials.accountId, ids };
    return { ids };
  }

  // Do NOT poison `cloudflareCatalogCache` on failures — next check or refresh
  // immediately retries Cloudflare cleanly.
  return { error: probe.message, state: probe.state, status: probe.status, code: probe.code };
}

function diagnosticHintFor(state: ModelProbeState, spec: ModelSpec): string | null {
  switch (state) {
    case "configuration_missing":
      return spec.provider === "cloudflare"
        ? "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server."
        : "Set GROQ_API_KEY (or dedicated endpoint credentials) on the server.";
    case "invalid_credentials":
      return spec.provider === "cloudflare"
        ? "Verify CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in Cloudflare Profile → API Tokens."
        : "Verify the provider API key on the server.";
    case "permission_denied":
      return spec.provider === "cloudflare"
        ? "Ensure the Cloudflare API token has Workers AI Read and Workers AI Edit permissions."
        : "Ensure the Groq API key has access to this model for this account.";
    case "model_not_found":
      return `Confirm the catalog model identifier (${spec.id}) is enabled on this account.`;
    case "out_of_capacity":
      return "Daily free quota or model capacity reached. Wait for reset (00:00 UTC) or retry shortly.";
    case "rate_limited":
      return "Provider rate limit active. Retry in a few moments.";
    case "temporarily_unavailable":
      return "Temporary upstream/network issue. Press Refresh status or Test connection to retry.";
    case "unavailable_for_account":
      return `This account's model catalog did not include this model. Check ${spec.providerLabel} account access or token permissions.`;
    default:
      return null;
  }
}

type AvailabilityEvaluation = {
  availability: ModelAvailability;
  contextTokens: number;
  statusCode: ModelProbeState;
  statusLabel: string;
  reason: string;
  lastTestedAt: string | null;
  lastError: ModelDiagnosticError | null;
  diagnosticHint: string | null;
};

function availabilityOf(spec: ModelSpec, catalog: Catalog, cfCatalog: IdCatalog): AvailabilityEvaluation {
  const isDefault = spec.key === DEFAULT_MODEL_KEY;
  const health = runtimeHealth.get(spec.key);
  const route = routeForModel(spec);
  if (!route) {
    return {
      availability: "not_configured",
      contextTokens: spec.contextTokens,
      statusCode: "configuration_missing",
      statusLabel: PROBE_STATE_LABEL.configuration_missing,
      reason: REASON.not_configured,
      lastTestedAt: health?.lastTestedAt ?? null,
      lastError: health?.lastError ?? null,
      diagnosticHint: diagnosticHintFor("configuration_missing", spec),
    };
  }

  // Cloudflare specs are verified against the account's own model list —
  // never against the Groq catalog, and never assumed.
  if (spec.provider === "cloudflare") {
    if (!cfCatalog) {
      return {
        availability: "not_configured",
        contextTokens: spec.contextTokens,
        statusCode: "configuration_missing",
        statusLabel: PROBE_STATE_LABEL.configuration_missing,
        reason: REASON.not_configured,
        lastTestedAt: health?.lastTestedAt ?? null,
        lastError: health?.lastError ?? null,
        diagnosticHint: diagnosticHintFor("configuration_missing", spec),
      };
    }
    if ("error" in cfCatalog) {
      // If a direct inference test (`POST /api/models/test`) recently succeeded,
      // honour that verified result when only catalog listing failed due to
      // missing Read scope (403). Never claim Ready on 401 invalid credentials!
      if (cfCatalog.state === "permission_denied" && health?.lastTestedOk) {
        return {
          availability: "available",
          contextTokens: spec.contextTokens,
          statusCode: "available",
          statusLabel: PROBE_STATE_LABEL.available,
          reason: "Verified via direct inference test (catalog read requires Workers AI Read permission).",
          lastTestedAt: health.lastTestedAt,
          lastError: null,
          diagnosticHint: diagnosticHintFor("permission_denied", spec),
        };
      }
      const catalogError: ModelDiagnosticError = {
        code: cfCatalog.code,
        message: cfCatalog.error,
        status: cfCatalog.status,
        at: new Date().toISOString(),
      };
      return {
        availability: "unverified",
        contextTokens: spec.contextTokens,
        statusCode: cfCatalog.state,
        statusLabel: PROBE_STATE_LABEL[cfCatalog.state] ?? PROBE_STATE_LABEL.temporarily_unavailable,
        reason: cfCatalog.error,
        lastTestedAt: health?.lastTestedAt ?? null,
        lastError: health?.lastError ?? catalogError,
        diagnosticHint: diagnosticHintFor(cfCatalog.state, spec),
      };
    }

    if (!cfCatalog.ids.has(spec.id.toLowerCase())) {
      // If a direct inference probe succeeded (e.g. account can run model even
      // if search omitted it), report available; otherwise unavailable_for_account.
      if (health?.lastTestedOk) {
        return {
          availability: "available",
          contextTokens: spec.contextTokens,
          statusCode: "available",
          statusLabel: PROBE_STATE_LABEL.available,
          reason: "Ready (verified via direct connectivity test).",
          lastTestedAt: health.lastTestedAt,
          lastError: null,
          diagnosticHint: null,
        };
      }
      return {
        availability: "not_offered",
        contextTokens: spec.contextTokens,
        statusCode: "unavailable_for_account",
        statusLabel: PROBE_STATE_LABEL.unavailable_for_account,
        reason: `This ${spec.providerLabel} account's model catalog did not include this model.`,
        lastTestedAt: health?.lastTestedAt ?? null,
        lastError: health?.lastError ?? null,
        diagnosticHint: diagnosticHintFor("unavailable_for_account", spec),
      };
    }

    // Listed in Cloudflare catalog — also check if the most recent direct
    // connectivity test explicitly failed (e.g. quota, invalid creds, 503).
    if (health?.lastTestedOk === false && health.lastState && health.lastError) {
      return {
        availability: health.lastState === "model_not_found" ? "not_offered" : "available",
        contextTokens: spec.contextTokens,
        statusCode: health.lastState,
        statusLabel: PROBE_STATE_LABEL[health.lastState],
        reason: health.lastError.message,
        lastTestedAt: health.lastTestedAt,
        lastError: health.lastError,
        diagnosticHint: diagnosticHintFor(health.lastState, spec),
      };
    }

    return {
      availability: "available",
      contextTokens: spec.contextTokens,
      statusCode: "available",
      statusLabel: PROBE_STATE_LABEL.available,
      reason: REASON.available,
      lastTestedAt: health?.lastTestedAt ?? null,
      lastError: health?.lastError ?? null,
      diagnosticHint: null,
    };
  }

  // The default model on a dedicated endpoint is not part of the hosted catalog.
  if (isDefault && route.providerId === "gpt-oss") {
    return {
      availability: "available",
      contextTokens: spec.contextTokens,
      statusCode: "available",
      statusLabel: PROBE_STATE_LABEL.available,
      reason: REASON.available,
      lastTestedAt: health?.lastTestedAt ?? null,
      lastError: health?.lastError ?? null,
      diagnosticHint: null,
    };
  }
  if (!catalog) {
    return {
      availability: "not_configured",
      contextTokens: spec.contextTokens,
      statusCode: "configuration_missing",
      statusLabel: PROBE_STATE_LABEL.configuration_missing,
      reason: REASON.not_configured,
      lastTestedAt: health?.lastTestedAt ?? null,
      lastError: health?.lastError ?? null,
      diagnosticHint: diagnosticHintFor("configuration_missing", spec),
    };
  }
  if ("error" in catalog) {
    // The catalog could not be read. The default model keeps working; nothing else is assumed.
    const avail: ModelAvailability = isDefault ? "available" : "unverified";
    const statusCode: ModelProbeState = isDefault ? "available" : catalog.state;
    return {
      availability: avail,
      contextTokens: spec.contextTokens,
      statusCode,
      statusLabel: PROBE_STATE_LABEL[statusCode],
      reason: isDefault ? REASON.available : catalog.error || REASON.unverified,
      lastTestedAt: health?.lastTestedAt ?? null,
      lastError: isDefault ? health?.lastError ?? null : { code: catalog.state.toUpperCase(), message: catalog.error, status: null, at: new Date().toISOString() },
      diagnosticHint: isDefault ? null : diagnosticHintFor(catalog.state, spec),
    };
  }
  const id = spec.id.toLowerCase();
  if (!catalog.ids.has(id)) {
    return {
      availability: "not_offered",
      contextTokens: spec.contextTokens,
      statusCode: "unavailable_for_account",
      statusLabel: PROBE_STATE_LABEL.unavailable_for_account,
      reason: REASON.not_offered,
      lastTestedAt: health?.lastTestedAt ?? null,
      lastError: health?.lastError ?? null,
      diagnosticHint: diagnosticHintFor("unavailable_for_account", spec),
    };
  }
  return {
    availability: "available",
    contextTokens: catalog.ids.get(id) ?? spec.contextTokens,
    statusCode: "available",
    statusLabel: PROBE_STATE_LABEL.available,
    reason: REASON.available,
    lastTestedAt: health?.lastTestedAt ?? null,
    lastError: health?.lastError ?? null,
    diagnosticHint: null,
  };
}

const REASON: Record<ModelAvailability, string> = {
  available: "Ready",
  not_configured: "No server credential is installed for this model.",
  not_offered: "The provider does not list this model for this account.",
  unverified: "The provider's model list could not be read, so this model is not used.",
};

/** Stable per-account/model key: changing the main model never silently changes a manual selection. */
export function adminMainModelKey(): string | null {
  const account = mainGatewayAccount();
  if (!account?.model) return null;
  return `admin-${createHash("sha256").update(`${account.id}\0${account.baseUrl}\0${account.model}`).digest("hex").slice(0, 24)}`;
}

const mainCatalogCache = new Map<string, { until: number; status: ModelStatus }>();
async function adminMainStatus(refresh = false): Promise<ModelStatus | null> {
  const account = mainGatewayAccount();
  const route = mainGatewayRoute();
  const key = adminMainModelKey();
  if (!account?.model || !route || !key) return null;
  const hit = mainCatalogCache.get(key);
  if (!refresh && hit && hit.until > Date.now()) return hit.status;
  let availability: ModelAvailability = "unverified";
  let state: ModelProbeState = "temporarily_unavailable";
  let reason = "The provider catalog could not be checked.";
  try {
    const catalog = await route.client.listModels?.();
    if (catalog) {
      const found = catalog.some((item) => item.id === account.model || (account.provider === "google" && item.id === account.model?.replace(/^models\//, "")));
      availability = found ? "available" : "not_offered";
      state = found ? "available" : "model_not_found";
      reason = found ? "Listed by the provider; test the connection to verify a response." : "The provider catalog does not list this model for this account.";
    }
  } catch { /* do not expose provider error bodies or credentials */ }
  const status: ModelStatus = {
    key, label: account.model, summary: "Administrator-selected main model", model_id: account.model,
    provider: providerInfo(account.provider)?.label ?? account.label, availability, reason, is_default: true,
    strengths: [], context_tokens: 0, max_output_tokens: 0, streaming: Boolean(route.client.streamChat),
    tool_calling: route.client.supportsToolCalls === true, structured_output: false, status_code: state,
    status_label: PROBE_STATE_LABEL[state], supported_modes: [], last_tested_at: null, last_error: null, diagnostic_hint: null,
  };
  mainCatalogCache.set(key, { until: Date.now() + (availability === "unverified" ? 10_000 : 60_000), status });
  if (mainCatalogCache.size > 50) mainCatalogCache.delete(mainCatalogCache.keys().next().value!);
  return status;
}

/** Every registered model with its real, current status. No credentials. */
export async function listModelStatus(opts: { refresh?: boolean } = {}): Promise<ModelStatus[]> {
  const [catalog, cfCatalog, persisted] = await Promise.all([
    hostedCatalog(opts.refresh), cloudflareCatalog(opts.refresh),
    (async () => {
      try {
        const db = adminDb();
        return await Promise.all(MODEL_REGISTRY.map(async (spec) => {
          const snap = await db.collection("model_verifications").doc(spec.key).get();
          const value = snap.data()?.last_verified_at;
          return typeof value === "string" ? value : null;
        }));
      } catch { return MODEL_REGISTRY.map(() => null); }
    })(),
  ]);
  // "Dedicated" describes the HOSTED route for the default model, so it must
  // not be inferred from the primary route (which may be Cloudflare).
  const dedicated = routeForModel(defaultModel())?.providerId === "gpt-oss";
  const registered: ModelStatus[] = MODEL_REGISTRY.map((spec, index) => {
    const evalResult = availabilityOf(spec, catalog, cfCatalog);
    const cooling = cooldownRemainingMs(spec.key);
    const rateLimited = evalResult.availability === "available" && cooling > 0;
    const statusCode: ModelProbeState = rateLimited ? "rate_limited" : evalResult.statusCode;
    return {
      key: spec.key,
      label: spec.label,
      summary: spec.summary,
      model_id: spec.id,
      provider: spec.key === DEFAULT_MODEL_KEY && dedicated ? "Dedicated endpoint" : spec.providerLabel,
      availability: evalResult.availability,
      reason: rateLimited
        ? `Rate-limited by the provider; resumes in about ${Math.ceil(cooling / 1000)}s.`
        : evalResult.reason,
      is_default: spec.key === DEFAULT_MODEL_KEY,
      strengths: [...spec.strengths],
      context_tokens: evalResult.contextTokens,
      max_output_tokens: spec.maxOutputTokens,
      streaming: spec.streaming,
      tool_calling: spec.toolCalling,
      structured_output: spec.structuredOutput,
      status_code: statusCode,
      status_label: PROBE_STATE_LABEL[statusCode],
      supported_modes: [...spec.supportedModes],
      last_tested_at: [evalResult.lastTestedAt, persisted[index]].filter((value): value is string => Boolean(value)).sort().at(-1) ?? null,
      last_error: evalResult.lastError,
      diagnostic_hint: evalResult.diagnosticHint,
    };
  });
  const main = await adminMainStatus(opts.refresh);
  return main ? [main, ...registered] : registered;
}

export async function getPoolPreference(d: Db, uid: string): Promise<PoolPreference> {
  try {
    const snap = await d.collection(COLLECTION).doc(uid).get();
    const data = snap.exists ? snap.data()! : null;
    if (!data) return { auto: true, enabled: [] };
    const enabled = sanitizeModelKeys(data.enabled);
    return { auto: data.auto !== false, enabled };
  } catch {
    return { auto: true, enabled: [] };
  }
}

export async function setPoolPreference(d: Db, uid: string, input: { auto: boolean; enabled: unknown }): Promise<PoolPreference> {
  await ensureAccounts(d);
  const enabled = sanitizeModelKeys(input.enabled).slice(0, MAX_ACTIVE_MODELS);
  if (Array.isArray(input.enabled) && input.enabled.length > 0 && enabled.length === 0) throw new Error("MODEL_UNAVAILABLE");
  // Only models that are really available can be enabled.
  const [statuses, previous] = await Promise.all([listModelStatus(), getPoolPreference(d, uid)]);
  const available = new Set(statuses.filter((model) => model.availability === "available").map((model) => model.key));
  if (!input.auto && enabled.some((key) => !available.has(key) && !previous.enabled.includes(key))) throw new Error("MODEL_UNAVAILABLE");
  const preference: PoolPreference = { auto: input.auto, enabled };
  await d.collection(COLLECTION).doc(uid).set({ ...preference, updated_at: nowTs() }, { merge: true });
  return preference;
}

export type ResolvedPool = {
  /** Executable routes, coordinator first. Empty when nothing is configured. */
  targets: AIRouteTarget[];
  auto: boolean;
  /** Enabled models that were skipped because they are not available now. */
  skipped: { key: string; label: string; reason: string }[];
  /** Which routing class produced this pool (Phase 5). */
  intent: RouteIntent;
  /** Why this class was chosen — shown in the execution steps verbatim. */
  reason: string;
  /** True when the user's own selection was honoured (no policy override). */
  manual: boolean;
  /**
   * Set when an unavailable manual selection is replaced by the default route.
   * The gateway reports the substitution.
   */
  degraded: { wanted: string; used: string; detail: string } | null;
};

export type ResolvePoolOptions = {
  /** Classification of this specific turn (see ../routing-policy.ts). */
  intent?: RouteIntent;
  /** Human explanation for the classification, forwarded to the UI steps. */
  reason?: string;
  /** Builds must never substitute a model the user did not enable. */
  strictSelection?: boolean;
};

/**
 * The models that may work on THIS request for this user.
 *
 * Automatic routing prefers GPT OSS 120B for all request classes, with
 * GPT OSS 20B and other available models as alternatives. Manual selection
 * is honoured and unavailable picks are reported.
 *
 * Availability is always taken from `listModelStatus()` (live provider
 * catalog), so a model is only ever scheduled when it can really answer.
 */
export async function resolvePool(
  d: Db | null,
  uid: string | null,
  override?: { auto?: boolean; enabled?: unknown } | null,
  options: ResolvePoolOptions = {},
): Promise<ResolvedPool> {
  await ensureAccounts(d);
  const statuses = await listModelStatus();
  const preference: PoolPreference = override && (override.auto !== undefined || override.enabled !== undefined)
    ? { auto: override.auto !== false, enabled: sanitizeModelKeys(override.enabled) }
    : d && uid ? await getPoolPreference(d, uid) : { auto: true, enabled: [] };
  const manual = !preference.auto;
  const intent: RouteIntent = options.intent ?? "conversation";
  const available = new Map(statuses.map((model) => [model.key, model]));
  // Issue 8: the user's own enabled custom providers route their traffic first
  // (their key, their quota). Strictly user-scoped inside the vault.
  const customTargets: AIRouteTarget[] = d && uid ? await customRouteTargets(d, uid).catch(() => []) : [];

  const routeFor = (key: string): AIRouteTarget | null => {
    const status = available.get(key);
    if (key === adminMainModelKey()) return status?.availability === "available" ? mainGatewayRoute() : null;
    const spec = MODEL_REGISTRY.find((model) => model.key === key);
    if (!status || !spec || status.availability !== "available") return null;
    const route = routeForModel(spec);
    return route ? { ...route, contextTokens: status.context_tokens } : null;
  };

  const targets: AIRouteTarget[] = [];
  const skipped: ResolvedPool["skipped"] = [];
  const degraded: ResolvedPool["degraded"] = null;

  if (manual) {
    // Manual selection: exactly the user's models, in the user's order.
    for (const key of preference.enabled) {
      const route = routeFor(key);
      if (route) {
        targets.push(route);
      } else {
        const spec = MODEL_REGISTRY.find((model) => model.key === key);
        const status = available.get(key);
        skipped.push({
          key,
          label: spec?.label ?? key,
          reason: status?.reason ?? "This model is not available on this deployment right now.",
        });
      }
    }
    // Manual selection is a strict allowlist: no unselected fallback or
    // user-provider route may be injected behind the user's back.
    return { targets: targets.slice(0, MAX_ACTIVE_MODELS), auto: false, skipped, intent, reason: options.reason ?? "Manual model selection", manual, degraded };
  }

  // Default to the primary model for all request classes. Cloudflare remains
  // an eligible alternative, not an unmeasured latency-based preference.
  const orderedKeys = MODEL_REGISTRY
    .slice()
    .sort((a, b) => {
      const order = { primary: 0, fallback: 1, artifact: 2, specialist: 3 };
      return order[a.tier] - order[b.tier] || a.coordinatorRank - b.coordinatorRank;
    })
    .map((spec) => spec.key);
  // The administrator's MAIN gateway (Admin → AI → Provider accounts →
  // "Make main", e.g. Arena AI) leads automatic routing; the registry models
  // stay behind it as fallback.
  const main = mainGatewayRoute();
  if (main) targets.push(main);
  for (const key of orderedKeys) {
    const route = routeFor(key);
    if (route) targets.push(route);
  }

  return {
    targets: (main ? [main, ...customTargets, ...targets.filter((target) => target !== main)] : [...customTargets, ...targets]).slice(0, MAX_ACTIVE_MODELS),
    auto: true,
    skipped,
    intent,
    reason: options.reason ?? "Automatic routing",
    manual,
    degraded,
  };
}
