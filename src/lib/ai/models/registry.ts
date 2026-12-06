// =============================================================================
// QORVYNA model registry — the only place (with ./model.ts for the default)
// where language-model identifiers are written.
//
// What is and is not verified
//   • The identifiers below are the provider's published IDs. Whether a model
//     is actually offered to THIS deployment's account is never assumed: it is
//     checked against the provider's live model catalog at runtime
//     (src/lib/ai/models/pool.ts). A model that is not in the catalog is shown
//     as unavailable and is never sent a request.
//   • Context window: the catalog's reported value replaces the figure here
//     when the provider reports one.
//   • `tpm` is QORVYNA's own conservative scheduling budget (tokens per minute
//     per server instance), not a claim about the account's quota. Override
//     with QORVYNA_MODEL_TPM_<KEY> (e.g. QORVYNA_MODEL_TPM_QWEN3_32B=12000; the
//     earlier MATRIX_MODEL_TPM_<KEY> is still honoured). Real provider
//     rate-limit responses always take precedence (cool-down).
// =============================================================================

import { QORVYNA_MODEL_ID, QORVYNA_MODEL_LABEL, QORVYNA_MODEL_PUBLISHER } from "@/lib/ai/model";
import { brandEnv } from "@/lib/brand-env";

/** What a model is good at. Drives which responsibility it is given. */
export type ModelStrength = "planning" | "coding" | "review" | "reasoning" | "research" | "writing" | "fast";

/**
 * The role a model plays in the routing policy (see ../routing-policy.ts).
 *
 *   primary       normal conversation and coding answers — GPT OSS 120B
 *   fallback      takes over ONLY when the primary is unavailable — GPT OSS 20B
 *   artifact      multi-file / document generation — GLM 4.7 Flash
 *   specialist    optional extra capacity the user may enable
 *
 * The tier is what the resolver reads; it never guesses from the model name.
 */
export type ModelTier = "primary" | "fallback" | "artifact" | "specialist";

export type ModelSpec = {
  /** Stable key stored in user preferences (never the provider ID). */
  key: string;
  /** Provider model ID, exactly as the provider lists it. */
  id: string;
  /** Friendly name shown in Chat and Agent. */
  label: string;
  /** One-line plain description for the picker. */
  summary: string;
  provider: "groq" | "cloudflare";
  providerLabel: string;
  /** The organisation that published the model's weights (not the host). */
  publisher: string;
  contextTokens: number;
  maxOutputTokens: number;
  tpm: number;
  strengths: readonly ModelStrength[];
  /** How hidden reasoning is requested for this model family, if at all. */
  reasoning: "effort" | "format" | "none";
  streaming: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  /** Chat / Agent modes this model supports. */
  supportedModes: readonly string[];
  /** Lower = preferred coordinator (plans, reviews, writes the final answer). */
  coordinatorRank: number;
  /** Role in the routing policy. Drives artifact vs conversation selection. */
  tier: ModelTier;
};

const ALL_CHAT_MODES = ["general", "code", "study", "research", "health", "orchestrator", "agent"] as const;

export const DEFAULT_MODEL_KEY = "gpt-oss-120b";
/** The documented fallback when the primary is unavailable (Phase 5). */
export const FALLBACK_MODEL_KEY = "gpt-oss-20b";

/**
 * Cloudflare Workers AI (see src/lib/ai/cloudflare.ts). The id below is the
 * exact catalog id of the default `CLOUDFLARE_DEFAULT_MODEL`; additional
 * Cloudflare models join the registry the same way — exact id, verified
 * against the account's live model list at runtime, never assumed.
 */
export const CLOUDFLARE_MODEL_KEY = "glm-4.7-flash";
export const CLOUDFLARE_MODEL_ID = "@cf/zai-org/glm-4.7-flash";

