/** Aggregates the bounded recent gateway log sample; no request content is used. */
export type UsageRow = {
  id: string; user_id?: string; user_name?: string; user_email?: string; model: string; request_type: string; status: string;
  latency_ms: number; created_at: string;
  token_usage?: { promptTokens: number | null; completionTokens: number | null };
};

export type UsagePeriod = "daily" | "weekly" | "monthly";

export type TokenUsageBucket = {
  key: string;
  label: string;
  promptTokens: number;
  completionTokens: number;
  calls: number;
  reportedCalls: number;
};

/** Uses only provider-reported token counts; absent usage is never counted as zero. */
export function summarizeTokenUsage(rows: UsageRow[], period: UsagePeriod) {
  const buckets = new Map<string, TokenUsageBucket>();
  let promptTokens = 0;
  let completionTokens = 0;
  let promptReports = 0;
  let completionReports = 0;

  for (const row of rows) {
    const timestamp = Date.parse(row.created_at);
    if (!Number.isFinite(timestamp)) continue;
    const date = new Date(timestamp);
    const day = date.toISOString().slice(0, 10);
    let key = day;
    let label = day;
    if (period === "weekly") {
      const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
      key = monday.toISOString().slice(0, 10);
      label = `Week of ${key}`;
    } else if (period === "monthly") {
      key = day.slice(0, 7);
      label = key;
    }
    const bucket = buckets.get(key) ?? { key, label, promptTokens: 0, completionTokens: 0, calls: 0, reportedCalls: 0 };
    bucket.calls++;
    const prompt = row.token_usage?.promptTokens;
    const completion = row.token_usage?.completionTokens;
    let hasTokens = false;
    if (typeof prompt === "number" && Number.isFinite(prompt) && prompt >= 0) { bucket.promptTokens += prompt; promptTokens += prompt; promptReports++; hasTokens = true; }
    if (typeof completion === "number" && Number.isFinite(completion) && completion >= 0) { bucket.completionTokens += completion; completionTokens += completion; completionReports++; hasTokens = true; }
    if (hasTokens) bucket.reportedCalls++;
    buckets.set(key, bucket);
  }

  const limit = period === "daily" ? 30 : 12;
  const series = [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(-limit);
  return { series, promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, promptReports, completionReports };
}

export function summarizeUsage(rows: UsageRow[]) {
  const models = new Map<string, { model: string; calls: number; ok: number; latencySum: number; latencyCount: number; prompt: number; output: number; tokenReports: number; outputReports: number }>();
  const days = new Map<string, { calls: number; models: Record<string, number> }>();
  for (const row of rows) {
    const name = row.model || "Unknown";
    const m = models.get(name) ?? { model: name, calls: 0, ok: 0, latencySum: 0, latencyCount: 0, prompt: 0, output: 0, tokenReports: 0, outputReports: 0 };
    m.calls++;
    if (row.status === "ok") m.ok++;
    if (Number.isFinite(row.latency_ms) && row.latency_ms > 0) { m.latencySum += row.latency_ms; m.latencyCount++; }
    const prompt = row.token_usage?.promptTokens;
    const output = row.token_usage?.completionTokens;
    if (typeof prompt === "number" && Number.isFinite(prompt) && prompt >= 0) { m.prompt += prompt; m.tokenReports++; }
    if (typeof output === "number" && Number.isFinite(output) && output >= 0) { m.output += output; m.outputReports++; }
    models.set(name, m);
    if (/^\d{4}-\d{2}-\d{2}T/.test(row.created_at) && Number.isFinite(Date.parse(row.created_at))) {
      const day = row.created_at.slice(0, 10);
      const entry = days.get(day) ?? { calls: 0, models: Object.create(null) as Record<string, number> };
      entry.calls++;
      entry.models[name] = (entry.models[name] ?? 0) + 1;
      days.set(day, entry);
    }
  }
  return {
    models: [...models.values()].sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model)),
    days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, entry]) => ({ day, ...entry })),
    total: rows.length,
  };
}
