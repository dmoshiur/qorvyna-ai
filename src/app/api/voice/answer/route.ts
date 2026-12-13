import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { isQorvynaIdentityQuestion, removeVoiceModelIntroduction } from "@/lib/voice/response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  if (!await getSessionUser()) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > 48_000) return NextResponse.json({ error: "REQUEST_TOO_LARGE" }, { status: 413 });
  const payload = await req.json().catch(() => null) as { messages?: unknown; detected_language?: unknown } | null;
  if (!Array.isArray(payload?.messages) || payload.messages.length > 12) return NextResponse.json({ error: "INVALID_MESSAGES" }, { status: 400 });
  const parsedMessages = payload.messages.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { role?: unknown; content?: unknown };
    if (!(row.role === "user" || row.role === "assistant") || typeof row.content !== "string") return [];
    const content = row.content.trim().slice(0, 1600);
    return content ? [{ role: row.role, content }] : [];
  });
  // A short rolling voice window avoids repeatedly sending a long transcript
  // into the small local model while retaining the last few conversational turns.
  const messages = parsedMessages.slice(-6);
  if (!messages.length || messages.at(-1)?.role !== "user") return NextResponse.json({ error: "USER_MESSAGE_REQUIRED" }, { status: 400 });
  const latestUserText = messages.at(-1)!.content;
  // Respect explicit language requests (for example, an English prompt saying
  // “answer in Bangla”) before falling back to the language of the utterance.
  const asksBangla = /(?:\b(?:speak|reply|answer|respond|say|talk)\b.{0,40}\b(?:bangla|bengali)\b|\b(?:bangla|bengali)\b.{0,30}\b(?:please|only|language)\b|(?:বাংলায়|বাংলায়|বাংলাতে|বাংলা বল|বাংলায় বল|বাংলায় বল))/i.test(latestUserText);
  const asksEnglish = /(?:\b(?:speak|reply|answer|respond|say|talk)\b.{0,40}\benglish\b|\benglish\b.{0,30}\b(?:please|only|language)\b)/i.test(latestUserText);
  const usesBanglaScript = /[\u0980-\u09FF]/u.test(latestUserText);
  const detectedLanguage = payload?.detected_language === "bn" || payload?.detected_language === "en" ? payload.detected_language : "";
  const replyLanguage = asksEnglish ? "en" : asksBangla || usesBanglaScript || detectedLanguage === "bn" ? "bn" : "en";
  if (isQorvynaIdentityQuestion(latestUserText)) {
    const reply = replyLanguage === "bn" ? "আমি QORVYNA—আপনাকে সাহায্য করতে প্রস্তুত। কী জানতে চান?" : "I’m QORVYNA, your assistant. What would you like help with?";
    return NextResponse.json({ reply, model: "qorvyna-identity", provider: "QORVYNA", language: replyLanguage }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const base = process.env.QORVYNA_LOCAL_OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434";
  const model = process.env.QORVYNA_LOCAL_OLLAMA_MODEL?.trim() || "gemma3:1b";
  try {
    const endpoint = new URL(base);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw new Error("Local voice model must use loopback.");
    const response = await fetch(`${base.replace(/\/+$/, "")}/api/chat`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: false, think: false, keep_alive: "30m", messages: [
        { role: "system", content: replyLanguage === "bn"
          ? "তুমি QORVYNA-এর voice assistant। নিজেকে Gemma, Google, Gemini, Ollama বা অন্য কোনো model/provider বলবে না; user নাম জিজ্ঞেস করলেই শুধু বলবে তুমি QORVYNA। উত্তর সরাসরি শুরু করবে, নিজের পরিচয় দিয়ে নয়। সাধারণত এক বা দুইটি ছোট বাক্যে স্বাভাবিক বাংলায় উত্তর দেবে। ইমোজি বা চিহ্নের নাম মুখে বলবে না। user বাংলায় উত্তর চাইলে ইংরেজি যোগ করবে না, অনুবাদও দেবে না। কোনো কাজ না করলে কাজটি করেছ বলে দাবি কোরো না।"
          : "You are QORVYNA's voice assistant. Never identify yourself as Gemma, Google, Gemini, Ollama, or another model/provider. Do not introduce yourself; if asked your name, say you are QORVYNA. Start with the answer. Keep replies concise, normally one or two natural spoken sentences. Do not speak emoji or decorative symbol names. Reply only in natural English unless the user explicitly requests another language. Follow explicit language requests even when given in English. Never claim to have performed actions." },
        ...messages,
      ], options: { num_ctx: 2048, num_predict: 120, temperature: 0.3, top_k: 30, top_p: 0.85 } }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return NextResponse.json({ error: "LOCAL_MODEL_UNAVAILABLE" }, { status: 503 });
    const data = await response.json() as { message?: { content?: string } };
    const generated = data.message?.content?.trim();
    if (!generated) return NextResponse.json({ error: "EMPTY_MODEL_RESPONSE" }, { status: 502 });
    const reply = removeVoiceModelIntroduction(generated) || (replyLanguage === "bn"
      ? "আমি QORVYNA। কথাটি আরেকভাবে বললে আমি সাহায্য করতে পারব।"
      : "I’m QORVYNA. Please rephrase that and I’ll help.");
    return NextResponse.json({ reply, model, provider: "Local Gemma", language: replyLanguage }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error && error.name === "TimeoutError" ? "LOCAL_MODEL_TIMEOUT" : "LOCAL_MODEL_UNAVAILABLE" }, { status: 503 });
  }
}
