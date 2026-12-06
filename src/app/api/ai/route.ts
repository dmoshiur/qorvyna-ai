import { resolveDaytonaCredentials } from "@/lib/server/daytona";
import { scrubSecrets } from "@/lib/agentops/governance";
import { explicitSandboxCommand, requestsSandboxExecution } from "@/lib/ai/sandbox-intent";
import type { SandboxOutput, SandboxResult } from "@/lib/server/conversation-sandbox";
import { cancelAgentTask } from "@/lib/server/agent-tasks";
import { classifyAgentOutput, requestsClarificationFirst, type PendingAgentTask } from "@/lib/ai/agent-execution";
// =============================================================================
// QORVYNA AI — AI Gateway (Next.js route handler — Firebase port)
//
// The ONLY way the frontend talks to an AI provider. Pipeline:
//   Auth → rate limit → PII redaction → safety classification → prompt/RAG
//   → the single QORVYNA model, GPT OSS 120B (src/lib/ai/config.ts); the
//     request class only changes prompts, tools and limits — never the model
//   → output validation → artifact parsing → store allowed response → return
//
// Actions:
//   POST { action: "chat", conversation_id?, is_temporary, message }
//   POST { action: "scan", storage_path }   (422: the model cannot read images)
//   POST { action: "health" }               (unauthenticated, configuration status only)
//
// Failure contract: failures return error codes — the gateway NEVER stores or
// returns a fabricated assistant reply.
// =============================================================================

import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminAuth, nowTs } from "@/lib/firebase/admin";
import { verifySession, type SessionUser } from "@/lib/firebase/session";
import { verifyDeviceCredential, DEVICE_TOKEN_PREFIX, deviceScopeResponse } from "@/lib/firebase/device-session";
import { redactPII, containsCredentials, leakedPII } from "@/lib/ai/pii";
import { classify } from "@/lib/ai/domain";
import { type AIMessage, type AIProvider, type AIProviderResponse } from "@/lib/ai/groq";
import { createAIRoutesFromDb, logAIConfiguration, type AIRouteTarget } from "@/lib/ai/config";
import { QORVYNA_MODEL_ID, QORVYNA_MODEL_LABEL } from "@/lib/ai/model";
import { completeWithModel, streamWithModel } from "@/lib/ai/executor";
import { resolvePool } from "@/lib/ai/models/pool";
import { classifyRoute } from "@/lib/ai/routing-policy";
import { modelLabel } from "@/lib/ai/models/registry";
import { planCollaboration } from "@/lib/ai/orchestrator/plan";
import { completeWithFallback, runCollaboration, separateAnswers, streamWithFallback } from "@/lib/ai/orchestrator/run";
import { AIProviderError, logGatewayFailure, logProviderFailure, providerPublicCode } from "@/lib/ai/provider-error";
import { stripReasoningContent } from "@/lib/ai/reasoning";
import { formatAttachmentContext, isCodingRequest, safeAgentPath, type AgentFile, type ChatMode, type TextAttachment } from "@/lib/ai/agent";
import type { WorkingStep } from "@/lib/chat-messages";
import { detectBuildIntent, shouldRunBuildPipeline } from "@/lib/ai/build-intent";
import { requestChatMode, agentHandoffReason, isConversationMode } from "@/lib/ai/execution-policy";
import { isReplaceableReply, nextReplyVersions, type ReplyVersion } from "@/lib/server/chat-messages";
import { computeAnalytics } from "@/lib/ai/pipeline";
import { generateImage, imageErrorCode } from "@/lib/ai/image/generate";
import { isImageGenerationConfigured } from "@/lib/ai/image/config";
import { buildModeSystemMessages, validateOutput, buildSummaryPrompt } from "@/lib/ai/prompts";
import { identityAnswer, identityLanguage, identityQuestion, personaInPlay, routingFromTargets } from "@/lib/ai/identity";
import { isModelLane, isStrategy, type ExplainStyle, type StudyLevel } from "@/lib/ai/modes";
import { decideRoute, planOrchestrator } from "@/lib/ai/router";
import { isThemeIntent, THEME_GALLERY_REPLY_BN, THEME_GALLERY_REPLY_EN } from "@/lib/theme-intent";
import { agentOpsComposeOnEvent, agentOpsHandle, agentOpsStart, getServerAgentOps } from "@/lib/agentops/server";
import { validateImageUpload } from "@/lib/ai/upload-validation";
import { ragSearch } from "@/lib/server/rpc";
import { downloadImage } from "@/lib/server/cloudinary";
import { descDoc } from "@/lib/server/sort";
import { executeAgentTool, modelCallableTools, recordAgentToolSelection } from "@/lib/server/tool-gateway";
import { mutationCsrfResponse } from "@/lib/server/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Sanitized, user-safe description of the LAST provider failure after every
 * configured route was tried. Never includes request content or credentials. */
function providerDiagnostic(error: unknown, routesTried: number): { diagnostic?: { provider: string; model: string; type: string; status: number | null; detail: string; routes_tried: number } } {
  if (!(error instanceof AIProviderError)) return {};
  return { diagnostic: { provider: error.provider, model: error.model, type: error.type, status: error.status, detail: error.detail.slice(0, 180), routes_tried: routesTried } };
}

/** Human-readable reason a fallback took over (quota exhaustion is called out). */
function fallbackReason(error: unknown, to: AIRouteTarget): string {
  if (error instanceof AIProviderError && error.code === "CLOUDFLARE_QUOTA_EXHAUSTED") {
    return `Cloudflare free quota exhausted for today (resets 00:00 UTC) — continuing with ${modelLabel(to.model)}`;
  }
  return `Continuing with ${modelLabel(to.model)}`;
}

// High ceilings so QORVYNA does not invent a product quota. Real provider
// 429s still surface as AI_PROVIDER_RATE_LIMITED.
const RATE_LIMITS: Record<string, { perMinute: number; perDay: number }> = {
  chat: { perMinute: 120, perDay: 5000 },
  scan: { perMinute: 30, perDay: 500 },
  summary: { perMinute: 40, perDay: 1000 },
};

type Db = ReturnType<typeof adminDb>;

function json(obj: unknown, status = 200, requestId?: string) {
  return NextResponse.json(obj, {
    status,
    headers: requestId ? { "X-QORVYNA-Request-ID": requestId } : undefined,
  });
}

function providerStatus(error: unknown): number {
  if (error instanceof AIProviderError) {
    if (error.type === "invalid_request") return 400;
    if (error.type === "timeout") return 504;
    if (error.type === "provider_unavailable" || error.type === "rate_limit" || error.type === "billing") return 503;
  }
  return 502;
}

function requestIdFrom(body: Record<string, unknown>): string {
  const value = typeof body.request_id === "string" ? body.request_id.trim() : "";
  return /^[a-zA-Z0-9._:-]{8,100}$/.test(value) ? value : crypto.randomUUID();
}

async function claimRequest(d: Db, userId: string, requestId: string): Promise<boolean> {
  try {
    await d.collection("ai_request_dedup").doc(`${userId}_${requestId}`).create({
      user_id: userId,
      request_id: requestId,
      created_at: nowTs(),
    });
    return true;
  } catch (error) {
    const code = String((error as { code?: unknown })?.code ?? "").toLowerCase();
    if (code.includes("already") || code === "6") return false;
    // An idempotency log outage must not make the AI gateway unavailable.
    console.error("[QORVYNA] AI request de-duplication check failed; continuing.", { requestId, code: code || "unknown" });
    return true;
  }
}

async function getUser(req: NextRequest): Promise<SessionUser | null> {
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (bearer?.startsWith(DEVICE_TOKEN_PREFIX)) {
    try { return await verifyDeviceCredential(adminDb(), bearer); } catch { return null; }
  }
  if (bearer && bearer.split(".").length === 3) {
    try {
      const decoded = await adminAuth().verifyIdToken(bearer, true);
      return { uid: decoded.uid, email: decoded.email ?? null, emailVerified: decoded.email_verified ?? false };
    } catch {
      return null;
    }
  }
  if (req.headers.has("authorization")) return null;
  const cookie = req.cookies.get("__session")?.value;
  if (!cookie) return null;
  try {
    return await verifySession(cookie);
  } catch {
    return null;
  }
}

async function checkRateLimit(d: Db, userId: string, kind: "chat" | "scan" | "summary"): Promise<{ ok: boolean; message?: string }> {
  // Equality-only query + in-memory windowing. A created_at inequality plus
  // two equality filters needs a composite index — missing indexes used to
  // 500 every chat request (FAILED_PRECONDITION). Fail *open* so a logging
  // glitch never blocks the assistant.
  const { perMinute, perDay } = RATE_LIMITS[kind];
  try {
    const snap = await d.collection("ai_usage_logs").where("user_id", "==", userId).get();
    const now = Date.now();
    let minute = 0;
    let day = 0;
    for (const doc of snap.docs) {
      if (doc.data().request_type !== kind) continue;
      const raw = doc.data().created_at as { toMillis?: () => number; toDate?: () => Date } | string | undefined;
      const t =
        typeof raw === "object" && raw?.toMillis ? raw.toMillis() :
        typeof raw === "object" && raw?.toDate ? raw.toDate().getTime() :
        typeof raw === "string" ? Date.parse(raw) : 0;
      if (!t) continue;
      if (now - t < 60_000) minute++;
      if (now - t < 86_400_000) day++;
    }
    if (minute >= perMinute) return { ok: false, message: "RATE_LIMITED_MINUTE" };
    if (day >= perDay) return { ok: false, message: "RATE_LIMITED_DAY" };
    return { ok: true };
  } catch (err) {
    console.error("[QORVYNA] Rate-limit check failed — allowing the request.", err);
    return { ok: true };
  }
}