export const MODEL_REGISTRY: readonly ModelSpec[] = [
  {
    key: DEFAULT_MODEL_KEY, id: QORVYNA_MODEL_ID, label: QORVYNA_MODEL_LABEL, summary: "Strongest all-rounder for planning, code and careful answers.",
    provider: "groq", providerLabel: "Groq", publisher: QORVYNA_MODEL_PUBLISHER, contextTokens: 131_072, maxOutputTokens: 16_384, tpm: 30_000,
    strengths: ["planning", "coding", "reasoning", "review", "writing"], reasoning: "effort", streaming: true, toolCalling: true, structuredOutput: true, supportedModes: ALL_CHAT_MODES, coordinatorRank: 1, tier: "primary",
  },
  {
    // Optional Cloudflare specialist; availability does not imply lower latency.
    key: CLOUDFLARE_MODEL_KEY, id: CLOUDFLARE_MODEL_ID, label: "GLM 4.7 Flash", summary: "Cloudflare Workers AI model for chat, code and structured answers.",
    provider: "cloudflare", providerLabel: "Cloudflare", publisher: "Zhipu AI", contextTokens: 131_072, maxOutputTokens: 8_192, tpm: 12_000,
    strengths: ["fast", "coding", "writing", "reasoning"], reasoning: "none", streaming: true, toolCalling: true, structuredOutput: true, supportedModes: ALL_CHAT_MODES, coordinatorRank: 6, tier: "artifact",
  },
  {
    key: "qwen3-32b", id: "qwen/qwen3-32b", label: "Qwen 3 32B", summary: "Step-by-step reasoning and code review.",
    provider: "groq", providerLabel: "Groq", publisher: "Alibaba Cloud", contextTokens: 131_072, maxOutputTokens: 8_192, tpm: 12_000,
    strengths: ["reasoning", "coding", "review"], reasoning: "format", streaming: true, toolCalling: true, structuredOutput: true, supportedModes: ALL_CHAT_MODES, coordinatorRank: 3, tier: "specialist",
  },
  {
    key: "llama-3.3-70b", id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B", summary: "Clear writing, research summaries and second opinions.",
    provider: "groq", providerLabel: "Groq", publisher: "Meta", contextTokens: 131_072, maxOutputTokens: 8_192, tpm: 12_000,
    strengths: ["writing", "research", "review", "coding"], reasoning: "none", streaming: true, toolCalling: true, structuredOutput: true, supportedModes: ALL_CHAT_MODES, coordinatorRank: 2, tier: "specialist",
  },
  {
    key: "gpt-oss-20b", id: "openai/gpt-oss-20b", label: "GPT OSS 20B", summary: "Quick drafts and small code tasks.",
    provider: "groq", providerLabel: "Groq", publisher: QORVYNA_MODEL_PUBLISHER, contextTokens: 131_072, maxOutputTokens: 8_192, tpm: 12_000,
    strengths: ["fast", "coding", "planning"], reasoning: "effort", streaming: true, toolCalling: true, structuredOutput: true, supportedModes: ALL_CHAT_MODES, coordinatorRank: 4, tier: "fallback",
  },
  {
    key: "llama-3.1-8b", id: "llama-3.1-8b-instant", label: "Llama 3.1 8B Instant", summary: "Very fast checks and short summaries.",
    provider: "groq", providerLabel: "Groq", publisher: "Meta", contextTokens: 131_072, maxOutputTokens: 8_192, tpm: 6_000,
    strengths: ["fast", "writing"], reasoning: "none", streaming: true, toolCalling: true, structuredOutput: true, supportedModes: ALL_CHAT_MODES, coordinatorRank: 5, tier: "specialist",
  },
];

const BY_KEY = new Map(MODEL_REGISTRY.map((spec) => [spec.key, spec]));
const normalizeId = (id: string) => id.trim().toLowerCase().replace(/^openai\//, "");
const BY_ID = new Map(MODEL_REGISTRY.map((spec) => [normalizeId(spec.id), spec]));

export function modelByKey(key: string | null | undefined): ModelSpec | null {
  return BY_KEY.get((key ?? "").trim()) ?? null;
}
/** Matches the provider ID (a dedicated host may omit the vendor prefix). */
export function modelById(id: string | null | undefined): ModelSpec | null {
  return BY_ID.get(normalizeId(id ?? "")) ?? null;
}
export function isRegisteredModelId(id: string | null | undefined): boolean {
  return modelById(id) !== null;
}
export function defaultModel(): ModelSpec {
  return BY_KEY.get(DEFAULT_MODEL_KEY)!;
}
/** Friendly label for a provider ID; unknown IDs are returned unchanged. */
export function modelLabel(id: string): string {
  return modelById(id)?.label ?? id;
}
/** Keep only known keys, de-duplicated, in registry order. */
export function sanitizeModelKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter((item): item is string => typeof item === "string"));
  const registered = MODEL_REGISTRY.filter((spec) => wanted.has(spec.key)).map((spec) => spec.key);
  const admin = [...wanted].filter((key) => /^admin-[a-f0-9]{24}$/.test(key));
  return [...admin, ...registered];
}
/** Scheduling budget, with the optional per-deployment override. */
export function modelTpm(spec: ModelSpec, env: Record<string, string | undefined> = process.env): number {
  const override = Number(brandEnv(`MODEL_TPM_${spec.key.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`, env));
  return Number.isFinite(override) && override >= 1000 ? Math.floor(override) : spec.tpm;
}

/** Every registered model that plays a given routing role. */
export function modelsByTier(tier: ModelTier): ModelSpec[] {
  return MODEL_REGISTRY.filter((spec) => spec.tier === tier);
}

/** The model the policy prefers for normal conversation (first `primary`). */
export function primaryConversationModel(): ModelSpec {
  return modelsByTier("primary")[0] ?? defaultModel();
}

/** The documented fallback for conversation when the primary is unavailable. */
export function fallbackConversationModel(): ModelSpec | null {
  return modelByKey(FALLBACK_MODEL_KEY) ?? modelsByTier("fallback")[0] ?? null;
}

/** The model the policy prefers for artifact/document generation. */
export function artifactModel(): ModelSpec | null {
  return modelsByTier("artifact")[0] ?? null;
}
