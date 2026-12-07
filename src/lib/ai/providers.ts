// =============================================================================
// Server-side provider verification for the admin "Provider accounts" system.
//
// A provider type knows what its API keys look like (so a mistyped key is
// rejected before it is encrypted and stored) and how to list the models the
// account can actually use — a real request to the provider's own catalog
// endpoint, never an invented list.
//
// The API key is validated here and encrypted before storage (see accounts.ts);
// it is never returned to the browser.
// =============================================================================

import "server-only";
import { parseModelCatalog } from "@/lib/ai/model-catalog";
import { sanitizeProviderDetail } from "@/lib/ai/provider-error";
import { RpcError } from "@/lib/server/errors";
import {
  normalizeProviderBaseUrl,
  providerInfo,
  sanitizeGatewayModel,
  type ProviderType,
} from "@/lib/ai/provider-types";
import { classifyGeminiStatus, geminiErrorFromException, geminiModelsUrl, geminiHeaders, parseGeminiError, verifyGeminiCredential, redactKey, type GeminiErrorCategory } from "@/lib/ai/gemini";

export type { ProviderInfo, ProviderType } from "@/lib/ai/provider-types";
export { PROVIDERS, PROVIDER_TYPES, normalizeBaseUrl, providerInfo } from "@/lib/ai/provider-types";

/** Trim + basic shape check; the provider-specific pattern is applied by `validateProviderKey`. */
function cleanKey(value: unknown): string {
  const key = typeof value === "string" ? value.trim() : "";
  return key.length >= 8 && !/\s/.test(key) ? key : "";
}

/** Validate a key for a provider type. Returns the cleaned key, or "" when invalid. */
export function validateProviderKey(type: string, value: unknown): string {
  const info = providerInfo(type);
  if (!info) return "";
  const key = cleanKey(value);
  if (!key) return "";
  return info.keyPattern.test(key) ? key : "";
}

export type ProviderErrorCategory =
  | "invalid_request"
  | "authentication"
  | "permission"
  | "model_not_found"
  | "rate_limit"
  | "quota"
  | "provider_unavailable"
  | "timeout"
  | "network"
  | "unknown";

export type ProviderProbeResult = {
  ok: boolean;
  /** Model IDs the provider reported for this account (empty when unreachable). */
  models: string[];
  error: string | null;
  status: number | null;
  /** Classified failure, so the admin console can explain WHY a test failed. */
  category: ProviderErrorCategory | null;
  /** True only when the provider accepted a real authenticated request. */
  verified: boolean;
  /** Sanitized upstream explanation (never a credential or header). */
  detail: string | null;
  /** The model the verification request actually used (Google only). */
  model_used: string | null;
  latency_ms: number | null;
};

function probeFailure(error: string): ProviderProbeResult {
  return { ok: false, models: [], error, status: null, category: "invalid_request", verified: false, detail: null, model_used: null, latency_ms: null };
}

/**
 * One real OpenAI-compatible chat request against a named model. Used by the
 * provider test when the endpoint's model list is missing or incomplete — the
 * same evidence the gateway itself accepts before routing to the model.
 */
async function probeOpenAICompatibleChat(baseUrl: string, apiKey: string, model: string): Promise<{ ok: boolean; status: number | null; detail: string; category: ProviderErrorCategory; latency_ms: number | null }> {
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 8, stream: false }),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const latency = Math.max(1, Date.now() - started);
    const body = await response.text().catch(() => "");
    if (!response.ok) {
      const classified = classifyHttpStatus(response.status, apiKey);
      const detail = body ? parseUpstreamDetail(body) : null;
      return { ok: false, status: response.status, detail: detail ?? classified.error, category: classified.category, latency_ms: latency };
    }
    let payload: { choices?: { message?: { content?: unknown } }[] } | null = null;
    try {
      payload = JSON.parse(body) as { choices?: { message?: { content?: unknown } }[] };
    } catch {
      return { ok: false, status: response.status, detail: "The endpoint returned an invalid chat response.", category: "invalid_request", latency_ms: latency };
    }
    const content = payload?.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content.trim() : Array.isArray(content) ? content.map((part) => typeof part === "object" && part && typeof (part as { text?: unknown }).text === "string" ? String((part as { text?: unknown }).text) : "").join("") : "";
    if (!text) return { ok: false, status: response.status, detail: "The endpoint answered the verification request with an empty response.", category: "invalid_request", latency_ms: latency };
    return { ok: true, status: response.status, detail: "Verified with a direct request to the configured model.", category: "invalid_request", latency_ms: latency };
  } catch (cause) {
    const isTimeout = cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError");
    return {
      ok: false,
      status: null,
      detail: isTimeout ? "The endpoint did not answer within 15 seconds." : sanitizeProviderDetail(cause instanceof Error ? cause.message : "The request to the endpoint failed."),
      category: isTimeout ? "timeout" : "network",
      latency_ms: Math.max(1, Date.now() - started),
    };
  }
}

