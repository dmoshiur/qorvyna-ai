// Server-side AI configuration.
//
// QORVYNA runs a pool of collaborating models (see `@/lib/ai/models/registry`).
// GPT OSS 120B is the default; additional models are used only when the
// provider's live catalog confirms they are offered to this deployment and
// the user has them enabled (see `@/lib/ai/models/pool`). This module turns a
// model plus the server-side credential into an executable route. Credentials
// never leave the server.

import "server-only";

import type { Db } from "@/lib/firebase/admin";
import { GroqProvider, type AIProvider } from "@/lib/ai/groq";
import { createOpenAICompatibleProvider } from "@/lib/ai/openai";
import { OllamaProvider } from "@/lib/ai/ollama";
import { createGeminiProvider } from "@/lib/ai/gemini";
import { trustConfiguredTarget } from "@/lib/ai/trusted-targets";
import { CloudflareProvider, cloudflareCredentials, cloudflareConfigured } from "@/lib/ai/cloudflare";
import type { WorkloadTier } from "@/lib/ai/router";
import type { AIProviderName } from "@/lib/ai/provider-error";
import {
  QORVYNA_MODEL_BASE_URL,
  QORVYNA_MODEL_ID,
  QORVYNA_MODEL_LABEL,
  QORVYNA_MODEL_PROVIDER,
  QORVYNA_MODEL_PROVIDER_ID,
  dedicatedEndpointModelId,
  isQorvynaModelId,
} from "@/lib/ai/model";
import { DEFAULT_MODEL_KEY, modelLabel, type ModelSpec } from "@/lib/ai/models/registry";
import { ensureAccounts, groqAccounts, mainGatewayAccount, type ProviderAccount } from "@/lib/ai/accounts";
import { providerInfo } from "@/lib/ai/provider-types";

export type AIRouteTarget = {
  provider: AIProviderName;
  model: string;
  client: AIProvider;
  providerId?: string;
  tier?: WorkloadTier;
  contextTokens?: number;
};

/** Displayed defaults. Every role is the same model. */
export const AI_CONFIG = {
  general: { provider: QORVYNA_MODEL_PROVIDER, model: QORVYNA_MODEL_ID },
  coding: { provider: QORVYNA_MODEL_PROVIDER, model: QORVYNA_MODEL_ID },
} as const;

function secret(value: string | undefined): string {
  const key = value?.trim() ?? "";
  return key && !key.endsWith("...") && !key.includes("...") && !key.startsWith("YOUR-") && !key.startsWith("replace-with") ? key : "";
}

export type QorvynaModelStatus = {
  configured: boolean;
  provider: string;
  provider_id: string;
  model: string;
  label: string;
  /** Which server credential is in use. Never the credential itself. */
  credential: "GROQ_API_KEY" | "GPT_OSS_API_KEY" | "CLOUDFLARE_API_TOKEN" | "ADMIN_PROVIDER_ACCOUNT" | "none";
  endpoint: string;
};

/**
 * Cloudflare Workers AI route — null unless BOTH backend environment
 * variables are installed (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN).
 * The token never leaves this server.
 */
export function cloudflareRoute(): AIRouteTarget | null {
  const credentials = cloudflareCredentials();
  if (!credentials) return null;
  return {
    provider: "Cloudflare",
    providerId: "cloudflare",
    model: credentials.model,
    client: new CloudflareProvider(credentials),
    tier: "high",
  };
}

/**
 * The Groq / dedicated-endpoint route (existing providers, unchanged).
 *
 *   GROQ_API_KEY                       → Groq, QORVYNA_MODEL_ID          (default)
 *   GPT_OSS_API_KEY + GPT_OSS_BASE_URL → the same model on a dedicated
 *                                        OpenAI-compatible endpoint
 */
function hostedRoute(): AIRouteTarget | null {
  const dedicatedKey = secret(process.env.GPT_OSS_API_KEY);
  const dedicatedBase = process.env.GPT_OSS_BASE_URL?.trim() ?? "";
  if (dedicatedKey && dedicatedBase) {
    const model = dedicatedEndpointModelId(process.env.GPT_OSS_MODEL);
    return {
      provider: "OpenAI",
      providerId: "gpt-oss",
      model,
      client: createOpenAICompatibleProvider({ apiKey: dedicatedKey, baseUrl: dedicatedBase, label: QORVYNA_MODEL_LABEL, model }),
      tier: "high",
    };
  }
  const groqKey = hostedProviderKey() || dedicatedKey;
  if (!groqKey) return null;
  return {
    provider: QORVYNA_MODEL_PROVIDER,
    providerId: QORVYNA_MODEL_PROVIDER_ID,
    model: QORVYNA_MODEL_ID,
    client: new GroqProvider(groqKey, { pooled: true }),
    tier: "high",
  };
}

