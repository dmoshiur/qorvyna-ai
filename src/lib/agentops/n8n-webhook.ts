import "server-only";
import crypto from "node:crypto";
import { scrubSecrets } from "./governance";
import type { ExecutionRecord } from "./types";

let warnedMissingSecret = false;

/** Send a minimal, signed AgentOps completion event to an operator-configured n8n webhook. */
export async function notifyN8nExecutionEnded(record: ExecutionRecord): Promise<boolean> {
  const rawUrl = process.env.N8N_AGENTOPS_WEBHOOK_URL?.trim();
  const secret = process.env.N8N_AGENTOPS_WEBHOOK_SECRET;
  if (!rawUrl) return false;
  if (!secret || secret.length < 32) {
    if (!warnedMissingSecret) {
      warnedMissingSecret = true;
      console.error("[QORVYNA AgentOps] n8n webhook is configured without a sufficiently long signing secret; notifications are disabled.");
    }
    return false;
  }

  try {
    const url = new URL(rawUrl);
    const loopbackHost = url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    const secureTransport = url.protocol === "https:" || (url.protocol === "http:" && loopbackHost);
    if (!secureTransport) {
      throw new Error("Webhook URL must use HTTPS");
    }
    if (url.username || url.password || url.hash) throw new Error("Webhook URL credentials and fragments are not supported");

    const occurredAt = record.endedAt ?? Date.now();
    const eventId = crypto.createHash("sha256").update(`qorvyna:${record.executionId}:${occurredAt}`).digest("hex");
    const body = JSON.stringify({
      event: "agentops.execution.ended",
      eventId,
      occurredAt: new Date(occurredAt).toISOString(),
      execution: {
        id: record.executionId,
        mode: scrubSecrets(record.mode).slice(0, 80),
        status: record.status,
        outcome: record.outcome ?? "unknown",
        durationMs: record.totalDurationMs ?? 0,
        tokenCount: record.metrics.totalTokens,
        estimatedCostUsd: record.metrics.estimatedCostUsd,
        costSource: record.metrics.costSource,
        toolCalls: record.metrics.toolCalls,
        toolFailures: record.metrics.toolFailures,
        circuitTrips: record.metrics.circuitTrips,
        errors: record.metrics.errors,
      },
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`,
        "x-qorvyna-timestamp": timestamp,
        "x-qorvyna-signature": `sha256=${signature}`,
        "x-qorvyna-event-id": eventId,
      },
      body,
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) {
      console.warn(`[QORVYNA AgentOps] n8n webhook returned HTTP ${response.status}`);
      return false;
    }
    return true;
  } catch (error) {
    const kind = error instanceof Error ? error.name.slice(0, 40) : "unknown error";
    console.warn("[QORVYNA AgentOps] n8n notification failed:", kind);
    return false;
  }
}