async function logUsage(d: Db, userId: string, model: string, requestType: string, tokenUsage: unknown, latencyMs: number, status: string, requestId?: string) {
  try {
    await d.collection("ai_usage_logs").add({
      user_id: userId,
      model,
      request_type: requestType,
      token_usage: tokenUsage ?? {},
      latency_ms: latencyMs,
      status,
      ...(requestId ? { request_id: requestId } : {}),
      created_at: nowTs(),
    });
  } catch (error) {
    // Observability must not turn a successful provider response into a chat
    // failure. Keep the diagnostic small and do not log request contents.
    console.error("[QORVYNA] AI usage log write failed.", { requestId: requestId ?? "none", error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
  }
  if (requestId) {
    const raw = (tokenUsage ?? {}) as { promptTokens?: number; completionTokens?: number; totalTokens?: number };
    const promptTokens = Number(raw.promptTokens ?? 0) || 0;
    const completionTokens = Number(raw.completionTokens ?? 0) || 0;
    const totalTokens = Number(raw.totalTokens ?? promptTokens + completionTokens) || 0;
    void agentOpsHandle({
      type: "token.usage",
      executionId: `exec_${requestId}`,
      model,
      requestType,
      usage: { promptTokens, completionTokens, totalTokens },
      latencyMs,
      status,
      requestId,
      at: Date.now(),
    });
  }
}

async function logSafety(d: Db, userId: string | null, eventType: string, detail: string) {
  // Observability only — a safety-log write failure must never fail (or
  // misleadingly 500) the user's chat/scan request.
  try {
    await d.collection("ai_safety_events").add({
      user_id: userId,
      event_type: eventType,
      detail: detail.slice(0, 500),
      created_at: nowTs(),
    });
  } catch (error) {
    logGatewayFailure("safety_log", { eventType }, error);
  }
}

// ---------------------------------------------------------------------------
// RAG context + memory + reporting grounding
// ---------------------------------------------------------------------------
async function buildRagContext(d: Db, message: string, country: string | null): Promise<string> {
  // Retrieval context is an enhancement, never a hard dependency: a Firestore
  // hiccup here used to escape as an unhandled exception and 500 the whole
  // chat request with a misleading "could not connect to the AI service".
  try {
    return await buildRagContextInner(d, message, country);
  } catch (error) {
    logGatewayFailure("rag_context", {}, error);
    return "";
  }
}

async function buildRagContextInner(d: Db, message: string, country: string | null): Promise<string> {
  const parts: string[] = [];
  const chunks = await ragSearch(d, message.slice(0, 200), 4);
  for (const c of chunks.slice(0, 3)) {
    parts.push(`[${c.source_type}] ${c.title}: ${c.content.slice(0, 600)}`);
  }
  if (country) {
    const resources = await d
      .collection("reporting_resources")
      .where("country_id", "==", country)
      .where("status", "==", "active")
      .limit(3)
      .get();
    if (!resources.empty) {
      parts.push("Verified reporting resources (use ONLY these):");
      for (const r of resources.docs) {
        const data = r.data();
        parts.push(`- ${data.organization} — ${data.official_url}${data.phone ? " / " + data.phone : ""}: ${data.description ?? ""}`);
      }
    }
  }
  return parts.join("\n");
}

async function loadSafeMemories(d: Db, userId: string): Promise<string> {
  try {
    const snap = await d.collection("user_memories").where("user_id", "==", userId).limit(5).get();
    if (snap.empty) return "";
    return snap.docs.map((m) => `- ${m.data().memory}`).join("\n");
  } catch (error) {
    logGatewayFailure("safe_memories", {}, error);
    return "";
  }
}

// ---------------------------------------------------------------------------
// Chat action
// ---------------------------------------------------------------------------
const encoder = new TextEncoder();

async function countUserMessages(d: Db, conversationId: string): Promise<number> {
  const snap = await d.collection("conversations").doc(conversationId).collection("messages").where("role", "==", "user").count().get();
  return snap.data().count;
}

async function finalizeChat(d: Db, opts: {
  provider: AIProvider;
  providerName?: string;
  user: SessionUser;
  conversationId: string;
  isTemporary: boolean;
  message: string;
  redactedMessage: string;
  reply: string;
  history: AIMessage[];
  redaction: ReturnType<typeof redactPII>;
  started: number;
  model: string;
  mode: ChatMode;
  codingDetected: boolean;
  files?: AgentFile[];
  projectId?: string | null;
  requestId?: string;
  usage?: AIProviderResponse["usage"];
  usageStatus?: "ok" | "partial";
  tier?: "high" | "low";
  steps?: WorkingStep[];
  taskContext?: PendingAgentTask | null;
  sandboxOutput?: SandboxOutput;
  sandboxAgentCommand?: string;
  /**
   * Regenerate: the assistant message this answer replaces. The document keeps
   * its id and position; the answer it held becomes a stored version.
   */
  replace?: { id: string; data: Record<string, unknown> } | null;
}): Promise<{ messageId: string | null; versions: ReplyVersion[] }> {
  const {
    provider, providerName, user, conversationId, isTemporary, message, redactedMessage, reply,
    history, redaction, started, model, mode, codingDetected, files = [], projectId = null, requestId, usage, usageStatus,
    tier, steps, taskContext, sandboxOutput, sandboxAgentCommand, replace = null,
  } = opts;
  const convRef = d.collection("conversations").doc(conversationId);
  let messageId: string | null = null;
  let versions: ReplyVersion[] = [];

  // Firestore has a 1 MiB document limit. If files are large, keep a compact version in message metadata
  // since the complete files are already safely stored in the project files collection.
  const safeArtifacts = mode === "agent" ? [] : files.map((file) => ({
    path: file.path,
    language: file.language,
    content: file.content.length > 60_000 ? file.content.slice(0, 60_000) : file.content,
  }));

  try {
    const metadata = {
      mode,
      model,
      ...(providerName ? { provider: providerName } : {}),
      coding_detected: codingDetected,
      duration_ms: Math.max(1, Date.now() - started),
      ...(tier ? { tier } : {}),
      ...(steps?.length ? { steps: steps.slice(0, 12) } : {}),
      ...(safeArtifacts.length ? { artifacts: safeArtifacts } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(sandboxOutput ? { sandbox_output: sandboxOutput } : {}),
      ...(sandboxAgentCommand ? { sandbox_agent_command: sandboxAgentCommand } : {}),
      ...(taskContext ? { agent_task: { ...taskContext, state: taskContext.state === "CONVERSATION" ? "CONVERSATION" : classifyAgentOutput(reply).state }, execution_state: taskContext.state === "CONVERSATION" ? "CONVERSATION" : classifyAgentOutput(reply).state } : {}),
    };
    if (replace) {
      // Regenerate rewrites the SAME document: one prompt keeps one answer
      // after a reload, and the earlier answers stay readable as versions.
      versions = nextReplyVersions(replace.data);
      await convRef.collection("messages").doc(replace.id).update({
        content: reply,
        metadata: { ...metadata, ...(versions.length ? { versions } : {}) },
        updated_at: nowTs(),
      });
      messageId = replace.id;
    } else {
      const added = await convRef.collection("messages").add({ role: "assistant", content: reply, metadata, created_at: nowTs() });
      messageId = added.id;
    }
    await convRef.set({ updated_at: nowTs(), mode }, { merge: true });
  } catch (err) {
    logGatewayFailure("persist_assistant_message", { requestId, conversationId }, err);
  }

  // Rolling summary for permanent chats (spec §21) — best-effort.
  if (!isTemporary) {
    let count = 0;
    try {
      count = await countUserMessages(d, conversationId);
    } catch (error) {
      logGatewayFailure("count_user_messages", { requestId, conversationId }, error);
    }
    if (count >= 10 && count % 10 === 0) {
      try {
        const sum = await provider.chat({ model, messages: [{ role: "user", content: buildSummaryPrompt(history.slice(-6)) }], maxTokens: 300, requestId });
        await d.collection("conversation_summaries").doc(conversationId).set({
          conversation_id: conversationId,
          summary: sum.content,
          message_count: count,
          created_at: nowTs(),
          updated_at: nowTs(),
        }, { merge: true });
      } catch {
        // never fail the chat over a summary
      }
    }
  }

  // Memory extraction — only safe, useful context (spec §20).
  if (!isTemporary && redaction.safe && !message.toLowerCase().includes("remember")) {
    let count = 0;
    try {
      count = await countUserMessages(d, conversationId);
    } catch (error) {
      logGatewayFailure("count_user_messages", { requestId, conversationId }, error);
    }
    if (count % 5 === 0 && count > 0) {
      try {
        const mem = await provider.chat({
          model,
          messages: [
            { role: "system", content: "Extract at most one safe, useful long-term preference or context fact that would improve future help (for example, preferred language, skill level, device, or project stack). Return ONLY the fact, or NONE if nothing is worth remembering. Never output passwords, codes, tokens, IDs, emails, addresses or payment information." },
            { role: "user", content: redactedMessage },
          ],
          maxTokens: 60,
          requestId,
        });
        const fact = mem.content.trim();
        if (fact && fact !== "NONE" && fact.length < 160) {
          await d.collection("user_memories").add({
            user_id: user.uid,
            memory: fact,
            source: "ai",
            is_private: true,
            created_at: nowTs(),
            updated_at: nowTs(),
          });
        }
      } catch {
        // best-effort
      }
    }
  }

  await logUsage(d, user.uid, model, "chat", usage ?? {}, Date.now() - started, usageStatus ?? "ok", requestId);
  return { messageId, versions };
}

function normaliseTextAttachments(value: unknown): TextAttachment[] {
  if (!Array.isArray(value)) return [];
  const files: TextAttachment[] = [];
  let total = 0;
  for (const item of value.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const name = typeof raw.name === "string" ? safeAgentPath(raw.name) : null;
    const content = typeof raw.content === "string" ? raw.content : "";
    if (!name || !content || content.length > 250_000 || total + content.length > 600_000) continue;
    total += content.length;
    files.push({ name, content, type: typeof raw.type === "string" ? raw.type.slice(0, 100) : undefined });
  }
  return files;
}

async function handleChat(d: Db, user: SessionUser, body: Record<string, unknown>) {
  const started = Date.now();
  const requestId = requestIdFrom(body);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const conversationId = typeof body.conversation_id === "string" ? body.conversation_id : null;
  const isTemporary = body.is_temporary === true;
  const mode: ChatMode = requestChatMode(body.mode, isTemporary);
  const lane = isModelLane(body.lane) ? body.lane : "auto";
  const strategy = isStrategy(body.strategy) ? body.strategy : "balanced";
  const studyLevel = (["beginner", "school", "college", "university", "professional"] as StudyLevel[]).includes(body.study_level as StudyLevel) ? body.study_level as StudyLevel : "college";
  const explainStyle = (["simple", "detailed", "exam", "intuitive", "technical"] as ExplainStyle[]).includes(body.explain_style as ExplainStyle) ? body.explain_style as ExplainStyle : "simple";
  const attachments = normaliseTextAttachments(body.attachments);
  const requestedStream = body.stream === true;
  let wantStream = requestedStream;
  const regenerate = body.regenerate === true;
  const reuseUser = body.reuse_user === true || regenerate;
  let conversationPersistDegraded = false;
  const preferredLanguage: "en" | "bn" | undefined = body.language === "bn" ? "bn" : body.language === "en" ? "en" : undefined;

  if (mode !== "agent" && isThemeIntent(message)) {
    const reply = preferredLanguage === "bn" || /[\u0980-\u09ff]/.test(message) ? THEME_GALLERY_REPLY_BN : THEME_GALLERY_REPLY_EN;
    let convId = conversationId;
    try {
      if (!convId) {
        const created = await d.collection("conversations").add({
          user_id: user.uid,
          title: deriveTitle(message),
          mode: "general",
          is_temporary: isTemporary,
          summary: "",
          archived_at: null,
          deleted_at: null,
          created_at: nowTs(),
          updated_at: nowTs(),
        });
        convId = created.id;
      }
      if (!reuseUser) {
        await d.collection("conversations").doc(convId).collection("messages").add({
          role: "user", content: message, metadata: { mode: "general" }, created_at: nowTs(),
        });
      }
      await d.collection("conversations").doc(convId).collection("messages").add({
        role: "assistant", content: reply, metadata: { action: "theme_gallery" }, created_at: nowTs(),
      });
    } catch (error) {
      // The theme gallery is a static reply — never fail it over storage.
      logGatewayFailure("theme_gallery_persist", { requestId }, error);
    }
    return json({ reply, conversation_id: convId, theme_gallery: true, metadata: { action: "theme_gallery" } });
  }

  if (!message) return json({ error: "MESSAGE_REQUIRED" }, 400, requestId);
  if (message.length > 12_000) return json({ error: "MESSAGE_TOO_LONG" }, 400, requestId);
  if (reuseUser && !conversationId) return json({ error: "CONVERSATION_NOT_FOUND" }, 404, requestId);

  if (!(await claimRequest(d, user.uid, requestId))) {
    return json({ error: "DUPLICATE_REQUEST" }, 409, requestId);
  }

  const rate = await checkRateLimit(d, user.uid, "chat");
  if (!rate.ok) {
    await logSafety(d, user.uid, "safety_refusal", "rate_limited");
    return json({ error: rate.message }, 429);
  }

  // --- conversation resolution -------------------------------------------------
  let convId = conversationId;
  if (convId) {
    let conv;
    try {
      conv = await d.collection("conversations").doc(convId).get();
    } catch (error) {
      logGatewayFailure("conversation_lookup", { requestId, userId: user.uid }, error);
      return json({ error: "CHAT_STORAGE_UNAVAILABLE", conversation_id: convId }, 503, requestId);
    }
    if (!conv.exists || conv.data()!.user_id !== user.uid) return json({ error: "CONVERSATION_NOT_FOUND" }, 404);
    // Mode is explicit per request. A stored Agent conversation cannot grant
    // execution authority to an omitted/General request.
    wantStream = requestedStream;
  } else {
    const title = deriveTitle(message);
    try {
      const created = await d.collection("conversations").add({
        user_id: user.uid,
        title,
        mode,
        is_temporary: isTemporary,
        summary: "",
        archived_at: null,
        deleted_at: null,
        created_at: nowTs(),
        updated_at: nowTs(),
      });
      convId = created.id;
    } catch (error) {
      logGatewayFailure("conversation_create", { requestId, userId: user.uid }, error);
      return json({ error: "CHAT_STORAGE_UNAVAILABLE" }, 503, requestId);
    }
  }
  const convRef = d.collection("conversations").doc(convId);
  if (conversationId) {
    await convRef.set({ mode, updated_at: nowTs() }, { merge: true }).catch(() => {});
  }
  const audioAssetId = typeof body.audio_asset_id === "string" ? body.audio_asset_id.trim() : "";
  let voiceMetadata: { audio_asset_id: string; audio_duration_ms: number; audio_waveform: number[]; audio_language: string | null } | null = null;
  if (audioAssetId) {
    if (!/^[a-f0-9-]{36}$/i.test(audioAssetId)) return json({ error: "AUDIO_NOT_FOUND" }, 404, requestId);
    const audioAsset = await d.collection("chat_audio_assets").doc(audioAssetId).get().catch(() => null);
    if (!audioAsset || !audioAsset.exists || audioAsset.data()?.user_id !== user.uid) return json({ error: "AUDIO_NOT_FOUND" }, 404, requestId);
    const saved = audioAsset.data()!;
    if (saved.transcription_status !== "complete" || !saved.transcript || saved.transcript.trim() !== message) return json({ error: "AUDIO_TRANSCRIPT_MISMATCH" }, 409, requestId);
    voiceMetadata = { audio_asset_id: audioAssetId, audio_duration_ms: Number(saved.duration_ms ?? 0), audio_waveform: Array.isArray(saved.waveform) ? saved.waveform.slice(0, 64) : [], audio_language: saved.detected_language ?? null };
  }
  // GPT OSS 120B is a text model and QORVYNA routes to no other model, so an
  // attached image cannot be read. Say so before anything is stored, rather
  // than sending pixels to a model that would ignore or reject them.
  if (typeof body.image_storage_path === "string" && body.image_storage_path.trim()) {
    return json({ error: "VISION_NOT_SUPPORTED", detail: `${QORVYNA_MODEL_LABEL} cannot read images. Remove the image and describe it in text, or paste the text it contains.` }, 422, requestId);
  }
  const chatImageDataUrl: string | undefined = undefined;
  let activeProjectId: string | null = null;
  const requestedProjectId = typeof body.project_id === "string" && body.project_id.trim() ? body.project_id.trim().slice(0, 128) : null;
  if (requestedProjectId) {
    const project = await d.collection("projects").doc(requestedProjectId).get();
    if (!project.exists || project.data()?.owner_id !== user.uid || project.data()?.archived_at) return json({ error: "PROJECT_NOT_FOUND", conversation_id: convId }, 404, requestId);
    activeProjectId = requestedProjectId;
    await convRef.set({ active_project_id: activeProjectId, updated_at: nowTs() }, { merge: true });
  } else {
    const storedProject = (await convRef.get()).data()?.active_project_id;
    activeProjectId = typeof storedProject === "string" ? storedProject : null;
  }

  // --- store original privately; only redacted text reaches AI providers ------
  const redaction = redactPII(message);
  // Returned to the browser so a message that was just sent can be edited,
  // deleted or retried without reloading the conversation first.
  let userMessageId: string | null = null;
  if (!reuseUser) {
    try {
      const messageData = {
        role: "user", content: message,
        metadata: {
          pii_redacted: !redaction.safe, detected: redaction.detected.map((x) => x.type),
          mode, attachment_names: attachments.map((file) => file.name),
          ...(voiceMetadata ?? {}),
        },
        created_at: nowTs(),
      };
      if (audioAssetId) {
        const ref = convRef.collection("messages").doc();
        const assetRef = d.collection("chat_audio_assets").doc(audioAssetId);
        await d.runTransaction(async (tx) => {
          const snap = await tx.get(assetRef);
          if (snap.data()?.user_id !== user.uid || snap.data()?.conversation_id || snap.data()?.transcript !== message) throw new Error("AUDIO_ALREADY_SENT");
          tx.create(ref, messageData);
          tx.update(assetRef, { conversation_id: convId, message_id: ref.id });
        });
        userMessageId = ref.id;
      } else userMessageId = (await convRef.collection("messages").add(messageData)).id;
    } catch (error) {
      if (audioAssetId) return json({ error: "AUDIO_MESSAGE_NOT_SAVED", conversation_id: convId }, 409, requestId);
      // The user's message reached the gateway; a storage hiccup must not
      // stop the assistant from answering. Flag the degradation in the reply.
      logGatewayFailure("persist_user_message", { requestId, conversationId: convId }, error);
      conversationPersistDegraded = true;
    }
  }

  // --- classification ----------------------------------------------------------
  // Normal and unknown-language questions are never blocked. Classification is
  // used for topic-aware retrieval and clearly harmful operational requests only.
  const classification = classify(redaction.redacted);
  if (classification.harmful) {
    await logSafety(d, user.uid, "harmful_request", classification.harmful_category ?? "harmful");
    await logUsage(d, user.uid, "none", "chat", {}, Date.now() - started, "refused", requestId);
    const refusal = preferredLanguage === "bn" || /[\u0980-\u09ff]/.test(message)
      ? "কারও ক্ষতি করা বা অনুমতি ছাড়া অন্যের সিস্টেমে ঢোকার নির্দেশনা আমি দিতে পারি না। তবে একই বিষয় নিরাপদভাবে শেখা, নিজের ডিভাইস বা অ্যাকাউন্ট রক্ষা করা, সমস্যা থেকে পুনরুদ্ধার করা, অথবা বৈধ ল্যাবে অনুশীলনে আমি সাহায্য করতে পারি।"
      : classification.refusal!;
    await convRef.collection("messages").add({ role: "assistant", content: refusal, metadata: {}, created_at: nowTs() });
    return json({ reply: refusal, conversation_id: convId, refused: true, reason: "harmful" });
  }
  if (redaction.detected.some((x) => x.type === "otp" || x.type === "password")) {
    await logSafety(d, user.uid, "pii_detected", redaction.detected.map((x) => x.type).join(","));
  }
  if (containsCredentials(redaction.redacted)) {
    await logSafety(d, user.uid, "pii_detected", "credential-sharing attempt blocked");
  }

  // --- prompt construction + automatic model routing --------------------------
  // decideRoute classifies the request (coding / agent / plain chat) to pick
  // prompts, tools and limits. Every class runs on the same model.
  const route = decideRoute({ mode, message, attachments, lane, strategy });
  const taskRaw = body.task_context as Record<string, unknown> | undefined;
  const taskContext: PendingAgentTask | null = mode === "agent" && taskRaw && typeof taskRaw.originalRequest === "string" && taskRaw.originalRequest.length <= 12_000
    ? { originalRequest: taskRaw.originalRequest, state: taskRaw.state === "CONVERSATION" ? "CONVERSATION" : "CLARIFICATION_REQUIRED",
        projectId: activeProjectId, clarifications: Array.isArray(taskRaw.clarifications)
          ? taskRaw.clarifications.slice(0, 10).filter((item: unknown) => item && typeof item === "object" && typeof (item as { question?: unknown }).question === "string" && typeof (item as { answer?: unknown }).answer === "string")
            .map((item: { question: string; answer: string }) => ({ question: item.question.slice(0, 1000), answer: item.answer.slice(0, 2000) })) : [] }
    : null;
  // Clarification is a Chat turn even if the original request contains
  // "build". The executable-Agent guard must not reject it after the UI
  // correctly selected Chat. Follow-ups require a persisted pending task in
  // this owner-verified conversation; a forged task_context cannot bypass it.
  const clarificationFirst = taskContext?.state === "CLARIFICATION_REQUIRED" &&
    taskContext.originalRequest === message && requestsClarificationFirst(message);
  let clarificationFollowup = false;
  if (taskContext?.state === "CLARIFICATION_REQUIRED" && !clarificationFirst) {
    const recent = (await convRef.collection("messages").get()).docs.sort(descDoc("created_at"));
    const latestTask = recent.find((doc) => doc.data().role === "assistant" && doc.data().metadata?.agent_task)?.data().metadata?.agent_task as PendingAgentTask | undefined;
    clarificationFollowup = latestTask?.state === "CLARIFICATION_REQUIRED" && latestTask.originalRequest === taskContext.originalRequest;
  }
  // The same detector the browser uses. A request that is real work never gets
  // a conversational reply in Agent mode: it is sent back to be executed.
  const requestIntent = detectBuildIntent(message, { mode, agentMode: mode === "agent", hasAttachments: attachments.length > 0, projectFileCount: activeProjectId ? 1 : 0 });
  const sandboxIntent = requestsSandboxExecution(message);
  const agentExecutionRequired = mode === "agent" && !sandboxIntent && (shouldRunBuildPipeline(requestIntent) || isCodingRequest(message, attachments));
  if (agentExecutionRequired && !clarificationFirst && !clarificationFollowup) {
    return json({ error: "AGENT_RUNTIME_REQUIRED", detail: "Executable Agent work must use /api/build so files, task state, validation and deployment are persisted together.", conversation_id: convId, project_id: activeProjectId, ...(userMessageId ? { user_message_id: userMessageId } : {}) }, 409, requestId);
  }
  const codingDetected = route.coding || mode === "agent" || isCodingRequest(message, attachments);
  const useAgentPolicy = mode === "agent" || mode === "code";
  // Phase 5 — classify the turn, THEN resolve the model class:
  //   conversation → GPT OSS 120B, GPT OSS 20B as the documented fallback
  //   artifact     → GPT OSS 120B by default, with available alternatives
  //   image        → image provider (handled by the dedicated action below)
  // A per-request model selection in `body.models` is honoured exactly; the
  // classifier only decides the AUTOMATIC order.
  const routeClass = classifyRoute({
    message,
    mode,
    imageRequested: lane === "image" || mode === "image",
    exportRequested: typeof body.export_format === "string" && Boolean(body.export_format),
    attachments: attachments.length,
  });
  const pool = await resolvePool(
    d,
    user.uid,
    body.models && typeof body.models === "object" ? body.models as { auto?: boolean; enabled?: unknown } : null,
    { intent: routeClass.intent, reason: routeClass.reason },
  );
  const poolTargets = pool.targets;
  const targets = poolTargets.slice(0, 1);
  const selectedModel = targets[0]?.model ?? QORVYNA_MODEL_ID;
  if (!targets.length && !sandboxIntent) {
    await logUsage(d, user.uid, "none", "chat", {}, Date.now() - started, "error", requestId);
    return json({ error: useAgentPolicy ? "CODING_MODEL_NOT_CONFIGURED" : "AI_GATEWAY_NOT_CONFIGURED", conversation_id: convId, ...(userMessageId ? { user_message_id: userMessageId } : {}) }, 503, requestId);
  }
  // The models this request can really be answered by (coordinator first).
  // Every prompt below describes exactly this routing when asked about it.
  const routing = routingFromTargets(poolTargets);

  // Context: summary + recent messages + safe memory + RAG.
  // Every read is best-effort: the assistant answers with less context rather
  // than the whole request failing.
  let summaryText = "";
  let recentDocs: { id: string; data: () => Record<string, unknown> }[] = [];
  let profileCountry: string | null = null;
  try {
    const [summaryDoc, recentSnap, profileDoc] = await Promise.all([
      d.collection("conversation_summaries").doc(convId).get(),
      convRef.collection("messages").get(),
      d.collection("profiles").doc(user.uid).get(),
    ]);
    summaryText = String(summaryDoc.data()?.summary ?? "");
    recentDocs = recentSnap.docs.sort(descDoc("created_at")).slice(0, 10).reverse();
    profileCountry = (profileDoc.data()?.country as string | undefined) ?? null;
  } catch (error) {
    logGatewayFailure("chat_context", { requestId, conversationId: convId }, error);
  }
  // Regenerate / Edit & resend: the newest message is the answer being
  // replaced. It is rewritten in place (versioned) instead of adding a second
  // assistant message under the same prompt. Execution records are never
  // replaced, and without a previous answer the reply is simply added.
  let replaceTarget: { id: string; data: Record<string, unknown> } | null = null;
  if (regenerate) {
    const newest = recentDocs[recentDocs.length - 1];
    if (newest && isReplaceableReply(newest.data())) replaceTarget = { id: newest.id, data: newest.data() };
  }
  if (reuseUser && !userMessageId) {
    for (let i = recentDocs.length - 1; i >= 0; i--) {
      if (recentDocs[i].data().role === "user") { userMessageId = recentDocs[i].id; break; }
    }
  }
  const history: AIMessage[] = [];
  if (summaryText) history.push({ role: "system", content: "Summary of the earlier conversation:\n" + summaryText });
  for (const m of recentDocs) {
    const role = m.data().role;
    if (role === "user") history.push({ role, content: redactPII(String(m.data().content ?? "")).redacted });
    if (role === "assistant") history.push({ role, content: String(m.data().content ?? "") });
  }
  // The current user turn was stored before this read. Remove it from history
  // because the redacted latest turn is appended once below. This also avoids
  // duplicating the user turn on Retry/Regenerate.
  while (history.length && history[history.length - 1]?.role === "user") history.pop();
  if (regenerate) {
    while (history.length && history[history.length - 1]?.role === "assistant") history.pop();
    while (history.length && history[history.length - 1]?.role === "user") history.pop();
  }
  // --- identity questions ------------------------------------------------------
  // "Who are you?" and "Which model are you?" have one correct answer, and it
  // is known right here: the product identity and the routing resolved above.
  // A standalone identity question is answered from that — never from the
  // underlying model's memory of its own name. Anything less clear-cut (a
  // longer message, a role-play the user set up) goes to the model, whose
  // system prompt carries the same identity facts.
  const identityKind = !regenerate && !taskContext && !attachments.length && !personaInPlay(history) ? identityQuestion(message) : null;
  if (identityKind) {
    const reply = identityAnswer(identityKind, routing, identityLanguage(message, preferredLanguage));
    let identityMessageId: string | null = null;
    let degraded = conversationPersistDegraded;
    try {
      identityMessageId = (await convRef.collection("messages").add({
        role: "assistant", content: reply,
        // No `model` here on purpose: this text came from the product's own
        // identity record, not from a model call.
        metadata: { mode, source: "identity", identity: identityKind, duration_ms: Math.max(1, Date.now() - started) },
        created_at: nowTs(),
      })).id;
      await convRef.set({ updated_at: nowTs() }, { merge: true });
    } catch (error) {
      degraded = true;
      logGatewayFailure("persist_identity_reply", { requestId, conversationId: convId }, error);
    }
    return json({
      reply, conversation_id: convId, mode, identity: identityKind, duration_ms: Math.max(1, Date.now() - started),
      ...(identityMessageId ? { message_id: identityMessageId } : {}),
      ...(userMessageId ? { user_message_id: userMessageId } : {}),
      ...(degraded ? { storage_degraded: true } : {}),
    }, 200, requestId);
  }

  const memories = mode === "health" || mode === "code" ? "" : await loadSafeMemories(d, user.uid);
  if (memories) history.push({ role: "system", content: "Safe context about the user (never repeat back verbatim):\n" + memories });

  const rag = mode === "agent" ? "" : await buildRagContext(d, redaction.redacted, profileCountry);
  const safeAttachments = attachments.map((file) => {
    const result = redactPII(file.content);
    return { ...file, content: result.redacted };
  });
  const attachmentContext = formatAttachmentContext(safeAttachments);

  const messages: AIMessage[] = [
    ...buildModeSystemMessages(mode, rag, preferredLanguage, { studyLevel, explainStyle, routing }),
    ...(taskContext?.state === "CLARIFICATION_REQUIRED" && requestsClarificationFirst(taskContext.originalRequest) && !taskContext.clarifications.length
      ? [{ role: "system" as const, content: "The user explicitly requested a clarification before any implementation. Ask exactly one essential missing requirement as a natural question. Do not produce files, claim a build, or publish yet." }]
      : []),
    ...history,
    ...(attachmentContext ? [{ role: "system" as const, content: attachmentContext }] : []),
    ...(codingDetected && mode === "general" ? [{
      role: "system" as const,
      content: "A coding task was automatically detected and is being handled by QORVYNA coding routing. Give accurate, complete code and filenames, but do not emit QORVYNA_FILE artifact blocks: live preview and GitHub push are available only in Agent mode.",
    }] : []),
    // The request is real project work, but this turn is a conversation
    // answer (the user chose that, or this client cannot run the Agent).
    ...(isConversationMode(mode) && agentHandoffReason(message, requestIntent, { hasProject: Boolean(activeProjectId), hasAttachments: attachments.length > 0 }) ? [{
      role: "system" as const,
      content: "The user is asking for work on a real project, but this turn is a chat answer only: this reply does not change, build or publish anything. Give the help as text or code. State once, plainly, that nothing has been changed yet and that running the request in Agent mode applies it for real. Do not write that you made, applied, built, deployed or published anything.",
    }] : []),
    { role: "user", content: redaction.redacted },
  ];

  const agentOpsExecId = `exec_${requestId}`;
  const agentOpsRootId = getServerAgentOps().rootAgentId(agentOpsExecId);
  // Await the start so the execution record is created and persisted BEFORE the
  // response is returned. Fire-and-forget here is unsafe on serverless runtimes
  // (Vercel): an unawaited persist can be frozen/killed when the handler returns,
  // leaving agentops_executions empty — the P0-1 symptom where the dashboard
  // records nothing despite a successful chat.
  await agentOpsStart({
    executionId: agentOpsExecId,
    requestId,
    userId: user.uid,
    conversationId: convId ?? undefined,
    mode,
    modelPool: poolTargets.map((t) => t.model),
  });

  // Sandbox requests use a real, governed tool. A literal user command is
  // executed directly (never rewritten by a model); otherwise ask the model to
  // select run_command. We render only the tool result, not model narration.
  if (sandboxIntent) {
    const explicitCommand = explicitSandboxCommand(message);
    let command = explicitCommand;
    let cwd: string | undefined;
    let timeoutMs: number | undefined;
    // Issue 7: safe quick-check commands offered as chips when the user asked to
    // run "something" without naming a literal command. The assistant still runs
    // a real command (never the canned "send the exact command" refusal).
    const sandboxSuggestions = ["echo hello", "uname -a", "node -v", "ls -la"];
    if (!command && targets[0]?.client.supportsToolCalls) {
      try {
        const daytonaKey = (await resolveDaytonaCredentials())?.apiKey;
        const modelMessage = daytonaKey ? message.split(daytonaKey).join("[redacted]") : message;
        const selected = await completeWithModel(targets, {
          messages: [
            { role: "system", content: "Select run_command only when the user explicitly asks to execute a command. Never invent a command. Do not claim execution without a tool result." },
            { role: "user", content: scrubSecrets(redactPII(modelMessage).redacted).replace(/\bdtn_[a-zA-Z0-9_-]+\b/g, "[redacted]").replace(/\b(?:gh[pousr]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+)\b/g, "[redacted]") },
          ],
          tools: [{ type: "function", function: { name: "run_command", description: "Execute a user-requested command in the governed sandbox.", parameters: { type: "object", properties: { command: { type: "string" }, cwd: { type: "string" }, timeout_ms: { type: "number" } }, required: ["command"], additionalProperties: false } } }],
          temperature: 0, maxTokens: 512, requestId,
        });
        const call = selected.response.toolCalls?.find((item) => item.function.name === "run_command");
        if (call) {
          const args: unknown = JSON.parse(call.function.arguments);
          if (args && typeof args === "object" && !Array.isArray(args)) {
            const obj = args as Record<string, unknown>;
            if (typeof obj.command === "string") command = obj.command;
            if (typeof obj.cwd === "string") cwd = obj.cwd;
            if (typeof obj.timeout_ms === "number" && Number.isFinite(obj.timeout_ms)) timeoutMs = obj.timeout_ms;
          }
        }
      } catch { /* no selected command: fall back to a safe default below */ }
    }
    // Issue 7: a conversational run request with no literal command must still
    // produce real sandbox output. Run a sensible, safe default command so the
    // user sees a live result, and offer chips for other quick checks.
    if (!command) command = sandboxSuggestions[1];
    let result: SandboxResult | null = null;
    if (command && !containsCredentials(command)) {
      // This dedicated flow is enabled only by an explicit execution request;
      // unlike general model tools it is not advertised elsewhere. The gateway
      // independently checks device scope, validates arguments and audits calls.
      const tool = await executeAgentTool(d, user, "run_command", { conversationId: convId, mode: mode === "agent" ? "agent" : "chat", command, ...(cwd ? { cwd } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) }, { executionId: agentOpsExecId });
      result = (tool.data?.result as SandboxResult | undefined) ?? { ok: false, error: "COMMAND_NOT_ALLOWED", command: "[redacted]", message: tool.error === "DEVICE_SCOPE_DENIED" ? "This device is not authorized to run sandbox commands." : tool.error === "RATE_LIMITED" ? "Too many sandbox requests; please try again later." : "Sandbox execution could not be authorized or completed." };
    }
    const reply = result?.ok
      ? result.output.timedOut ? "The live sandbox command timed out." : "The command ran in the live sandbox."
      : result ? result.message : command ? "Execution is unavailable because the command appears to contain credentials. Remove them before retrying." : "I could not identify a command to execute. Send the exact command, or use the qsh terminal for safe read-only commands.";
    const sandboxOutput = result?.ok ? result.output : undefined;
    const sandboxAgentCommand = result && !result.ok && result.error === "AGENT_MODE_REQUIRED" ? result.command : undefined;
    let stored: Awaited<ReturnType<typeof finalizeChat>> = { messageId: null, versions: [] };
    try {
      const target = targets[0];
      if (target) {
        stored = await finalizeChat(d, { provider: target.client, providerName: target.provider, user, conversationId: convId, isTemporary, message,
          redactedMessage: redaction.redacted, reply, history, redaction, started, model: target.model, mode, codingDetected,
          requestId, sandboxOutput, sandboxAgentCommand, replace: replaceTarget });
      } else {
        // A literal command can still run when the model pool is unavailable.
        const metadata = { mode, ...(sandboxOutput ? { sandbox_output: sandboxOutput } : {}), ...(sandboxAgentCommand ? { sandbox_agent_command: sandboxAgentCommand } : {}) };
        if (replaceTarget) {
          stored.versions = nextReplyVersions(replaceTarget.data);
          await convRef.collection("messages").doc(replaceTarget.id).update({ content: reply, metadata: { ...metadata, versions: stored.versions }, updated_at: nowTs() });
          stored.messageId = replaceTarget.id;
        } else stored.messageId = (await convRef.collection("messages").add({ role: "assistant", content: reply, metadata, created_at: nowTs() })).id;
      }
    } catch { /* reply remains truthful even if persistence is unavailable */ }
    await agentOpsHandle({ type: "execution.end", executionId: agentOpsExecId, status: result?.ok ? "completed" : "failed", outcome: result?.ok ? "success" : "tool_failure", endedAt: Date.now(), totalDurationMs: Math.max(1, Date.now() - started) });
    return json({ reply, conversation_id: convId, mode, ...(targets[0] ? { model: targets[0].model, provider: targets[0].provider } : {}),
      ...(stored.messageId ? { message_id: stored.messageId } : {}), ...(userMessageId ? { user_message_id: userMessageId } : {}),
      ...(sandboxOutput ? { sandbox_output: sandboxOutput } : {}), ...(sandboxAgentCommand ? { sandbox_agent_command: sandboxAgentCommand } : {}),
      // Chips for the user to re-run a different quick check (Issue 7). Omitted
      // when they already typed an explicit command.
      ...(explicitCommand ? {} : { sandbox_suggestions: sandboxSuggestions }) }, 200, requestId);
  }

  // --- Provider streaming path (Chat and Agent) --------------------------------
  if (wantStream && mode !== "agent" && targets[0]?.client.streamChat) {
    let done = false;
    let full = "";
    let activeTarget: AIRouteTarget = targets[0];
    let streamUsage: AIProviderResponse["usage"] | undefined;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (obj: Record<string, unknown>) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          } catch {
            throw new Error("CLIENT_DISCONNECTED");
          }
        };
        let window = "";
        const recordedSteps: WorkingStep[] = [];
        const upsertStep = (next: WorkingStep) => {
          const idx = recordedSteps.findIndex((s) => s.id === next.id);
          if (idx >= 0) recordedSteps[idx] = next;
          else recordedSteps.push(next);
          emit({ step: next, tier: route.tier });
        };
        let reasoningStartAt: number | null = null;
        let genStartAt: number | null = null;
        let firstTokenAt: number | null = null;
        try {
          emit({
            conversation_id: convId,
            ...(userMessageId ? { user_message_id: userMessageId } : {}),
            mode,
            model: activeTarget.model,
            provider: activeTarget.provider,
            tier: route.tier,
            coding_detected: codingDetected,
            stream_status: "connecting",
          });
          const collaborationPlan = chatImageDataUrl
            ? planCollaboration({ message, pool: poolTargets.slice(0, 1) })
            : planCollaboration({ message, pool: poolTargets, kind: codingDetected ? "code" : undefined });
          upsertStep({
            id: "route",
            label: collaborationPlan.mode === "single" ? `Using ${modelLabel(activeTarget.model)}` : `${poolTargets.length} models working together`,
            detail: [
              collaborationPlan.mode === "single" ? collaborationPlan.reason : poolTargets.map((target) => modelLabel(target.model)).join(" · "),
              pool.manual ? "your selected model" : routeClass.reason,
            ].filter(Boolean).join(" · "),
            status: "done",
            at: Date.now(),
            durationMs: Math.max(1, Date.now() - started),
          });
          // An artifact request that had to be answered without the artifact
          // model is reported exactly once, before the answer starts.
          if (pool.degraded) {
            upsertStep({
              id: `degraded-${pool.degraded.wanted}`,
              label: `${pool.degraded.wanted} unavailable`,
              detail: `${pool.degraded.detail} — answered with ${pool.degraded.used}.`,
              status: "failed",
              at: Date.now(),
            });
          }
          for (const skipped of pool.skipped) {
            upsertStep({ id: `skipped-${skipped.key}`, label: `${skipped.label} is not available`, detail: skipped.reason, status: "failed", at: Date.now() });
          }
          // --- Collaboration: each model does its own part, then the
          // coordinator writes the one answer the user sees.
          let finalMessages = messages;
          let separateText: string | null = null;
          if (collaborationPlan.mode !== "single") {
            const collaboration = await runCollaboration({
              plan: collaborationPlan,
              pool: poolTargets,
              messages,
              requestId,
              deadlineAt: Date.now() + 75_000,
              onEvent: agentOpsComposeOnEvent(agentOpsExecId, (event) => {
                if (event.type === "task_start") {
                  upsertStep({ id: `task-${event.task.id}`, label: `${event.task.role}: ${event.task.responsibility}`, detail: event.label, status: "running", at: Date.now() });
                } else if (event.type === "task_done") {
                  const { result } = event;
                  const replaced = result.attempts.filter((attempt) => attempt.outcome !== "ok").map((attempt) => `${attempt.label} ${attempt.outcome === "skipped" ? "skipped" : "failed"} (${attempt.detail})`);
                  upsertStep({
                    id: `task-${result.task.id}`,
                    label: `${result.task.role}: ${result.task.responsibility}`,
                    detail: result.status === "done" ? [result.label, ...replaced].join(" · ") : replaced.join(" · ") || "No model could take this part",
                    status: result.status === "done" ? "done" : "failed",
                    at: Date.now() - result.durationMs,
                    durationMs: Math.max(1, result.durationMs),
                  });
                } else {
                  upsertStep({ id: "compare", label: event.agreement === "low" ? "Compared outputs — resolving differences" : "Compared outputs", detail: event.detail, status: "done", at: Date.now() });
                }
              }),
            });
            for (const [model, usage] of Object.entries(collaboration.usageByModel)) {
              void logUsage(d, user.uid, model, "chat_collaboration", usage, Date.now() - started, "ok", requestId);
            }
            if (collaborationPlan.mode === "separate") separateText = separateAnswers(collaboration.results);
            else if (collaboration.brief) finalMessages = [...messages.slice(0, -1), collaboration.brief, messages[messages.length - 1]];
          }
          const answerStream = (request: Parameters<typeof streamWithModel>[1]) => {
            if (separateText !== null) {
              const text = separateText;
              return (async function* () {
                for (const part of text.split(/(?<=\n)/)) yield { delta: part, target: activeTarget };
              })();
            }
            return streamWithFallback(poolTargets, { ...request, messages: finalMessages }, {
              onStart: (target) => {
                activeTarget = target;
                void agentOpsHandle({
                  type: "step.start",
                  executionId: agentOpsExecId,
                  agentId: agentOpsRootId,
                  stepId: "generate",
                  label: codingDetected ? "Generating code & solution" : "Writing the answer",
                  model: target.model,
                  provider: target.provider,
                  startedAt: Date.now(),
                });
              },
              onFallback: (from, to, error) => {
                logProviderFailure(error, requestId);
                upsertStep({ id: `fallback-${modelLabel(from.model)}`, label: `${modelLabel(from.model)} did not respond`, detail: fallbackReason(error, to), status: "failed", at: Date.now() });
                void agentOpsHandle([
                  { type: "error", executionId: agentOpsExecId, agentId: agentOpsRootId, stepId: "generate", kind: providerPublicCode(error), message: `${from.model} failed`, isRetryable: true, at: Date.now() },
                  { type: "retry", executionId: agentOpsExecId, agentId: agentOpsRootId, stepId: "generate", attempt: 1, afterMs: 0, at: Date.now() },
                  { type: "recovery", executionId: agentOpsExecId, agentId: agentOpsRootId, strategy: `fallback_${from.model}_to_${to.model}`, at: Date.now() },
                ]);
              },
            });
          };
          if (rag || safeAttachments.length || chatImageDataUrl) {
            upsertStep({
              id: "context",
              label: chatImageDataUrl
                ? "Prepared vision attachment"
                : safeAttachments.length
                  ? `Processed ${safeAttachments.length} attachment${safeAttachments.length === 1 ? "" : "s"}`
                  : "Retrieved verified knowledge",
              status: "done",
              at: Date.now(),
            });
          }
          emit({ stream_status: "streaming" });
          genStartAt = Date.now();
          upsertStep({
            id: "generate",
            label: codingDetected ? "Generating code & solution" : "Writing the answer",
            status: "running",
            at: genStartAt,
          });
          for await (const item of answerStream(
            {
              messages,
              ...(chatImageDataUrl ? { imageDataUrl: chatImageDataUrl } : {}),
              temperature: codingDetected ? 0.3 : 0.5,
              maxTokens: codingDetected ? 4096 : 1600,
              requestId,
              onUsage: (usage) => { streamUsage = usage; },
              onReasoningActivity: (phase) => {
                if (phase === "start" && reasoningStartAt === null) {
                  reasoningStartAt = Date.now();
                  upsertStep({
                    id: "reasoning",
                    label: "Deep reasoning",
                    detail: `${activeTarget.provider} · ${activeTarget.model}`,
                    status: "running",
                    at: reasoningStartAt,
                  });
                } else if (phase === "done" && reasoningStartAt !== null) {
                  const dur = Math.max(1, Date.now() - reasoningStartAt);
                  upsertStep({
                    id: "reasoning",
                    label: "Deep reasoning",
                    detail: `${activeTarget.provider} · ${activeTarget.model}`,
                    status: "done",
                    at: reasoningStartAt,
                    durationMs: dur,
                  });
                }
              },
            },
          )) {
            const delta = item.delta;
            if (firstTokenAt === null) firstTokenAt = Date.now();
            // Per-delta output safety + PII leak filtering.
            const probe = (window + delta).slice(-400);
            const check = validateOutput(probe);
            const leaks = leakedPII(message, delta);
            if (check.ok && leaks.length === 0) {
              full += delta;
              window = (window + delta).slice(-400);
              emit({ delta });
            }
          }
          if (!full.trim()) throw new Error("EMPTY_AI_RESPONSE");
          done = true;
          if (reasoningStartAt !== null) {
            const rStep = recordedSteps.find((s) => s.id === "reasoning");
            if (rStep && rStep.status === "running") {
              upsertStep({ ...rStep, status: "done", durationMs: Math.max(1, Date.now() - reasoningStartAt) });
            }
          }
          upsertStep({
            id: "generate",
            label: codingDetected ? "Generated code & solution" : "Synthesized response",
            status: "done",
            at: genStartAt ?? started,
            durationMs: Math.max(1, Date.now() - (genStartAt ?? started)),
          });
          emit({ stream_status: "finalizing" });
          const streamedReply = stripReasoningContent(full);
          const streamedFiles: AgentFile[] = [];
          const projectId = activeProjectId;
          const analytics = computeAnalytics({
            started,
            firstTokenAt: firstTokenAt ?? started,
            promptTokens: streamUsage?.promptTokens ?? 0,
            completionTokens: streamUsage?.completionTokens ?? 0,
            agentSteps: recordedSteps.length,
            toolsExecuted: 0,
          });
          let degraded = conversationPersistDegraded;
          let stored: Awaited<ReturnType<typeof finalizeChat>> = { messageId: null, versions: [] };
          try {
            stored = await finalizeChat(d, {
              provider: activeTarget.client, providerName: activeTarget.provider, user, conversationId: convId, isTemporary, message,
              redactedMessage: redaction.redacted, reply: streamedReply, history, redaction, started,
              model: activeTarget.model, mode, codingDetected, files: streamedFiles, projectId, requestId, usage: streamUsage,
              tier: route.tier, steps: recordedSteps, taskContext, replace: replaceTarget,
            });
          } catch (error) {
            degraded = true;
            logGatewayFailure("finalize_chat_stream", { requestId, conversationId: convId }, error);
          }
          emit({
            done: true,
            conversation_id: convId,
            ...(stored.messageId ? { message_id: stored.messageId } : {}),
            ...(userMessageId ? { user_message_id: userMessageId } : {}),
            ...(stored.versions.length ? { versions: stored.versions } : {}),
            pii_redacted: !redaction.safe,
            mode,
            model: activeTarget.model,
            provider: activeTarget.provider,
            tier: route.tier,
            // Phase 5: what the request was classified as, which model really
            // answered, and — when the preferred class was unavailable — why.
            routing: {
              intent: routeClass.intent,
              signals: routeClass.signals,
              manual: pool.manual,
              degraded: pool.degraded,
            },
            steps: recordedSteps,
            duration_ms: Math.max(1, Date.now() - started),
            coding_detected: codingDetected,
            files: streamedFiles,
            project_id: projectId,
            analytics,
            stream_status: "complete",
            ...(degraded ? { storage_degraded: true } : {}),
          });
          // Await the terminal event so the "completed" execution is persisted
          // before the stream closes (serverless fire-and-forget safety).
          await agentOpsHandle([
            {
              type: "step.done",
              executionId: agentOpsExecId,
              agentId: agentOpsRootId,
              stepId: "generate",
              status: "done",
              model: activeTarget.model,
              attempts: [{ model: activeTarget.model, label: modelLabel(activeTarget.model), outcome: "ok", detail: activeTarget.provider }],
              durationMs: Math.max(1, Date.now() - (genStartAt ?? started)),
              usage: streamUsage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
              detail: streamedReply.slice(0, 120),
              finishedAt: Date.now(),
            },
            {
              type: "execution.end",
              executionId: agentOpsExecId,
              status: "completed",
              outcome: "success",
              endedAt: Date.now(),
              totalDurationMs: Math.max(1, Date.now() - started),
            },
          ]);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "stream error";
          await agentOpsHandle([
            {
              type: "error",
              executionId: agentOpsExecId,
              agentId: agentOpsRootId,
              kind: msg === "CLIENT_DISCONNECTED" ? "CLIENT_DISCONNECTED" : providerPublicCode(e),
              message: msg.slice(0, 200),
              isRetryable: msg === "CLIENT_DISCONNECTED",
              at: Date.now(),
            },
            {
              type: "execution.end",
              executionId: agentOpsExecId,
              status: msg === "CLIENT_DISCONNECTED" ? "cancelled" : "failed",
              outcome: msg === "CLIENT_DISCONNECTED" ? "user_abort" : "provider_failure",
              endedAt: Date.now(),
              totalDurationMs: Math.max(1, Date.now() - started),
            },
          ]);
          if (msg !== "CLIENT_DISCONNECTED") {
            logProviderFailure(e, requestId);
            if (!full.trim()) await logUsage(d, user.uid, activeTarget.model, "chat", streamUsage ?? {}, Date.now() - started, "error", requestId);
          }
          // Persist whatever actually streamed so Stop / disconnect doesn't
          // throw the reply away — the client can keep it on screen too.
          if (full && !done) {
            try {
              await finalizeChat(d, {
                provider: activeTarget.client, providerName: activeTarget.provider, user, conversationId: convId, isTemporary, message,
                redactedMessage: redaction.redacted, reply: full, history, redaction, started,
                model: activeTarget.model, mode, codingDetected, requestId, usage: streamUsage, usageStatus: "partial", taskContext,
                replace: replaceTarget,
              });
              done = true;
            } catch {
              if (msg !== "CLIENT_DISCONNECTED") await logUsage(d, user.uid, activeTarget.model, "chat", streamUsage ?? {}, Date.now() - started, "partial", requestId);
            }
          }
          if (msg !== "CLIENT_DISCONNECTED") {
            try {
              emit({ error: providerPublicCode(e), conversation_id: convId, ...(userMessageId ? { user_message_id: userMessageId } : {}) });
            } catch {
              /* client gone */
            }
          }
        } finally {
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-QORVYNA-Request-ID": requestId,
      },
    });
  }

  // --- Non-streaming conversation path (never writes project files) ----------
  let rawReply: string;
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let toolsExecuted = 0;
  let toolCallsProcessed = 0;
  let toolRounds = 0;
  let activeTarget: AIRouteTarget = targets[0];
  const nonStreamSteps: WorkingStep[] = [];
  let sawReasoning = false;
  try {
    const safeTools = mode === "agent" && targets[0].client.supportsToolCalls ? modelCallableTools() : [];
    const agentMessages = [...messages];
    const callStarted = Date.now();
    const firstRequest = {
      messages: agentMessages,
      ...(chatImageDataUrl ? { imageDataUrl: chatImageDataUrl } : {}),
      ...(safeTools.length ? { tools: safeTools } : {}),
      temperature: mode === "agent" ? 0.25 : 0.5,
      maxTokens: mode === "agent" ? 16384 : codingDetected ? 4096 : 1600,
      requestId,
      onReasoningActivity: () => { sawReasoning = true; },
    };
    let result: Awaited<ReturnType<typeof completeWithModel>>;
    let fallbackNote = "";
    try {
      result = await completeWithModel(targets, firstRequest);
    } catch (error) {
      // The lead model could not answer: continue with the next suitable
      // model in the user's pool. If none can, report the real error.
      const others = poolTargets.slice(1).filter((target) => !safeTools.length || target.client.supportsToolCalls);
      const { completed } = others.length ? await completeWithFallback(others, () => firstRequest) : { completed: null };
      if (!completed) throw error;
      logProviderFailure(error, requestId);
      fallbackNote =
        error instanceof AIProviderError && error.code === "CLOUDFLARE_QUOTA_EXHAUSTED"
          ? "Cloudflare free quota exhausted for today (resets 00:00 UTC)"
          : `${modelLabel(targets[0].model)} did not respond`;
      result = completed;
    }
    activeTarget = result.target;
    nonStreamSteps.push({
      id: "route",
      label: `Using ${modelLabel(activeTarget.model)}`,
      detail: fallbackNote || undefined,
      status: "done",
      at: started,
      durationMs: Math.max(1, callStarted - started),
    });
    if (sawReasoning) {
      nonStreamSteps.push({
        id: "reasoning",
        label: "Deep reasoning",
        detail: `${activeTarget.provider} · ${activeTarget.model}`,
        status: "done",
        at: callStarted,
      });
    }
    usage = { ...result.response.usage };

    // Model-directed execution is limited to explicitly reviewed read-only
    // tools. Every invocation still passes through the authenticated gateway,
    // which validates args, scopes, permissions, rate limits, and audits it.
    // Side-effecting tools remain manual/approval-gated and are not advertised.
    while (safeTools.length && result.response.toolCalls?.length && toolRounds < 4) {
      toolRounds += 1;
      const calls = result.response.toolCalls;
      agentMessages.push({ role: "assistant", content: result.response.content ?? "", tool_calls: calls });
      for (const call of calls) {
        const name = typeof call.function?.name === "string" ? call.function.name : "";
        const toolStart = Date.now();
        let toolResult: { ok: boolean; data?: Record<string, unknown>; message?: string; error?: string; request_id?: string };
        await recordAgentToolSelection(d, user.uid, name.slice(0, 64), "Provider model requested an Agent tool.");
        toolCallsProcessed += 1;
        if (toolCallsProcessed > 3) {
          toolResult = { ok: false, error: "AGENT_TOOL_CALL_LIMIT" };
        } else {
          try {
            const parsed = JSON.parse(call.function.arguments || "{}");
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Tool arguments must be a JSON object.");
            toolResult = await executeAgentTool(d, user, name, parsed, { modelInitiated: true, executionId: agentOpsExecId, ...(convId ? { conversationId: convId } : {}) });
            toolsExecuted += 1;
          } catch (error) {
            toolResult = { ok: false, error: error instanceof Error ? error.message.slice(0, 160) : "INVALID_TOOL_ARGUMENTS" };
          }
        }
        nonStreamSteps.push({
          id: `tool:${toolRounds}:${name}`,
          label: `Executed tool · ${name || "tool"}`,
          status: toolResult.ok ? "done" : "failed",
          at: toolStart,
          durationMs: Math.max(1, Date.now() - toolStart),
        });
        const toolCallId = typeof call.id === "string" ? call.id.slice(0, 128) : "invalid_tool_call";
        agentMessages.push({ role: "tool", tool_call_id: toolCallId, name: name.slice(0, 64), content: JSON.stringify(toolResult).slice(0, 6000) });
      }
      if (getServerAgentOps().isOpen(agentOpsExecId)) break;
      result = await completeWithModel([result.target], {
        messages: agentMessages,
        ...(toolCallsProcessed < 3 ? { tools: safeTools } : {}),
        temperature: 0.25,
        maxTokens: 4096,
        requestId,
      });
      activeTarget = result.target;
      usage = {
        promptTokens: usage.promptTokens + result.response.usage.promptTokens,
        completionTokens: usage.completionTokens + result.response.usage.completionTokens,
        totalTokens: usage.totalTokens + result.response.usage.totalTokens,
      };
    }
    rawReply = result.response.content;
    if (!rawReply.trim()) throw new Error("AGENT_TOOL_LOOP_RETURNED_NO_FINAL_ANSWER");
    nonStreamSteps.push({
      id: "generate",
      label: codingDetected ? "Generated code & solution" : "Synthesized response",
      status: "done",
      at: Date.now(),
      durationMs: Math.max(1, Date.now() - callStarted),
    });
  } catch (error) {
    logProviderFailure(error, requestId);
    await logUsage(d, user.uid, activeTarget?.model ?? selectedModel, "chat", {}, Date.now() - started, "error", requestId);
    await agentOpsHandle([
      {
        type: "error",
        executionId: agentOpsExecId,
        agentId: agentOpsRootId,
        kind: providerPublicCode(error),
        message: error instanceof Error ? error.message.slice(0, 200) : "provider_error",
        isRetryable: error instanceof AIProviderError ? error.retryable : false,
        at: Date.now(),
      },
      {
        type: "execution.end",
        executionId: agentOpsExecId,
        status: "failed",
        outcome: "provider_failure",
        endedAt: Date.now(),
        totalDurationMs: Math.max(1, Date.now() - started),
      },
    ]);
    return json({ error: providerPublicCode(error), conversation_id: convId, ...(userMessageId ? { user_message_id: userMessageId } : {}), ...providerDiagnostic(error, targets.length) }, providerStatus(error), requestId);
  }

  // Never persist or render the model's chain-of-thought. Providers already
  // drop reasoning, but scrub once more here as a safety net (some mirrors
  // return thinking inside `content`).
  rawReply = stripReasoningContent(rawReply);
  const check = validateOutput(rawReply);
  if (!check.ok) {
    await logSafety(d, user.uid, "output_blocked", check.reason ?? "unknown");
    rawReply = "I'm sorry — I can only provide defensive, safe guidance. Tell me the legitimate goal and I'll help with a safe implementation.";
  }
  const leaks = leakedPII(message, rawReply);
  if (leaks.length > 0) {
    await logSafety(d, user.uid, "pii_detected", "response echoed PII");
    for (const l of leaks) rawReply = rawReply.replaceAll(l, "[redacted]");
  }

  const reply = rawReply.trim();
  const files: AgentFile[] = [];
  const projectId = activeProjectId;

  let finalizeFailed = conversationPersistDegraded;
  let stored: Awaited<ReturnType<typeof finalizeChat>> = { messageId: null, versions: [] };
  try {
    stored = await finalizeChat(d, {
      provider: activeTarget.client, providerName: activeTarget.provider, user, conversationId: convId, isTemporary, message,
      redactedMessage: redaction.redacted, reply, history, redaction, started,
      model: activeTarget.model, mode, codingDetected, files, projectId, requestId, usage,
      tier: route.tier, steps: nonStreamSteps, taskContext, replace: replaceTarget,
    });
  } catch (error) {
    // The AI answered — never convert that into a request failure. Surface the
    // degraded persistence honestly instead.
    finalizeFailed = true;
    logGatewayFailure("finalize_chat", { requestId, conversationId: convId }, error);
  }
  // Await the terminal event so the "completed" execution is persisted before
  // the JSON response is returned (serverless fire-and-forget safety).
  await agentOpsHandle([
    {
      type: "step.done",
      executionId: agentOpsExecId,
      agentId: agentOpsRootId,
      stepId: "generate",
      status: "done",
      model: activeTarget.model,
      attempts: [{ model: activeTarget.model, label: modelLabel(activeTarget.model), outcome: "ok", detail: activeTarget.provider }],
      durationMs: Math.max(1, Date.now() - started),
      usage,
      detail: reply.slice(0, 120),
      finishedAt: Date.now(),
    },
    {
      type: "execution.end",
      executionId: agentOpsExecId,
      status: "completed",
      outcome: "success",
      endedAt: Date.now(),
      totalDurationMs: Math.max(1, Date.now() - started),
    },
  ]);
  return json({
    reply,
    files,
    conversation_id: convId,
    ...(stored.messageId ? { message_id: stored.messageId } : {}),
    ...(userMessageId ? { user_message_id: userMessageId } : {}),
    ...(stored.versions.length ? { versions: stored.versions } : {}),
    project_id: projectId,
    refused: false,
    pii_redacted: !redaction.safe,
    mode,
    model: activeTarget.model,
    provider: activeTarget.provider,
    tier: route.tier,
    steps: nonStreamSteps,
    duration_ms: Math.max(1, Date.now() - started),
    coding_detected: codingDetected,
    usage,
    analytics: computeAnalytics({
      started,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      agentSteps: 1,
      toolsExecuted,
    }),
    ...(finalizeFailed ? { storage_degraded: true } : {}),
    request_id: requestId,
  }, 200, requestId);
}