/**
 * The MAIN AI gateway chosen in Admin → AI → Provider accounts ("Make main"),
 * e.g. the Arena AI API. null when no account is set as main. The key comes
 * from the encrypted admin record (never an environment variable) and never
 * leaves this server. Arena is OpenAI-compatible (https://api.arena.ai/v1).
 */
/** Construct a route only from a server-loaded, enabled supported account. */
export function configuredAccountModelRoute(account: ProviderAccount, model: string, contextTokens?: number): AIRouteTarget | null {
  if (!account.enabled || !model || !["arena", "openai", "groq", "google", "openai_compatible"].includes(account.provider)) return null;
  const label = providerInfo(account.provider)?.label ?? account.label;
  return trustConfiguredTarget({
    provider: account.provider === "google" ? "Google" : account.provider === "groq" ? "Groq" : "OpenAI",
    providerId: account.provider,
    model,
    client: account.provider === "google"
      ? createGeminiProvider({ apiKey: account.key, baseUrl: account.baseUrl })
      : createOpenAICompatibleProvider({ apiKey: account.key, baseUrl: account.baseUrl, label: `${label} · ${model}`, model }),
    tier: "high",
    ...(contextTokens ? { contextTokens } : {}),
  });
}

export function mainGatewayRoute(): AIRouteTarget | null {
  const account = mainGatewayAccount();
  return account?.model ? configuredAccountModelRoute(account, account.model) : null;
}

/**
 * Routes used by the general service health check: hosted GPT OSS first,
 * Cloudflare second, and local Ollama only as an explicit last-resort health
 * signal. Agent-mode gateway selection is handled by the Agent model pool.
 */
/** Local Ollama route, opt-in and restricted to loopback endpoints. */
export function localOllamaRoute(): AIRouteTarget | null {
  if (process.env.QORVYNA_LOCAL_OLLAMA_ENABLED !== "true") return null;
  const baseUrl = process.env.QORVYNA_LOCAL_OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434";
  const model = process.env.QORVYNA_LOCAL_OLLAMA_MODEL?.trim() || "qwen3:8b";
  let hostname = "";
  try { hostname = new URL(baseUrl).hostname.toLowerCase(); } catch { return null; }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) return null;
  // Agent builds need enough prompt room for a real existing site plus the
  // design/code instructions. Qwen 3 8B supports this window comfortably on
  // the dedicated 32 GB workstation; keep an upper bound for safety.
  const contextTokens = Math.max(2048, Math.min(20480, Number(process.env.QORVYNA_LOCAL_OLLAMA_NUM_CTX) || 4096));
  return trustConfiguredTarget({ provider: "Ollama", providerId: "local-ollama", model, client: new OllamaProvider(baseUrl, model, { contextTokens }), tier: "high", contextTokens });
}

function configuredRoutes(): AIRouteTarget[] {
  const routes: AIRouteTarget[] = [];
  const push = (route: AIRouteTarget | null) => {
    if (route && !routes.some((existing) => existing.providerId === route.providerId && existing.model === route.model)) routes.push(route);
  };
  // Normal chat stays on the hosted GPT OSS route. Never let a configured
  // workstation Ollama model silently replace it. Agent mode adds its main
  // gateway (for example Arena) separately in models/pool.ts.
  push(hostedRoute());
  push(cloudflareRoute());
  // Opt-in and loopback-only; useful for local Agent fallback and diagnostics.
  push(localOllamaRoute());
  return routes;
}

/**
 * The PRIMARY executable route, or null when no credential is installed.
 * Cloudflare Workers AI leads when it is configured; otherwise this is the
 * existing Groq / dedicated-endpoint route exactly as before.
 */
export function qorvynaModelRoute(): AIRouteTarget | null {
  return configuredRoutes()[0] ?? null;
}

/** Server credential for the hosted provider, or "" when none is installed. */
export function hostedProviderKey(): string {
  // The first connected Groq account: the environment key when there is one,
  // otherwise an account the administrator registered. Non-Groq credentials
  // are never handed to the Groq client.
  return groqAccounts().find((account) => account.enabled)?.key ?? "";
}

/**
 * Executable route for one registered model, or null when this deployment has
 * no credential that can serve it. Cloudflare specs need the Cloudflare
 * credential; the default model is served by the hosted provider (or the
 * dedicated endpoint); every other model needs the hosted provider key.
 */
export function routeForModel(spec: ModelSpec): AIRouteTarget | null {
  if (spec.provider === "cloudflare") return cloudflareRoute();
  if (spec.key === DEFAULT_MODEL_KEY) return hostedRoute();
  const key = hostedProviderKey();
  if (!key) return null;
  return { provider: QORVYNA_MODEL_PROVIDER, providerId: QORVYNA_MODEL_PROVIDER_ID, model: spec.id, client: new GroqProvider(key, { pooled: true }), tier: "high", contextTokens: spec.contextTokens };
}

