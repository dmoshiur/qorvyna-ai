import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { mutationCsrfResponse } from "@/lib/server/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  if (!await getSessionUser()) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  const base = process.env.QORVYNA_LOCAL_OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434";
  const model = process.env.QORVYNA_LOCAL_OLLAMA_MODEL?.trim() || "gemma3:1b";
  try {
    const endpoint = new URL(base);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw new Error("Voice model must use loopback.");
    const response = await fetch(`${base.replace(/\/+$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: false, think: false, keep_alive: "30m", messages: [{ role: "user", content: "Ready." }], options: { num_ctx: 2048, num_predict: 1, temperature: 0 } }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return NextResponse.json({ error: "LOCAL_MODEL_UNAVAILABLE" }, { status: 503 });
    await response.json().catch(() => null);
    return NextResponse.json({ ready: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error && error.name === "TimeoutError" ? "LOCAL_MODEL_TIMEOUT" : "LOCAL_MODEL_UNAVAILABLE" }, { status: 503 });
  }
}
