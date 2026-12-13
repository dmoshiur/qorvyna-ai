import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminDb, nowTs } from "@/lib/firebase/admin";
import { getApiSessionUser } from "@/lib/firebase/device-session";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { invokeMcpConnector, listMcpConnectors } from "@/lib/server/mcp/registry";
import { agentOpsHandle, agentOpsStart, getServerAgentOps } from "@/lib/agentops/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getApiSessionUser(req);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const connectors = await listMcpConnectors(adminDb(), user);
  return NextResponse.json({ connectors });
}

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const user = await getApiSessionUser(req);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }

  const db = adminDb();
  const invocation = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const connector = typeof invocation.connector === "string" ? invocation.connector : "unknown";
  const operation = typeof invocation.operation === "string" ? invocation.operation : "unknown";
  const executionId = `mcp_${crypto.randomUUID()}`;
  await agentOpsStart({ executionId, requestId: req.headers.get("x-request-id") ?? undefined, userId: user.uid, mode: "mcp", modelPool: [] });
  const engine = getServerAgentOps();
  const agentId = engine.rootAgentId(executionId);
  const startedAt = Date.now();
  const toolId = `mcp:${connector}:${operation}`.slice(0, 120);
  const argsHash = crypto.createHash("sha256").update(operation).digest("hex").slice(0, 24);
  await agentOpsHandle({ type: "tool.call", executionId, agentId, toolId, argsHash, risk: "connector_policy", approvalRequired: false, startedAt });
  let result: Awaited<ReturnType<typeof invokeMcpConnector>>;
  try {
    result = await invokeMcpConnector(db, user, body);
  } catch (error) {
    result = { ok: false, connector, operation, trust: "untrusted_external_content", error: error instanceof Error ? error.message.slice(0, 80) : "MCP_EXECUTION_FAILED" };
  }
  await agentOpsHandle([
    { type: "tool.result", executionId, agentId, toolId, ok: result.ok, error: result.error, durationMs: Date.now() - startedAt, finishedAt: Date.now() },
    { type: "execution.end", executionId, status: result.ok ? "completed" : "failed", outcome: result.ok ? "success" : "tool_failure", endedAt: Date.now(), totalDurationMs: Date.now() - startedAt },
  ]);
  await db
    .collection("audit_logs")
    .add({
      actor_id: user.uid,
      action: result.ok ? "mcp.invoke.ok" : "mcp.invoke.denied",
      target_type: "mcp_connector",
      target_id: result.connector,
      reason: result.error ?? result.operation,
      metadata: { operation: result.operation, trust: result.trust },
      created_at: nowTs(),
    })
    .catch(() => {});

  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
