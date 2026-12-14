import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { adminDb, nowTs } from "@/lib/firebase/admin";
import { getSessionUser } from "@/lib/firebase/session";
import { isCloudinaryConfigured } from "@/lib/env";
import { isOwnedChatAudioPath, matchesAudioContainer } from "@/lib/ai/audio";
import { cloudflareCredentials } from "@/lib/ai/cloudflare";
import { AIProviderError, logProviderFailure, providerPublicCode, providerErrorFromResponse } from "@/lib/ai/provider-error";
import { deletePrivateAudio, downloadPrivateAudio, uploadPrivateAudio } from "@/lib/server/cloudinary";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { cleanupStaleVoiceDrafts } from "@/lib/server/voice-cleanup";
import {
  isLikelyWhisperHallucination,
  normalizeDetectedLanguage,
  whisperLanguageHint,
  type WhisperSegmentLike,
} from "@/lib/voice-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_AUDIO_BYTES = 24 * 1024 * 1024;
const ALLOWED_AUDIO_TYPES = new Set([
  "audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/mpga", "audio/ogg", "audio/opus",
  "audio/wav", "audio/webm", "audio/3gpp", "audio/x-aac", "audio/x-wav",
]);

function providerStatus(error: unknown): number {
  if (error instanceof AIProviderError) {
    if (error.type === "empty_response") return 422;
    if (error.type === "authentication") return 503;
    if (error.type === "timeout") return 504;
    if (error.type === "invalid_request") return 400;
    if (error.type === "rate_limit" || error.type === "billing" || error.type === "provider_unavailable") return 503;
  }
  return 502;
}

function keyPresent(v: string | undefined): string {
  const s = v?.trim() ?? "";
  return s && !s.endsWith("...") && !s.startsWith("YOUR-") && !s.startsWith("replace-with") ? s : "";
}

type Transcription = {
  transcript: string;
  model: string;
  provider: string;
  usage: Record<string, unknown>;
};

async function transcribeViaOpenAICompatible(opts: {
  baseUrl: string;
  apiKey: string;
  providerLabel: "Groq" | "OpenAI";
  model: string;
  bytes: Buffer;
  filename: string;
  mimeType: string;
  /** ISO-639-1 hint; empty = let the model detect the language. */
  language?: string;
  signal?: AbortSignal;
}): Promise<Transcription> {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array(opts.bytes)], { type: opts.mimeType }), opts.filename);
  fd.append("model", opts.model);
  if (opts.language) fd.append("language", opts.language);
  fd.append("response_format", "verbose_json");
  const res = await fetch(`${opts.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.apiKey}` },
    body: fd,
    signal: opts.signal ?? AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw providerErrorFromResponse(opts.providerLabel, opts.model, res, detail);
  }
  const data = (await res.json()) as {
    text?: string;
    language?: string;
    segments?: WhisperSegmentLike[];
  };
  const transcript = typeof data.text === "string" ? data.text.trim() : "";
  if (!transcript || isLikelyWhisperHallucination(transcript, data.segments)) {
    throw new AIProviderError({
      provider: opts.providerLabel,
      model: opts.model,
      type: "empty_response",
      detail: "No clear speech detected",
    });
  }
  return {
    transcript,
    model: opts.model,
    provider: opts.providerLabel,
    usage: { detected_language: normalizeDetectedLanguage(data.language) ?? (opts.language || null) },
  };
}