/** HTTP status → category + a sanitized, useful message (no credential material). */
function classifyHttpStatus(status: number, apiKey = ""): { category: ProviderErrorCategory; error: string } {
  const category = classifyGeminiStatus(status);
  const messages: Record<number, string> = {
    400: "Invalid request — the provider rejected the endpoint or parameters (HTTP 400).",
    401: "Authentication failed — the provider rejected this API key (HTTP 401).",
    403: "Access denied — the key may lack permission or be restricted for this account (HTTP 403).",
    404: "Not found — the endpoint or model does not exist for this key (HTTP 404).",
    429: "Rate limit or quota exceeded (HTTP 429).",
  };
  const fallback = `The provider answered with status ${status}.`;
  return { category, error: redactKey(messages[status] ?? fallback, apiKey) };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

function basePath(base: string): string {
  try {
    return new URL(base).pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/**
 * Ask a provider which models this account can use — and, for Google, verify
 * the credential with a REAL authenticated generateContent request.
 *
 *   • OpenAI-compatible: `GET {base}/models` (Bearer).
 *   • Anthropic:         `GET {base}/v1/models` (x-api-key).
 *   • Google (Gemini):   `GET {base}/v1beta/models` (X-goog-api-key) followed
 *     by `POST {base}/v1beta/models/{model}:generateContent` — the documented
 *     authenticated request. The API key travels only in `X-goog-api-key`,
 *     byte-for-byte as stored; no Bearer header is ever sent, and no other
 *     model is substituted when the verification model fails.
 *
 *   • Arena AI:          `GET {base}/models` (Bearer) and, when a chat model is
 *     given, a real `POST {base}/chat/completions` with that model — the
 *     exact request the main gateway sends. `https://api.arena.ai` is mapped
 *     to its OpenAI-compatible `/v1` API first.
 *
 * The response is parsed with the same catalog parser the gateway uses — no
 * model IDs are invented. Results never contain the credential.
 */
export async function probeProvider(
  type: string,
  baseUrl: string,
  apiKey: string,
  options: { model?: string } = {},
): Promise<ProviderProbeResult> {
  const info = providerInfo(type);
  if (!info) return probeFailure("Unknown provider type.");

  const base = normalizeProviderBaseUrl(type, baseUrl);
  if (!base || !isHttpUrl(base)) {
    return probeFailure("The API base URL is not a valid http(s) address.");
  }
  const key = validateProviderKey(type, apiKey);
  if (!key) {
    return probeFailure(`That does not look like a ${info.label} API key (${info.keyHint}).`);
  }

  // --- Google Gemini: dedicated adapter path --------------------------------
  if (type === "google") {
    const started = Date.now();
    // 1. Catalog: proves the key authenticates, and lists real model IDs.
    const catalog = await listGeminiCatalog(base, key);
    if (!catalog.ok) {
      return {
        ok: false,
        models: [],
        error: catalog.error,
        status: catalog.status,
        category: catalog.category,
        verified: false,
        detail: catalog.detail,
        model_used: null,
        latency_ms: Math.max(1, Date.now() - started),
      };
    }
    // 2. A real authenticated generateContent request against the documented
    //    verification model — catalog reads alone cannot prove the key may
    //    generate. The model is never silently replaced when this fails.
    const verification = await verifyGeminiCredential({ baseUrl: base, apiKey: key });
    if (!verification.ok) {
      return {
        ok: false,
        models: catalog.models.map((model) => model.id),
        error: verification.detail ?? "Google rejected the generateContent verification request.",
        status: verification.status,
        category: verification.category,
        verified: false,
        detail: verification.detail,
        model_used: verification.model,
        latency_ms: Math.max(1, Date.now() - started),
      };
    }
    return {
      ok: true,
      models: catalog.models.map((model) => model.id),
      error: null,
      status: verification.status,
      category: null,
      verified: true,
      detail: null,
      model_used: verification.model,
      latency_ms: Math.max(1, Date.now() - started),
    };
  }

  // --- OpenAI-compatible / Anthropic: catalog probe (unchanged behaviour) ---
  let url = base;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (type === "anthropic") {
    const path = basePath(base).replace(/\/v1$/i, "");
    url = `${base.slice(0, base.length - basePath(base).length)}${path}/v1/models`;
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    url = `${base}/models`;
    headers.Authorization = `Bearer ${key}`;
  }

  try {
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(10_000), cache: "no-store" });
    const text = await response.text();
    if (!response.ok) {
      const classified = classifyHttpStatus(response.status, key);
      const detail = text ? parseUpstreamDetail(text) : null;
      // Self-hosted OpenAI-compatible servers often ship no /models endpoint.
      // When the admin named a chat model, verify with a REAL request to it —
      // a working endpoint must not be reported broken because it has no catalog.
      if (type === "openai_compatible" && sanitizeGatewayModel(options.model)) {
        const chatProbe = await probeOpenAICompatibleChat(base, key, sanitizeGatewayModel(options.model)!);
        if (chatProbe.ok) {
          return { ok: true, models: [], error: null, status: chatProbe.status, category: null, verified: true, detail: chatProbe.detail, model_used: sanitizeGatewayModel(options.model), latency_ms: chatProbe.latency_ms };
        }
        return { ok: false, models: [], status: chatProbe.status, error: `The model list could not be read (${classified.error}) and a direct request to ${sanitizeGatewayModel(options.model)} failed: ${chatProbe.detail}`, category: chatProbe.category, verified: false, detail: chatProbe.detail, model_used: sanitizeGatewayModel(options.model), latency_ms: chatProbe.latency_ms };
      }
      return {
        ok: false,
        models: [],
        status: response.status,
        error: detail ? `${classified.error} Provider said: ${detail}` : classified.error,
        category: classified.category,
        verified: false,
        detail,
        model_used: null,
        latency_ms: null,
      };
    }
    if (text.length > 2_000_000) return probeFailure("Provider catalog exceeds the 2 MB safety limit.");
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return probeFailure("The provider returned an invalid model catalog.");
    }
    const models = parseModelCatalog(payload).map((model) => model.id);
    if (!models.length) {
      // A 200 response with no usable model IDs: the same self-hosted case.
      if (type === "openai_compatible" && sanitizeGatewayModel(options.model)) {
        const chatProbe = await probeOpenAICompatibleChat(base, key, sanitizeGatewayModel(options.model)!);
        if (chatProbe.ok) {
          return { ok: true, models: [], error: null, status: chatProbe.status, category: null, verified: true, detail: chatProbe.detail, model_used: sanitizeGatewayModel(options.model), latency_ms: chatProbe.latency_ms };
        }
      }
      return probeFailure("The provider returned no usable model IDs.");
    }
    const chatModel = sanitizeGatewayModel(options.model);
    if (type === "arena" && chatModel) return verifyChatModel(base, key, chatModel, models);
    if (type === "openai_compatible" && chatModel && !models.includes(chatModel)) {
      // The catalog lists variant IDs only — verify the configured model with a
      // real request instead of failing on an exact-match technicality.
      const chatProbe = await probeOpenAICompatibleChat(base, key, chatModel);
      if (chatProbe.ok) {
        return { ok: true, models, error: null, status: response.status, category: null, verified: true, detail: `The model list does not include "${chatModel}" exactly, but a direct request to it succeeded.`, model_used: chatModel, latency_ms: chatProbe.latency_ms };
      }
      return { ok: false, models, status: chatProbe.status, error: `The model list does not include "${chatModel}" and a direct request failed: ${chatProbe.detail}`, category: "model_not_found", verified: false, detail: chatProbe.detail, model_used: chatModel, latency_ms: chatProbe.latency_ms };
    }
    return { ok: true, models, error: null, status: response.status, category: null, verified: true, detail: null, model_used: null, latency_ms: null };
  } catch (cause) {
    const isTimeout = cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError");
    return {
      ok: false,
      models: [],
      status: null,
      error: isTimeout
        ? "Could not reach the provider: the request timed out."
        : cause instanceof Error
          ? `Could not reach the provider: ${sanitizeProviderDetail(cause.message)}`
          : "Could not reach the provider.",
      category: isTimeout ? "timeout" : cause instanceof TypeError ? "network" : "unknown",
      verified: false,
      detail: null,
      model_used: null,
      latency_ms: null,
    };
  }
}

