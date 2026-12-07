// =============================================================================
// Provider definitions for the admin "Provider accounts" system (browser-safe).
//
// This module holds only static provider metadata — labels, default base URLs
// and key-shape hints — so the admin UI can render its provider selector
// without importing anything server-only. Validation and the live catalog
// probe live in the server-only sibling `@/lib/ai/providers`.
// =============================================================================

/** The provider families the admin panel can connect. */
export type ProviderType = "groq" | "openai" | "anthropic" | "google" | "arena" | "openai_compatible";

export const PROVIDER_TYPES: readonly ProviderType[] = ["groq", "openai", "anthropic", "google", "arena", "openai_compatible"];

/**
 * Arena AI API (platform.arena.ai). OpenAI-compatible at https://api.arena.ai/v1
 * with `Authorization: Bearer <key>`. `coding-router-preview` lets Arena Router
 * pick a model per request; any direct model ID from GET /v1/models can be used
 * instead (direct models need paid or promotional funds on the Arena workspace).
 */
export const ARENA_DEFAULT_BASE_URL = "https://api.arena.ai/v1";
export const ARENA_DEFAULT_MODEL = "coding-router-preview";

/**
 * Provider families an administrator can promote to the MAIN AI gateway. When
 * a main gateway is set, every AI request is sent to it first and the existing
 * providers (Cloudflare / Groq / dedicated endpoint) remain automatic fallback.
 */
export const MAIN_GATEWAY_PROVIDERS: readonly ProviderType[] = ["arena", "openai", "groq", "google", "openai_compatible"];

export function canBeMainGateway(type: string): boolean {
  return (MAIN_GATEWAY_PROVIDERS as readonly string[]).includes(type);
}

/** The default chat model used when a main-gateway account has no model set. */
export function defaultGatewayModel(type: string): string {
  return type === "arena" ? ARENA_DEFAULT_MODEL : "";
}

/** Model IDs are stored exactly as entered: 1–220 characters, no whitespace or control characters. */
export function sanitizeGatewayModel(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || id.length > 220 || /\s/.test(id) || /[\x00-\x1f]/.test(id)) return "";
  return id;
}

export type ProviderInfo = {
  type: ProviderType;
  label: string;
  description: string;
  defaultBaseUrl: string;
  /** How the API key is validated. */
  keyPattern: RegExp;
  keyHint: string;
  /** Whether the base URL must be supplied explicitly. */
  baseUrlRequired: boolean;
};

/** The supported providers, in the order the admin selector shows them. */
export const PROVIDERS: Record<ProviderType, ProviderInfo> = {
  groq: {
    type: "groq",
    label: "Groq",
    description: "Groq Cloud — multiple keys rotate through shared organization rate limits.",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    keyPattern: /^gsk_[A-Za-z0-9_-]{20,}$/,
    keyHint: "Starts with gsk_",
    baseUrlRequired: false,
  },
  openai: {
    type: "openai",
    label: "OpenAI (ChatGPT)",
    description: "OpenAI API — GPT / ChatGPT models through api.openai.com.",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPattern: /^sk-(?:proj-)?[A-Za-z0-9_-]{20,}$/,
    keyHint: "Starts with sk- (or sk-proj-)",
    baseUrlRequired: false,
  },
  anthropic: {
    type: "anthropic",
    label: "Anthropic (Claude)",
    description: "Anthropic API — Claude models through api.anthropic.com.",
    defaultBaseUrl: "https://api.anthropic.com",
    keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
    keyHint: "Starts with sk-ant-",
    baseUrlRequired: false,
  },
  google: {
    type: "google",
    label: "Google (Gemini)",
    description: "Google Generative Language API — Gemini models.",
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    // Google has two live Gemini API key formats and BOTH are valid:
    //   • legacy "Standard key": AIza + 35 key characters (39 total)
    //   • new "Auth key":        AQ. + key characters (length varies; new
    //     AI Studio keys default to it). A key must never be rejected because
    //     of its prefix — validation is a shape check only, and the key is
    //     stored and sent byte-for-byte exactly as entered.
    keyPattern: /^(?:AIza[0-9A-Za-z_-]{35}|AQ\.[A-Za-z0-9_.-]{30,120})$/,
    keyHint: "Starts with AIza (legacy) or AQ. (new Gemini auth key)",
    baseUrlRequired: false,
  },
  arena: {
    type: "arena",
    label: "Arena AI",
    description: "Arena AI API (platform.arena.ai) — OpenAI-compatible gateway. Can be made the main AI gateway.",
    defaultBaseUrl: ARENA_DEFAULT_BASE_URL,
    // Arena does not document a fixed key prefix, so only the shape is checked.
    keyPattern: /^[A-Za-z0-9_\-.]{20,}$/,
    keyHint: "Arena API key from platform.arena.ai → Keys (20+ characters, no spaces)",
    baseUrlRequired: false,
  },
  openai_compatible: {
    type: "openai_compatible",
    label: "Custom OpenAI-compatible",
    description: "Any OpenAI-compatible endpoint (OpenRouter, LM Studio, vLLM, a self-hosted server…).",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPattern: /^[A-Za-z0-9_\-.]{20,}$/,
    keyHint: "At least 20 characters, no spaces",
    baseUrlRequired: true,
  },
};

export function providerInfo(type: string): ProviderInfo | null {
  return PROVIDERS[type as ProviderType] ?? null;
}

export function isProviderType(value: unknown): value is ProviderType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PROVIDERS, value);
}

/** Normalize a provider base URL: strip trailing slashes. */
export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

/**
 * Provider-aware base URL normalization. Arena publishes TWO base URLs:
 * `https://api.arena.ai` is the Anthropic-format root, while the
 * OpenAI-compatible API QORVYNA calls lives at `https://api.arena.ai/v1`.
 * Saving the root (or a full `/chat/completions` URL) made every request hit
 * a non-existent path (`/models`, `/chat/completions`) and Arena answered
 * HTTP 400 — so the Arena host is always mapped to its `/v1` API.
 *
 * Self-hosted OpenAI-compatible endpoints get the same treatment in the other
 * direction: pasting `http://host:1234/v1/chat/completions` (the URL shown in
 * LM Studio & friends) must not produce catalog calls to
 * `.../chat/completions/models`, so the chat path suffix is stripped.
 */
export function normalizeProviderBaseUrl(type: string, value: string): string {
  const base = normalizeBaseUrl(value);
  if (!base) return base;
  if (type === "arena") {
    try {
      const url = new URL(base);
      if (url.hostname.toLowerCase() !== "api.arena.ai") return base;
      const path = url.pathname
        .replace(/\/+$/, "")
        .replace(/\/(chat\/completions|completions|responses|messages|models)$/i, "")
        .replace(/^\/anthropic(?=\/|$)/i, "")
        .replace(/\/+$/, "");
      return path === "" || path === "/v1" ? `${url.origin}/v1` : `${url.origin}${path}`;
    } catch {
      return base;
    }
  }
  if (type === "openai_compatible") {
    return base.replace(/\/(chat\/completions|completions|responses)$/i, "").replace(/\/+$/, "");
  }
  return base;
}

/** Last four characters of a key — the only form ever shown after storage. */
export function keyHint(key: string): string {
  return `…${key.slice(-4)}`;
}
