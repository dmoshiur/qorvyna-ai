import { describe, expect, it } from "vitest";
import { summarizeUsage, type UsageRow } from "../src/lib/ai/usage-chart";

describe("model usage chart", () => {
  it("aggregates only reported tokens, outcomes and valid timestamps", () => {
    const rows: UsageRow[] = [
      { id: "1", model: "a", request_type: "chat", status: "ok", latency_ms: 200, created_at: "2026-01-01T12:00:00Z", token_usage: { promptTokens: 40, completionTokens: 10 } },
      { id: "2", model: "a", request_type: "chat", status: "error", latency_ms: 0, created_at: "2026-01-01T13:00:00Z" },
      { id: "3", model: "b", request_type: "chat", status: "ok", latency_ms: 100, created_at: "invalid" },
    ];
    const result = summarizeUsage(rows);
    expect(result.total).toBe(3);
    expect(result.days[0]).toMatchObject({ day: "2026-01-01", calls: 2, models: { a: 2 } });
    expect(result.models[0]).toMatchObject({ model: "a", calls: 2, ok: 1, prompt: 40, output: 10, tokenReports: 1, latencyCount: 1, latencySum: 200 });
    expect(result.models[1].tokenReports).toBe(0);
  });
});