/**
 * A real OpenAI-compatible chat completion with the configured model — proves
 * the key can actually generate with it (catalog reads alone cannot). Used for
 * Arena, where the main gateway sends exactly this request.
 */
async function verifyChatModel(base: string, key: string, model: string, models: string[]): Promise<ProviderProbeResult> {
  const started = Date.now();
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 16, stream: false }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
    const text = await response.text();
    const latency = Math.max(1, Date.now() - started);
    if (!response.ok) {
      const classified = classifyHttpStatus(response.status, key);
      const detail = text ? parseUpstreamDetail(text) : null;
      const listed = models.some((id) => id.toLowerCase() === model.toLowerCase());
      const hint = listed ? "" : ` The model “${model}” is not in this key's model list — pick one from “Test connection” or use coding-router-preview.`;
      return {
        ok: false,
        models,
        status: response.status,
        error: `${classified.error}${detail ? ` Provider said: ${detail}` : ""}${hint}`,
        category: listed ? classified.category : response.status === 400 || response.status === 404 ? "model_not_found" : classified.category,
        verified: false,
        detail,
        model_used: model,
        latency_ms: latency,
      };
    }
    return { ok: true, models, error: null, status: response.status, category: null, verified: true, detail: null, model_used: model, latency_ms: latency };
  } catch (cause) {
    const isTimeout = cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError");
    return {
      ok: false,
      models,
      status: null,
      error: isTimeout ? "The chat test request timed out." : `Could not reach the provider: ${cause instanceof Error ? sanitizeProviderDetail(cause.message) : "network error"}`,
      category: isTimeout ? "timeout" : "network",
      verified: false,
      detail: null,
      model_used: model,
      latency_ms: null,
    };
  }
}

