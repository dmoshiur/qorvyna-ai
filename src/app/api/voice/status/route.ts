import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  if (!await getSessionUser()) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401, headers });
  const base = process.env.QORVYNA_LOCAL_TTS_URL?.trim() || "http://127.0.0.1:5081";
  let localVoiceAvailable = false;
  try {
    const endpoint = new URL(base);
    if (["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
      const response = await fetch(`${base.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(1200), cache: "no-store" });
      localVoiceAvailable = response.ok && (await response.json() as { ok?: boolean }).ok === true;
    }
  } catch { }
  return NextResponse.json({
    localVoiceAvailable,
    geminiLiveAvailable: Boolean(process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_LIVE_MODEL?.trim()),
  }, { headers });
}