export function qorvynaModelStatus(): QorvynaModelStatus {
  const primary = qorvynaModelRoute();
  const gateway = mainGatewayAccount();
  if (primary && gateway && primary.providerId === gateway.provider && primary.model === gateway.model) {
    return {
      configured: true,
      provider: providerInfo(gateway.provider)?.label ?? gateway.label,
      provider_id: gateway.provider,
      model: primary.model,
      label: modelLabel(primary.model),
      credential: "ADMIN_PROVIDER_ACCOUNT",
      endpoint: gateway.baseUrl,
    };
  }
  if (primary?.providerId === "cloudflare") {
    return {
      configured: true,
      provider: "Cloudflare Workers AI",
      provider_id: "cloudflare",
      model: primary.model,
      label: modelLabel(primary.model),
      credential: "CLOUDFLARE_API_TOKEN",
      endpoint: "https://api.cloudflare.com/client/v4",
    };
  }
  if (primary?.providerId === "local-ollama") {
    return {
      configured: true,
      provider: "Ollama",
      provider_id: "local-ollama",
      model: primary.model,
      label: primary.model,
      credential: "none",
      endpoint: process.env.QORVYNA_LOCAL_OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434",
    };
  }
  const route = primary;
  const dedicated = route?.providerId === "gpt-oss";
  return {
    configured: Boolean(route),
    provider: dedicated ? "Dedicated GPT OSS endpoint" : QORVYNA_MODEL_PROVIDER,
    provider_id: route?.providerId ?? QORVYNA_MODEL_PROVIDER_ID,
    model: route?.model ?? QORVYNA_MODEL_ID,
    label: QORVYNA_MODEL_LABEL,
    credential: !route ? "none" : dedicated ? "GPT_OSS_API_KEY" : secret(process.env.GROQ_API_KEY) ? "GROQ_API_KEY" : "GPT_OSS_API_KEY",
    endpoint: dedicated ? "dedicated" : QORVYNA_MODEL_BASE_URL,
  };
}

const CONFIG_LOGGED = "__matrixAiConfigurationLogged";

export function logAIConfiguration(): void {
  const globalState = globalThis as Record<string, unknown>;
  if (globalState[CONFIG_LOGGED]) return;
  globalState[CONFIG_LOGGED] = true;
  const status = qorvynaModelStatus();
  console.info("[QORVYNA] AI configuration", {
    architecture: "collaborative model pool — admin main gateway (e.g. Arena AI) when set, then Cloudflare Workers AI when configured, then GPT OSS 120B; other models only when the provider catalog lists them",
    provider: status.provider,
    model: status.model,
    credential: status.configured ? "configured" : "missing",
    cloudflare: cloudflareConfigured() ? "configured" : "not-configured",
    main_gateway: mainGatewayAccount()?.provider ?? "none",
    fallback: configuredRoutes().length > 1 ? "enabled" : "single-provider",
  });
  // These legacy variables never select a model — say so once.
  for (const name of ["GROQ_CHAT_MODEL", "GROQ_CODING_MODEL", "GROQ_FAST_MODEL", "GPT_OSS_MODEL"] as const) {
    const value = process.env[name]?.trim();
    if (value && !isQorvynaModelId(value)) {
      console.warn(`[QORVYNA] ${name} is set to a different model and is ignored: models are chosen from the registry (default ${QORVYNA_MODEL_ID}).`);
    }
  }
}

/**
 * Executable normal-chat routes. Agent mode resolves its configured main
 * gateway in models/pool.ts; the user's model preferences are resolved there.
 */
export function createAIRoutes(_coding = false): AIRouteTarget[] {
  if (_coding) {
    const local = localOllamaRoute();
    return local ? [local] : [];
  }
  return configuredRoutes();
}

export function aiProviderConfigured(_coding = false): boolean {
  return createAIRoutes(_coding).length > 0;
}

/**
 * Async form kept for call sites that used to consult the database. Chat,
 * Agent, Code, Research, orchestrator and comparison turns all receive the
 * same single route; the mode only changes instructions and tools.
 */
export async function createAIRoutesFromDb(d?: Db | null, _coding = false): Promise<AIRouteTarget[]> {
  if (_coding) return createAIRoutes(true);
  await ensureAccounts(d);
  return createAIRoutes(false);
}

/** Website-building Agent work is pinned to the configured Arena main gateway. */
export async function resolveExecutionRoutes(d?: Db | null): Promise<{ routes: AIRouteTarget[] }> {
  await ensureAccounts(d);
  const arena = mainGatewayRoute();
  return { routes: arena?.providerId === "arena" ? [arena] : [] };
}

/**
 * Image understanding. GPT OSS 120B is a text model, and QORVYNA does not route
 * to any other model, so there is no vision route. Callers report
 * `VISION_NOT_SUPPORTED` instead of sending an image to a model that cannot
 * read it.
 */
export const VISION_SUPPORTED = false;

export class AIConfigurationError extends Error {
  constructor(public readonly coding: boolean = false) {
    super(`${QORVYNA_MODEL_LABEL} is not configured on this server`);
    this.name = "AIConfigurationError";
  }
}
