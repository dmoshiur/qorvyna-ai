"use client";

import { useEffect, useMemo, useState } from "react";
import { rpc } from "@/lib/client/api";
import { Card, Spinner } from "@/components/ui";
import { CloudflareQuotaPanel } from "@/components/admin/cloudflare-quota-panel";
import { summarizeTokenUsage, summarizeUsage, type UsagePeriod, type UsageRow } from "@/lib/ai/usage-chart";

export function AiUsagePanel() {
  const [rows, setRows] = useState<UsageRow[] | null>(null);
  const [error, setError] = useState(false);
  const [period, setPeriod] = useState<UsagePeriod>("daily");

  useEffect(() => {
    void rpc<UsageRow[]>("admin_ai_usage").then(setRows).catch(() => setError(true));
  }, []);

  const summary = summarizeUsage(rows ?? []);
  const tokenSummary = summarizeTokenUsage(rows ?? [], period);
  const byUserModel = useMemo(() => {
    const grouped = new Map<string, { userId: string; name: string; email: string; model: string; calls: number; ok: number; prompt: number; completion: number; tokenReports: number; latency: number; latencyCount: number }>();
    for (const row of rows ?? []) {
      const userId = row.user_id || "unknown";
      const model = row.model || "Unknown";
      const key = `${userId}\0${model}`;
      const entry = grouped.get(key) ?? { userId, name: row.user_name || "", email: row.user_email || "", model, calls: 0, ok: 0, prompt: 0, completion: 0, tokenReports: 0, latency: 0, latencyCount: 0 };
      entry.calls++;
      if (row.status === "ok") entry.ok++;
      if (typeof row.token_usage?.promptTokens === "number") { entry.prompt += row.token_usage.promptTokens; entry.tokenReports++; }
      if (typeof row.token_usage?.completionTokens === "number") entry.completion += row.token_usage.completionTokens;
      if (Number.isFinite(row.latency_ms) && row.latency_ms > 0) { entry.latency += row.latency_ms; entry.latencyCount++; }
      grouped.set(key, entry);
    }
    return [...grouped.values()].sort((a, b) => b.calls - a.calls || a.userId.localeCompare(b.userId) || a.model.localeCompare(b.model));
  }, [rows]);
  const topUsers = useMemo(() => {
    const grouped = new Map<string, { userId: string; name: string; email: string; calls: number; models: Set<string> }>();
    for (const row of rows ?? []) {
      const userId = row.user_id || "unknown";
      const entry = grouped.get(userId) ?? { userId, name: row.user_name || "", email: row.user_email || "", calls: 0, models: new Set<string>() };
      entry.calls++;
      entry.models.add(row.model || "Unknown");
      grouped.set(userId, entry);
    }
    return [...grouped.values()].sort((a, b) => b.calls - a.calls).slice(0, 10);
  }, [rows]);
  const chartMax = Math.max(1, ...tokenSummary.series.flatMap((bucket) => [bucket.promptTokens, bucket.completionTokens]));
  const chartX = (index: number) => tokenSummary.series.length === 1 ? 300 : 28 + index * 544 / (tokenSummary.series.length - 1);
  const chartY = (tokens: number) => 142 - tokens * 112 / chartMax;
  return (
    <div className="space-y-5">
      <CloudflareQuotaPanel />
      <Card>
        <h1 className="font-display text-xl font-semibold text-ink">Model usage and performance</h1>
        <p className="mt-1 text-sm text-ink-2">Latest 500 gateway log entries. User identities, selected models, latency and token totals are shown; message contents are never included. Collaboration and final-answer entries can describe the same request.</p>
        {error ? <p role="alert" className="mt-4 text-sm text-danger">Usage data could not be loaded.</p> : !rows ? <div className="mt-4 flex items-center gap-2 text-ink-3"><Spinner /> Loading…</div> : rows.length === 0 ? <p className="mt-4 text-sm text-ink-3">No usage logs yet.</p> : <>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-ink">Token usage</h2>
            <div className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5" role="group" aria-label="Token usage time period">
              {(["daily", "weekly", "monthly"] as const).map((value) => <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)} className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize ${period === value ? "bg-accent text-white" : "text-ink-2 hover:text-ink"}`}>{value}</button>)}
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[ ["Reported tokens", tokenSummary.totalTokens], ["Input tokens", tokenSummary.promptTokens], ["Output tokens", tokenSummary.completionTokens], ["Calls with usage", new Set((rows ?? []).filter((row) => typeof row.token_usage?.promptTokens === "number" || typeof row.token_usage?.completionTokens === "number").map((row) => row.id)).size] ].map(([label, value]) => <div key={String(label)} className="rounded-lg border border-border bg-surface-2 px-3 py-2"><dt className="text-[11px] text-ink-3">{label}</dt><dd className="mt-1 font-mono text-sm font-semibold text-ink">{Number(value).toLocaleString()}</dd></div>)}
          </dl>
          {tokenSummary.series.length ? <>
            <svg viewBox="0 0 600 180" role="img" aria-label={`${period} prompt and completion token usage`} className="mt-3 h-44 w-full rounded-lg border border-border bg-surface-2">
              <line x1="24" y1="142" x2="576" y2="142" stroke="currentColor" opacity="0.25" />
              <polyline points={tokenSummary.series.map((bucket, index) => `${chartX(index)},${chartY(bucket.promptTokens)}`).join(" ")} fill="none" stroke="#18a8e0" strokeWidth="3" />
              <polyline points={tokenSummary.series.map((bucket, index) => `${chartX(index)},${chartY(bucket.completionTokens)}`).join(" ")} fill="none" stroke="#ab70df" strokeWidth="3" />
              {tokenSummary.series.map((bucket, index) => <g key={bucket.key}>
                <circle cx={chartX(index)} cy={chartY(bucket.promptTokens)} r="3.5" fill="#18a8e0"><title>{bucket.label} · input: {bucket.promptTokens.toLocaleString()} tokens</title></circle>
                <circle cx={chartX(index)} cy={chartY(bucket.completionTokens)} r="3.5" fill="#ab70df"><title>{bucket.label} · output: {bucket.completionTokens.toLocaleString()} tokens</title></circle>
                {(index === 0 || index === tokenSummary.series.length - 1 || index === Math.floor(tokenSummary.series.length / 2)) ? <text x={chartX(index)} y="164" textAnchor="middle" className="fill-current text-[9px]">{period === "daily" ? bucket.key.slice(5) : bucket.label}</text> : null}
              </g>)}
            </svg>
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-ink-2"><span><span aria-hidden="true" className="text-[#18a8e0]">● </span>Input</span><span><span aria-hidden="true" className="text-[#ab70df]">● </span>Output</span></div>
            <p className="mt-1 text-xs text-ink-3">{period === "daily" ? "Last 30 logged days" : period === "weekly" ? "Last 12 logged weeks" : "Last 12 logged months"} · counts use provider-reported token usage only · latest 500 log entries</p>
            <details className="mt-2 text-xs text-ink-2"><summary className="cursor-pointer">Values behind chart</summary><ul className="mt-1 space-y-1">{tokenSummary.series.map((bucket) => <li key={bucket.key}>{bucket.label}: input {bucket.promptTokens.toLocaleString()} · output {bucket.completionTokens.toLocaleString()} · {bucket.reportedCalls}/{bucket.calls} calls reported</li>)}</ul></details>
          </> : <p className="mt-2 text-xs text-ink-3">No valid token-usage records in this sample.</p>}
          <h2 className="mt-7 text-sm font-semibold text-ink">AI activity by user</h2>
          <p className="mt-1 text-xs text-ink-3">Top users in this recent sample, with model counts. Each row represents a logged model call.</p>
          {topUsers.length ? <svg viewBox={`0 0 800 ${Math.max(100, topUsers.length * 34 + 20)}`} role="img" aria-label="Recent AI calls by user" className="mt-3 h-auto max-h-[360px] w-full rounded-lg border border-border bg-surface-2">
            {topUsers.map((user, index) => {
              const y = index * 34 + 22;
              const label = user.name || user.email || user.userId.slice(0, 12);
              const width = 500 * user.calls / Math.max(1, topUsers[0]?.calls ?? 1);
              return <g key={user.userId}><text x="12" y={y + 13} className="fill-current text-[11px]">{label.length > 34 ? `${label.slice(0, 33)}…` : label}</text><rect x="250" y={y} width={width} height="18" rx="5" fill="#4297ff" opacity=".8"/><text x={260 + width} y={y + 13} className="fill-current text-[11px]">{user.calls} calls · {user.models.size} models</text></g>;
            })}
          </svg> : null}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <caption className="mb-2 text-left text-sm font-semibold">User and model breakdown ({byUserModel.length} groups)</caption>
              <thead className="text-ink-3"><tr><th>User</th><th>Model</th><th>Calls</th><th>Prompt tokens</th><th>Output tokens</th><th>OK rate</th><th>Avg latency</th></tr></thead>
              <tbody>{byUserModel.map((item) => <tr key={`${item.userId}:${item.model}`} className="border-t border-border"><td className="max-w-[250px] py-2"><span className="block truncate font-medium">{item.name || item.email || "User"}</span><span className="block truncate font-mono text-[10px] text-ink-3">{item.email && item.name ? `${item.email} · ` : ""}{item.userId}</span></td><td className="font-mono">{item.model}</td><td>{item.calls}</td><td>{item.tokenReports ? item.prompt.toLocaleString() : "Not reported"}</td><td>{item.tokenReports ? item.completion.toLocaleString() : "Not reported"}</td><td>{(item.ok * 100 / item.calls).toFixed(1)}%</td><td>{item.latencyCount ? `${Math.round(item.latency / item.latencyCount)} ms` : "Not reported"}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[650px] text-left text-xs">
              <caption className="mb-2 text-left text-sm font-semibold">Model breakdown ({summary.total} entries)</caption>
              <thead className="text-ink-3"><tr><th>Model</th><th>Calls</th><th>Share</th><th>Prompt tokens</th><th>Output tokens</th><th>OK rate</th><th>Avg latency</th></tr></thead>
              <tbody>{summary.models.map((m) => <tr key={m.model} className="border-t border-border"><td className="py-2 font-mono">{m.model}</td><td>{m.calls}</td><td>{(m.calls * 100 / summary.total).toFixed(1)}%</td><td>{m.tokenReports ? m.prompt.toLocaleString() : "Not reported"}</td><td>{m.outputReports ? m.output.toLocaleString() : "Not reported"}</td><td>{(m.ok * 100 / m.calls).toFixed(1)}%</td><td>{m.latencyCount ? `${Math.round(m.latencySum / m.latencyCount)} ms` : "Not reported"}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-ink-3">Rates use logged status “ok”; latency is request-level and may include collaboration. Missing token reports are excluded. These figures do not measure answer quality.</p>
        </>}
      </Card>
    </div>
  );
}