/** Sanitized first line of a provider's upstream error text (no credentials). */
function parseUpstreamDetail(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    const message = typeof parsed.error === "string" ? parsed.error : typeof parsed.error?.message === "string" ? parsed.error.message : typeof parsed.message === "string" ? parsed.message : "";
    return message ? sanitizeProviderDetail(message) : null;
  } catch {
    return null;
  }
}

/** Google catalog read through the dedicated Gemini auth (X-goog-api-key). */
async function listGeminiCatalog(base: string, key: string): Promise<{ ok: boolean; models: { id: string }[]; status: number | null; category: GeminiErrorCategory | null; error: string | null; detail: string | null }> {
  try {
    const response = await fetch(geminiModelsUrl(base), { headers: geminiHeaders(key), redirect: "error", signal: AbortSignal.timeout(10_000), cache: "no-store" });
    const text = await response.text();
    if (!response.ok) {
      const classified = parseGeminiError(response.status, text, key);
      return { ok: false, models: [], status: response.status, category: classified.category, error: classified.detail, detail: classified.detail };
    }
    if (text.length > 2_000_000) {
      return { ok: false, models: [], status: response.status, category: "unknown", error: "Google's model catalog exceeds the 2 MB safety limit.", detail: null };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, models: [], status: response.status, category: "unknown", error: "Google returned an invalid model catalog.", detail: null };
    }
    const models = parseModelCatalog(payload);
    if (!models.length) {
      return { ok: false, models: [], status: response.status, category: "unknown", error: "Google returned no usable model IDs.", detail: null };
    }
    return { ok: true, models, status: response.status, category: null, error: null, detail: null };
  } catch (cause) {
    const classified = geminiErrorFromException(cause, "models", key);
    return { ok: false, models: [], status: null, category: classified.category, error: classified.detail, detail: null };
  }
}

/** RpcError helper used by the storage layer so invalid input is rejected early. */
export function invalidProviderInput(detail: string): RpcError {
  return new RpcError("INVALID_PROVIDER", 400, detail);
}