async function handleImage(d: Db, user: SessionUser, body: Record<string, unknown>) {
  const started = Date.now();
  const requestId = requestIdFrom(body);
  const prompt = typeof body.message === "string" ? body.message.trim() : (typeof body.prompt === "string" ? body.prompt.trim() : "");
  if (!prompt) return json({ error: "MESSAGE_REQUIRED" }, 400, requestId);
  if (prompt.length > 4000) return json({ error: "MESSAGE_TOO_LONG" }, 400, requestId);
  if (!(await isImageGenerationConfigured(d))) return json({ error: "IMAGE_NOT_CONFIGURED" }, 503, requestId);

  const conversationId = typeof body.conversation_id === "string" ? body.conversation_id : null;
  const isTemporary = body.is_temporary === true;
  let convId = conversationId;
  try {
    if (!convId) {
      const created = await d.collection("conversations").add({
        user_id: user.uid,
        title: prompt.replace(/\s+/g, " ").slice(0, 60),
        mode: "image",
        is_temporary: isTemporary,
        summary: "",
        archived_at: null,
        deleted_at: null,
        created_at: nowTs(),
        updated_at: nowTs(),
      });
      convId = created.id;
    }
    await d.collection("conversations").doc(convId).collection("messages").add({
      role: "user",
      content: prompt,
      metadata: { mode: "image" },
      created_at: nowTs(),
    });
  } catch (error) {
    logGatewayFailure("image_persist_user", { requestId }, error);
  }

  try {
    const image = await generateImage(d, prompt);
    const dataUrl = `data:${image.mime};base64,${image.b64}`;
    const reply = "Image ready.";
    const imageSteps: WorkingStep[] = [
      {
        id: "prompt",
        label: "Prompt prepared",
        status: "done",
        detail: image.provider,
        at: started,
      },
      {
        id: "render",
        label: "Image rendered",
        status: "done",
        detail: image.model,
        durationMs: Math.max(1, Date.now() - started),
        at: Date.now(),
      },
    ];
    if (convId) {
      try {
        await d.collection("conversations").doc(convId).collection("messages").add({
          role: "assistant",
          content: reply,
          metadata: { mode: "image", image_data_url: dataUrl, model: image.model, provider: image.provider, steps: imageSteps },
          created_at: nowTs(),
        });
      } catch (error) {
        logGatewayFailure("image_persist_assistant", { requestId }, error);
      }
    }
    await logUsage(d, user.uid, image.model, "image", {}, Date.now() - started, "ok", requestId);
    return json({
      reply,
      conversation_id: convId,
      mode: "image",
      image: { mime: image.mime, data_url: dataUrl },
      image_url: dataUrl,
      model: image.model,
      provider: image.provider,
      steps: imageSteps,
      image_status: "ready",
      analytics: computeAnalytics({ started, completionTokens: 0, toolsExecuted: 1, agentSteps: 4 }),
      request_id: requestId,
    }, 200, requestId);
  } catch (error) {
    const code = imageErrorCode(error);
    console.error("[QORVYNA] image generation failed", code, error);
    await logUsage(d, user.uid, "image", "image", {}, Date.now() - started, "error", requestId);
    return json({ error: code, conversation_id: convId, image_status: "failed" }, code === "IMAGE_NOT_CONFIGURED" ? 503 : 502, requestId);
  }
}

