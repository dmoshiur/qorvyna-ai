import { NextResponse } from "next/server";
import { z } from "zod";
import { adminDb } from "@/lib/firebase/admin";
import { getSessionUser } from "@/lib/firebase/session";
import { qorvynaModelRoute, qorvynaModelStatus } from "@/lib/ai/config";
import { ensureAccounts } from "@/lib/ai/accounts";
import { QORVYNA_MODEL } from "@/lib/ai/model";
import { providerPublicCode } from "@/lib/ai/provider-error";
import { MAX_ACTIVE_MODELS, getPoolPreference, listModelStatus, probeModelForRefresh, setPoolPreference } from "@/lib/ai/models/pool";
import { MODEL_REGISTRY } from "@/lib/ai/models/registry";
import { listUserProviders } from "@/lib/server/provider-vault";
import { providerLatencyStats } from "@/lib/ai/provider-latency";
import { mutationCsrfResponse } from "@/lib/server/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The model pool: every registered model with its real, current availability,
 * plus the user's enabled set. Credentials stay server-side.
 * `?check=1` also runs a live reachability probe of the default model and
 * re-reads the provider's model list.
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const check = new URL(request.url).searchParams.get("check") === "1";
  const d = adminDb();
  await ensureAccounts(d);
  const status = qorvynaModelStatus();
  const route = qorvynaModelRoute();
  let health: "online" | "unavailable" | "not-configured" | "unchecked" = route ? "unchecked" : "not-configured";
  let error: string | null = null;
  if (route && check) {
    try {
      health = (await route.client.healthCheck(route.model)) ? "online" : "unavailable";
    } catch (cause) {
      health = "unavailable";
      error = providerPublicCode(cause);
    }
  }
  // "Refresh status" re-probes every configured model so each "Last verified"
  // timestamp reflects a real, current connectivity check — not just badges.
  if (check) {
    await Promise.all(MODEL_REGISTRY.map((spec) => probeModelForRefresh(spec)));
  }
  const [models, pool, settings, customProviders] = await Promise.all([
    listModelStatus({ refresh: check, db: d }),
    getPoolPreference(d, user.uid),
    d.collection("user_security_settings").doc(user.uid).get().catch(() => null),
    listUserProviders(d, user.uid).catch(() => []),
  ]);
  return NextResponse.json({
    model: {
      id: status.model,
      label: QORVYNA_MODEL.label,
      provider: status.provider,
      configured: status.configured,
      streaming: QORVYNA_MODEL.streaming,
      tool_calling: QORVYNA_MODEL.toolCalling,
      vision: QORVYNA_MODEL.vision,
      health,
      error,
      checked_at: new Date().toISOString(),
    },
    models,
    pool,
    max_active: MAX_ACTIVE_MODELS,
    reveal_mode: settings?.data()?.stream_reveal_mode ?? "adaptive",
    provider_telemetry: providerLatencyStats(),
    // Issue 8: the user's own bring-your-own providers (never another user's).
    custom_providers: customProviders,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

const poolSchema = z.object({ auto: z.boolean(), enabled: z.array(z.string().max(40)).max(12) });

/** Save which models are active for this user (Chat and Agent share it). */
export async function PUT(request: Request) {
  const csrf = mutationCsrfResponse(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  let body: z.infer<typeof poolSchema>;
  try {
    body = poolSchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }
  try {
    const pool = await setPoolPreference(adminDb(), user.uid, body);
    return NextResponse.json({ pool }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof Error && (error.message === "EMPTY_MODEL_POOL" || error.message === "MODEL_UNAVAILABLE") ? error.message : null;
    if (code) return NextResponse.json({ error: code }, { status: 400 });
    console.error("[QORVYNA] saving the model pool failed", error);
    return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
  }
}