async function transcribeViaCloudflareWhisper(opts: {
  accountId: string;
  apiToken: string;
  model: string;
  bytes: Buffer;
  language?: string;
  signal?: AbortSignal;
}): Promise<Transcription> {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(opts.accountId)}/ai/run/${opts.model}`;
  const payload: Record<string, unknown> = {
    audio: opts.bytes.toString("base64"),
  };
  if (opts.language) payload.language = opts.language;

  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${opts.apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: opts.signal ?? AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw providerErrorFromResponse("Cloudflare", opts.model, res, detail);
  }
  const raw = (await res.json()) as {
    result?: { text?: string; transcription_info?: { language?: string }; segments?: WhisperSegmentLike[] };
    text?: string;
  };
  const body = raw.result ?? raw;
  const transcript = typeof body.text === "string" ? body.text.trim() : "";
  const segments = raw.result?.segments;
  if (!transcript || isLikelyWhisperHallucination(transcript, segments)) {
    throw new AIProviderError({
      provider: "Cloudflare",
      model: opts.model,
      type: "empty_response",
      detail: "No clear speech detected",
    });
  }
  const detectedRaw = raw.result?.transcription_info?.language;
  return {
    transcript,
    model: opts.model,
    provider: "Cloudflare",
    usage: { detected_language: normalizeDetectedLanguage(detectedRaw) ?? (opts.language || null) },
  };
}

async function transcribeViaLocalWhisper(opts: {
  baseUrl: string;
  bytes: Buffer;
  filename: string;
  mimeType: string;
  language?: string;
  signal?: AbortSignal;
}): Promise<Transcription> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(opts.bytes)], { type: opts.mimeType }), opts.filename);
  form.append("response_format", "json");
  form.append("temperature", "0");
  if (opts.language) form.append("language", opts.language);
  const timeout = AbortSignal.timeout(110_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const response = await fetch(`${opts.baseUrl.replace(/\/+$/, "")}/inference`, {
    method: "POST",
    body: form,
    signal,
  });
  if (!response.ok) throw new Error(`Local Whisper returned HTTP ${response.status}.`);
  const result = await response.json() as { text?: string; language?: string; segments?: WhisperSegmentLike[] };
  const transcript = typeof result.text === "string" ? result.text.trim() : "";
  if (!transcript || isLikelyWhisperHallucination(transcript, result.segments)) {
    throw new AIProviderError({ provider: "Local", model: "whisper.cpp-base-q5_1", type: "empty_response", detail: "No clear speech detected" });
  }
  return {
    transcript,
    model: "whisper.cpp-base-q5_1",
    provider: "Local Whisper",
    usage: { detected_language: normalizeDetectedLanguage(result.language) ?? (opts.language || null), local: true },
  };
}

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  const groqKey = keyPresent(process.env.GROQ_API_KEY);
  const openaiKey = keyPresent(process.env.OPENAI_API_KEY);
  const cfCreds = cloudflareCredentials();
  // Local speech is optional. Only try it when the deployment explicitly
  // configured the endpoint; a baked-in loopback default made deployments
  // without Whisper appear configured and delayed the hosted-provider fallback.
  const localWhisperUrl = process.env.QORVYNA_LOCAL_WHISPER_URL?.trim() || "";
  const hasProvider = Boolean(localWhisperUrl || groqKey || openaiKey || cfCreds);
  if (!hasProvider) return NextResponse.json({ error: "VOICE_TRANSCRIPTION_NOT_CONFIGURED" }, { status: 503 });

  const form = await req.formData().catch(() => null);
  const localOnly = String(form?.get("local_only") ?? "") === "1";
  if (localOnly && !localWhisperUrl) return NextResponse.json({ error: "LOCAL_VOICE_NOT_CONFIGURED" }, { status: 503 });
  const languageHint = whisperLanguageHint(typeof form?.get("language") === "string" ? String(form.get("language")) : "");
  const wantsStorage = String(form?.get("store") ?? "1") !== "0";
  const storageReady = isCloudinaryConfigured();
  const persist = wantsStorage && storageReady;
  if (typeof form?.get("audio_asset_id") === "string" && !storageReady) return NextResponse.json({ error: "VOICE_STORAGE_NOT_CONFIGURED" }, { status: 503 });
  const d = adminDb();
  await cleanupStaleVoiceDrafts(d).catch(() => {});
  const retryId = typeof form?.get("audio_asset_id") === "string" ? String(form.get("audio_asset_id")) : "";
  const file = form?.get("audio");
  let id: string;
  let mimeType: string;
  let bytes: Buffer;
  let filename: string;
  let audioRef: ReturnType<ReturnType<ReturnType<typeof adminDb>["collection"]>["doc"]> | null = null;
  if (retryId) {
    if (!/^[a-f0-9-]{36}$/i.test(retryId)) return NextResponse.json({ error: "AUDIO_NOT_FOUND" }, { status: 404 });
    id = retryId;
    audioRef = d.collection("chat_audio_assets").doc(id);
    const record = (await audioRef.get()).data();
    if (record?.user_id !== user.uid || record?.conversation_id || !isOwnedChatAudioPath(user.uid, String(record.storage_public_id ?? ""))) {
      return NextResponse.json({ error: "AUDIO_NOT_FOUND" }, { status: 404 });
    }
    mimeType = String(record.mime_type ?? "").split(";")[0];
    const downloaded = await downloadPrivateAudio(record.storage_public_id, String(record.storage_format ?? ""));
    if (!downloaded || !ALLOWED_AUDIO_TYPES.has(mimeType) || downloaded.bytes.length > MAX_AUDIO_BYTES) return NextResponse.json({ error: "AUDIO_UNAVAILABLE" }, { status: 503 });
    bytes = downloaded.bytes;
    filename = `voice.${String(record.storage_format ?? "webm")}`;
  } else {
    if (!(file instanceof File)) return NextResponse.json({ error: "AUDIO_REQUIRED" }, { status: 400 });
    mimeType = file.type.toLowerCase().split(";")[0];
    if (!ALLOWED_AUDIO_TYPES.has(mimeType)) return NextResponse.json({ error: "AUDIO_TYPE_UNSUPPORTED" }, { status: 415 });
    if (!file.size || file.size > MAX_AUDIO_BYTES) return NextResponse.json({ error: "AUDIO_SIZE_INVALID", max_bytes: MAX_AUDIO_BYTES }, { status: 413 });
    bytes = Buffer.from(await file.arrayBuffer());
    filename = file.name || "voice.webm";
    id = randomUUID();
    if (persist) audioRef = d.collection("chat_audio_assets").doc(id);
  }
  if (!matchesAudioContainer(bytes, mimeType)) return NextResponse.json({ error: "AUDIO_CONTENT_INVALID" }, { status: 415 });
  if (!retryId && persist && audioRef) {
    let stored: Awaited<ReturnType<typeof uploadPrivateAudio>>;
    try {
      stored = await uploadPrivateAudio(user.uid, bytes, filename);
    } catch (error) {
      console.error("[QORVYNA] private voice upload failed", { uid: user.uid, detail: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      return NextResponse.json({ error: "VOICE_UPLOAD_FAILED" }, { status: 502 });
    }
    try {
      const duration = Number(form?.get("duration_ms") ?? 0);
      const samples = String(form?.get("waveform") ?? "").split(",").slice(0, 64).map(Number);
      await audioRef.create({
        user_id: user.uid, storage_provider: "cloudinary", storage_public_id: stored.publicId,
        storage_version: stored.version, storage_format: stored.format, mime_type: mimeType,
        bytes: stored.bytes, duration_ms: Number.isFinite(duration) ? Math.max(0, Math.min(duration, 600_000)) : 0,
        waveform: samples.length >= 4 && samples.every((n) => Number.isInteger(n) && n >= 0 && n <= 100) ? samples : [],
        transcription_status: "processing", created_at: nowTs(),
      });
    } catch (error) {
      await deletePrivateAudio(stored.publicId);
      console.error("[QORVYNA] voice metadata persistence failed", { uid: user.uid, detail: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      return NextResponse.json({ error: "VOICE_STORAGE_FAILED" }, { status: 503 });
    }
  }

  const startedAt = Date.now();
  let usedModel = "whisper-large-v3-turbo";

  try {
    const attempts: Array<{ model: string; run: () => Promise<Transcription> }> = [];
    if (localWhisperUrl) attempts.push({
      model: "whisper.cpp-base",
      run: () => transcribeViaLocalWhisper({
        baseUrl: localWhisperUrl,
        bytes,
        filename,
        mimeType,
        language: languageHint,
        signal: req.signal,
      }),
    });
    if (!localOnly && groqKey) {
      const model = process.env.GROQ_AUDIO_MODEL?.trim() || "whisper-large-v3-turbo";
      attempts.push({
        model,
        run: () => transcribeViaOpenAICompatible({
          baseUrl: "https://api.groq.com/openai/v1",
          apiKey: groqKey,
          providerLabel: "Groq",
          model,
          bytes,
          filename,
          mimeType,
          language: languageHint,
          signal: req.signal,
        }),
      });
    }
    if (!localOnly && openaiKey) {
      const model = process.env.OPENAI_AUDIO_MODEL?.trim() || "whisper-1";
      attempts.push({
        model,
        run: () => transcribeViaOpenAICompatible({
          baseUrl: process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1",
          apiKey: openaiKey,
          providerLabel: "OpenAI",
          model,
          bytes,
          filename,
          mimeType,
          language: languageHint,
          signal: req.signal,
        }),
      });
    }
    if (!localOnly && cfCreds) {
      const cfModel = process.env.CLOUDFLARE_AUDIO_MODEL?.trim() || "@cf/openai/whisper-large-v3-turbo";
      attempts.push({
        model: cfModel,
        run: () => transcribeViaCloudflareWhisper({
          accountId: cfCreds.accountId,
          apiToken: cfCreds.apiToken,
          model: cfModel,
          bytes,
          language: languageHint,
          signal: req.signal,
        }),
      });
      if (cfModel !== "@cf/openai/whisper") {
        attempts.push({
          model: "@cf/openai/whisper",
          run: () => transcribeViaCloudflareWhisper({
            accountId: cfCreds.accountId,
            apiToken: cfCreds.apiToken,
            model: "@cf/openai/whisper",
            bytes,
            language: languageHint,
            signal: req.signal,
          }),
        });
      }
    }

    let out: Transcription | null = null;
    let lastError: unknown = null;
    for (const attempt of attempts) {
      usedModel = attempt.model;
      try {
        out = await attempt.run();
        break;
      } catch (error) {
        lastError = error;
        if (req.signal.aborted) throw error;
        logProviderFailure(error, undefined, "/api/voice/transcribe");
      }
    }
    if (!out) throw lastError ?? new Error("VOICE_TRANSCRIPTION_FAILED");

    await d.collection("ai_usage_logs").add({
      user_id: user.uid,
      model: out.model,
      request_type: "voice_transcription",
      token_usage: out.usage,
      latency_ms: Date.now() - startedAt,
      status: "ok",
      created_at: nowTs(),
    }).catch(() => {});

    const language = typeof out.usage.detected_language === "string" ? out.usage.detected_language : null;
    if (audioRef) await audioRef.set({ transcript: out.transcript, detected_language: language, transcription_status: "complete", transcribed_at: nowTs() }, { merge: true });
    return NextResponse.json({
      transcript: out.transcript,
      audio_asset_id: audioRef ? id : null,
      playback_url: audioRef ? `/api/voice/audio/${id}` : null,
      stored: Boolean(audioRef),
      provider: out.provider,
      model: out.model,
      usage: out.usage,
      detected_language: language,
      requested_language: languageHint || "auto",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    logProviderFailure(error, undefined, "/api/voice/transcribe");
    if (audioRef) await audioRef.set({ transcription_status: "failed" }, { merge: true }).catch(() => {});
    await d.collection("ai_usage_logs").add({
      user_id: user.uid,
      model: usedModel,
      request_type: "voice_transcription",
      token_usage: {},
      latency_ms: Date.now() - startedAt,
      status: "error",
      created_at: nowTs(),
    }).catch(() => {});
    const isEmpty = error instanceof AIProviderError && error.type === "empty_response";
    return NextResponse.json(
      {
        error: isEmpty ? "NO_SPEECH_DETECTED" : providerPublicCode(error),
        audio_asset_id: audioRef ? id : null,
        playback_url: audioRef ? `/api/voice/audio/${id}` : null,
      },
      { status: providerStatus(error), headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