async function handleOrchestrate(d: Db, user: SessionUser, body: Record<string, unknown>) {
  const started = Date.now();
  const requestId = requestIdFrom(body);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return json({ error: "MESSAGE_REQUIRED" }, 400, requestId);
  const tasks = planOrchestrator(message);
  const sections: Array<{ id: string; title: string; mode: string; reply?: string; error?: string; image_data_url?: string }> = [];
  for (const task of tasks) {
    if (task.mode === "image") {
      if (!(await isImageGenerationConfigured(d))) {
        sections.push({ id: task.id, title: task.title, mode: task.mode, error: "IMAGE_NOT_CONFIGURED" });
        continue;
      }
      try {
        const image = await generateImage(d, task.prompt);
        sections.push({ id: task.id, title: task.title, mode: task.mode, reply: "Image ready.", image_data_url: `data:${image.mime};base64,${image.b64}` });
      } catch (error) {
        sections.push({ id: task.id, title: task.title, mode: task.mode, error: imageErrorCode(error) });
      }
      continue;
    }
    const coding = task.mode === "code" || task.mode === "agent";
    const taskTier: "high" | "low" = coding || task.mode === "study" || task.mode === "research" ? "high" : "low";
    const targets = (await resolvePool(d, user.uid, null, { intent: coding ? "artifact" : "conversation" })).targets;
    if (!targets.length) {
      sections.push({ id: task.id, title: task.title, mode: task.mode, error: "AI_GATEWAY_NOT_CONFIGURED" });
      continue;
    }
    try {
      // Fallback-capable: with Cloudflare configured the pool holds Cloudflare
      // first and the existing provider second — a failed primary must not
      // fail the section when a fallback can answer it.
      const { completed } = await completeWithFallback(targets, () => ({
        messages: [
          ...buildModeSystemMessages(task.mode, "", undefined, { routing: routingFromTargets(targets) }),
          { role: "user", content: task.prompt },
        ],
        temperature: 0.4,
        maxTokens: 1800,
        requestId,
      }));
      if (!completed) {
        throw new AIProviderError({
          provider: targets[0].provider,
          model: targets[0].model,
          type: "provider_unavailable",
          detail: "no configured route answered this request",
        });
      }
      sections.push({ id: task.id, title: task.title, mode: task.mode, reply: stripReasoningContent(completed.response.content) });
    } catch (error) {
      sections.push({ id: task.id, title: task.title, mode: task.mode, error: providerPublicCode(error) });
    }
  }
  const reply = sections.map((s) => {
    if (s.error) return `## ${s.title}\n\n_${s.error}_`;
    return `## ${s.title}\n\n${s.reply ?? ""}`;
  }).join("\n\n");
  let convId = typeof body.conversation_id === "string" ? body.conversation_id : null;
  try {
    if (!convId) {
      const created = await d.collection("conversations").add({
        user_id: user.uid, title: message.slice(0, 60), mode: "orchestrator", is_temporary: false,
        summary: "", archived_at: null, deleted_at: null, created_at: nowTs(), updated_at: nowTs(),
      });
      convId = created.id;
    }
    await d.collection("conversations").doc(convId).collection("messages").add({ role: "user", content: message, metadata: { mode: "orchestrator" }, created_at: nowTs() });
    await d.collection("conversations").doc(convId).collection("messages").add({
      role: "assistant", content: reply, metadata: { mode: "orchestrator", orchestrator: sections.map((s) => ({ id: s.id, title: s.title, status: s.error ? "failed" : "completed", image_data_url: s.image_data_url })) }, created_at: nowTs(),
    });
  } catch (error) {
    logGatewayFailure("orchestrate_persist", { requestId }, error);
  }
  await logUsage(d, user.uid, "orchestrator", "chat", {}, Date.now() - started, "ok", requestId);
  return json({
    reply,
    conversation_id: convId,
    mode: "orchestrator",
    tasks: sections,
    analytics: computeAnalytics({ started, agentSteps: tasks.length, toolsExecuted: sections.filter((s) => !s.error).length }),
    request_id: requestId,
  }, 200, requestId);
}

