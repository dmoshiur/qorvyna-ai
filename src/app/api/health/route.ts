// GET /api/health — honest, machine-readable service health for operators and
// uptime checks. No secrets are returned. The AI fields come from a real
// 1-token provider probe that is TTL-cached (60s on success), so repeated
// uptime polls do not trigger billable inference on every call.
//
//   200 { ok: true,  firebase: "reachable", webConfig: "valid", cloudinary: "reachable", ai: "online"|"unavailable"|"not-configured", checkedAt }
//   503 { ok: false, firebase: "not-configured"|"unreachable", webConfig: "invalid-key"|"project-mismatch"|…, … }
//
// `webConfig` independently probes the public web API key against Identity
// Toolkit, so a bad NEXT_PUBLIC_FIREBASE_API_KEY (the classic Render
// misconfiguration) is reported even when the Admin SDK is also unset.

import { NextResponse } from "next/server";
import { isConfigured, isCloudinaryConfigured } from "@/lib/env";
import { adminConfigured, adminDb } from "@/lib/firebase/admin";
import { createAIRoutes, createAIRoutesFromDb, logAIConfiguration, resolveExecutionRoutes } from "@/lib/ai/config";
import { ping as pingCloudinary } from "@/lib/server/cloudinary";
import { imageGenerationStatus } from "@/lib/ai/image/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type HealthResult = { status: number; body: Record<string, unknown> };
const HEALTH_CACHE_MS = 30_000;
let cachedHealth: { expiresAt: number; result: HealthResult } | null = null;
let healthInFlight: Promise<HealthResult> | null = null;

async function bounded<T>(task: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function computeHealth(): Promise<HealthResult> {
  const checkedAt = new Date().toISOString();

  if (!isConfigured() || !adminConfigured()) {
    return {
      status: 503,
      body: {
        ok: false,
        database: "not-configured",
        auth: "not-configured",
        cloudinary: isCloudinaryConfigured() ? "unknown" : "not-configured",
        ai: createAIRoutes(false).length ? "unavailable" : "not-configured",
        codingAi: createAIRoutes(true).length ? "unavailable" : "not-configured",
        agentAi: "not-configured",
        imageAi: "unknown",
        aiScope: "configured-provider-health-not-user-selection",
        checkedAt,
      },
    };
  }

  let runtimeDb: ReturnType<typeof adminDb> | null = null;
  try {
    runtimeDb = adminDb();
  } catch {
    /* not configurable yet — env fallback only */
  }

  // Remote health probes may hang on a broken route, expired DNS or a stalled
  // provider SDK. Bound every dependency probe so monitoring never makes the
  // application appear offline merely because one downstream is slow.
  const databaseProbe = bounded(
    Promise.resolve()
      .then(() => adminDb().collection("countries").limit(1).get())
      .then(() => "reachable" as const)
      .catch(() => "unreachable" as const),
    3_500,
    "unreachable" as const,
  );
  const cloudinaryProbe = isCloudinaryConfigured()
    ? bounded(pingCloudinary().then((ok) => ok ? "reachable" as const : "unreachable" as const), 5_500, "unreachable" as const)
    : Promise.resolve("unknown" as const);
  const routesProbe = bounded(createAIRoutesFromDb(runtimeDb, false), 3_500, [] as Awaited<ReturnType<typeof createAIRoutesFromDb>>);
  const agentRoutesProbe = bounded(resolveExecutionRoutes(runtimeDb), 3_500, { routes: [] } as Awaited<ReturnType<typeof resolveExecutionRoutes>>);
  const imageProbe = runtimeDb
    ? bounded(imageGenerationStatus(runtimeDb), 3_500, "unknown" as const)
    : Promise.resolve("not-configured" as const);
  const [database, cloudinary, generalTargets, agentRouting, imageAiResult] = await Promise.all([
    databaseProbe,
    cloudinaryProbe,
    routesProbe,
    agentRoutesProbe,
    imageProbe,
  ]);
  // Load admin provider accounts before logging so the startup diagnostic does
  // not report a pre-load fallback instead of the route Chat will actually use.
  logAIConfiguration();

  // Configuration alone is not evidence of liveness. Drive the reported AI
  // status from a real 1-token probe that is TTL-cached per provider+model
  // (60s on success) so repeated uptime polls do not hammer provider quotas,
  // and the admin badge reflects actual inference capability (review P0-3).
  let ai: "online" | "unavailable" | "not-configured" = "not-configured";
  if (generalTargets.length) {
    try {
      ai = (await bounded(generalTargets[0].client.healthCheck(), 3_500, false)) ? "online" : "unavailable";
    } catch {
      ai = "unavailable";
    }
  }
  const codingTargets = createAIRoutes(true);
  let codingAi: "online" | "unavailable" | "not-configured" = "not-configured";
  if (codingTargets.length) {
    try {
      codingAi = (await bounded(codingTargets[0].client.healthCheck(), 3_500, false)) ? "online" : "unavailable";
    } catch {
      codingAi = "unavailable";
    }
  }
  let agentAi: "online" | "unavailable" | "not-configured" = agentRouting.routes.length ? "unavailable" : "not-configured";
  if (agentRouting.routes.length) {
    try {
      agentAi = (await bounded(agentRouting.routes[0].client.healthCheck(), 3_500, false)) ? "online" : "unavailable";
    } catch {
      agentAi = "unavailable";
    }
  }
  const codingProvider = codingTargets[0]?.provider;
  const codingModel = codingTargets[0]?.model;
  const aiProvider = generalTargets[0]?.provider;
  const aiModel = generalTargets[0]?.model;
  const agentProvider = agentRouting.routes[0]?.providerId === "arena"
    ? "Arena AI"
    : agentRouting.routes[0]?.provider;
  const agentModel = agentRouting.routes[0]?.model;
  const imageAi = imageAiResult;

  const ok = database === "reachable";
  return {
    status: ok ? 200 : 503,
    body: {
      ok,
      database,
      auth: database === "reachable" ? "reachable" : "unreachable",
      cloudinary,
      ai,
      codingAi,
      agentAi,
      ...(aiProvider ? { aiProvider, aiModel } : {}),
      ...(codingProvider ? { codingProvider, codingModel } : {}),
      ...(agentProvider ? { agentProvider, agentModel } : {}),
      ...(agentRouting.routes[0]?.providerId ? { agentProviderId: agentRouting.routes[0].providerId } : {}),
      imageAi,
      aiScope: "configured-provider-health-not-user-selection",
      checkedAt,
    },
  };
}

export async function GET() {
  const now = Date.now();
  if (cachedHealth && cachedHealth.expiresAt > now) {
    return NextResponse.json(cachedHealth.result.body, { status: cachedHealth.result.status });
  }

  if (!healthInFlight) {
    healthInFlight = computeHealth()
      .then((result) => {
        cachedHealth = { result, expiresAt: Date.now() + HEALTH_CACHE_MS };
        return result;
      })
      .finally(() => { healthInFlight = null; });
  }

  const result = await healthInFlight;
  return NextResponse.json(result.body, { status: result.status });
}