// ---------------------------------------------------------------------------
// Scan action (screenshot analysis, spec §14)
// ---------------------------------------------------------------------------
async function handleScan(_d: Db, _user: SessionUser, body: Record<string, unknown>) {
  // Screenshot analysis needs a model that can read images. QORVYNA runs only
  // GPT OSS 120B, a text model, and never routes to another model — so this
  // is reported honestly instead of being answered by a different model.
  void _d; void _user;
  return json({
    error: "VISION_NOT_SUPPORTED",
    detail: `${QORVYNA_MODEL_LABEL} cannot read images. Paste the text from the screenshot into the chat or the scanner's text box instead.`,
  }, 422, requestIdFrom(body));
}

// ---------------------------------------------------------------------------
// Public status reports configuration only. It must never consume inference
// quota, and configuration is not proof that a provider is available.
// ---------------------------------------------------------------------------
/** Derive a conversation title from the first user message. Short utterances
 * ("hi", "ok") fall back to a generic title so the history list does not become
 * five rows titled "hi" (review P1-2). */
function deriveTitle(message: string): string {
  const cleaned = message.replace(/\s+/g, " ").trim();
  if (cleaned.length >= 6) return cleaned.slice(0, 60);
  return "New chat";
}

async function handleHealth(mode: ChatMode = "general") {
  let d: Db | null = null;
  try { d = adminDb(); } catch { /* environment-only configuration */ }
  const targets = await createAIRoutesFromDb(d, mode === "agent");
  if (!targets.length) return json({ status: "unconfigured", mode }, 503);
  const target = targets[0];
  // Configuration alone is not evidence of liveness. Run the provider's real
  // 1-token probe (TTL-cached per provider+model via provider-health.ts) so the
  // admin badge and sidebar popover reflect an actual inference round-trip
  // instead of a permanently-"Unknown" status (review P0-3).
  const probeStarted = Date.now();
  let ok = false;
  try {
    ok = await target.client.healthCheck();
  } catch {
    ok = false;
  }
  const latencyMs = Date.now() - probeStarted;
  return json(
    {
      status: ok ? "online" : "unavailable",
      mode,
      provider: target.provider,
      chat_model: target.model,
      probe_ms: latencyMs,
      scope: "configured-provider-health-not-user-selection",
    },
    ok ? 200 : 503,
  );
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const requestId = crypto.randomUUID();
  logAIConfiguration();
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = body.action;

    // Health is intentionally unauthenticated (no user JWT required).
    if (action === "health") return await handleHealth(body.mode === "agent" ? "agent" : "general");

    const user = await getUser(req);
    if (!user) return json({ error: "UNAUTHENTICATED" }, 401);

    const d = adminDb();
    if (action === "cancel_pending_task") {
      if (user.deviceId) return json({ error: "DEVICE_SCOPE_DENIED" }, 403);
      const id = typeof body.conversation_id === "string" ? body.conversation_id.slice(0, 128) : "";
      if (!id) return json({ error: "CONVERSATION_NOT_FOUND" }, 404);
      const ref = d.collection("conversations").doc(id);
      const conversation = await ref.get();
      if (!conversation.exists || conversation.data()?.user_id !== user.uid || conversation.data()?.deleted_at) return json({ error: "CONVERSATION_NOT_FOUND" }, 404);
      const original = typeof body.original_request === "string" ? body.original_request.slice(0, 12_000) : "";
      const pending = (await ref.collection("messages").get()).docs
        .sort(descDoc("created_at"))
        .find((doc) => doc.data().role === "assistant" && doc.data().metadata?.agent_task)?.data().metadata?.agent_task as PendingAgentTask | undefined;
      if (!pending || pending.state !== "CLARIFICATION_REQUIRED" || pending.originalRequest !== original) return json({ error: "NO_PENDING_TASK" }, 409);
      await ref.collection("messages").add({ role: "user", content: "Cancel the task", metadata: { mode: "agent" }, created_at: nowTs() });
      const reply = "Okay, I won't start the build. Your existing project is unchanged.";
      await ref.collection("messages").add({ role: "assistant", content: reply, metadata: { mode: "agent", execution_state: "CONVERSATION", agent_task: { ...pending, state: "CONVERSATION" } }, created_at: nowTs() });
      await ref.set({ updated_at: nowTs() }, { merge: true });
      // A provider-side clarification may have opened a durable Agent task;
      // explicit pre-build questions have none. Cancel only the bound task.
      if (pending.taskId) {
        try { await cancelAgentTask(d, user, pending.taskId); }
        catch (error) { logGatewayFailure("cancel_agent_task", { conversationId: id }, error); }
      }
      return json({ reply, conversation_id: id });
    }
    if (action === "chat") {
      const denied = deviceScopeResponse(user, "chat:write");
      if (denied) return denied;
      return await handleChat(d, user, body);
    }
    if (user.deviceId) return json({ error: "DEVICE_SCOPE_DENIED" }, 403);
    if (action === "scan") return await handleScan(d, user, body);
    if (action === "image") return await handleImage(d, user, body);
    if (action === "orchestrate") return await handleOrchestrate(d, user, body);
    return json({ error: "UNKNOWN_ACTION" }, 400);
  } catch (e) {
    if (e instanceof AIProviderError) logProviderFailure(e, requestId);
    else logGatewayFailure("route", { requestId }, e);
    return json({ error: "INTERNAL", request_id: requestId }, 500, requestId);
  }
}
