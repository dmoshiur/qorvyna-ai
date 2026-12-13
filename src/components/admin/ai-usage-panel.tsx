"use client";

import { useEffect, useMemo, useState } from "react";
import { rpc } from "@/lib/client/api";
import { Card, Spinner } from "@/components/ui";
import { CloudflareQuotaPanel } from "@/components/admin/cloudflare-quota-panel";
import { summarizeUsage, type UsageRow } from "@/lib/ai/usage-chart";

export function AiUsagePanel() {
  const [rows, setRows] = useState<UsageRow[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    void rpc<UsageRow[]>("admin_ai_usage").then(setRows).catch(() => setError(true));
  }, []);

  const summary = summarizeUsage(rows ?? []);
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
  const chartModels = summary.models.slice(0, 5);
  const colors = ["#18a8e0", "#eb9142", "#38a76d", "#ab70df", "#d16d8c"];
  const max = Math.max(1, ...summary.days.flatMap((day) => chartModels.map((model) => day.models[model.model] ?? 0)));
  const x = (index: number) => summary.days.length === 1 ? 300 : 20 + index * 560 / (summary.days.length - 1);
  const y = (calls: number) => 145 - calls * 120 / max;
  return (
    <div className="space-y-5">
      <CloudflareQuotaPanel />
      <Card>
        <h1 className="font-display text-xl font-semibold text-ink">Model usage and performance</h1>
        <p className="mt-1 text-sm text-ink-2">Latest 500 gateway log entries. User identities, selected models, latency and token totals are shown; message contents are never included. Collaboration and final-answer entries can describe the same request.</p>
        {error ? <p role="alert" className="mt-4 text-sm text-danger">Usage data could not be loaded.</p> : !rows ? <div className="mt-4 flex items-center gap-2 text-ink-3"><Spinner /> Loading…</div> : rows.length === 0 ? <p className="mt-4 text-sm text-ink-3">No usage logs yet.</p> : <>
          <h2 className="mt-5 text-sm font-semibold text-ink">Logged calls by model and UTC day</h2>
          {summary.days.length ? <>
            <svg viewBox="0 0 600 170" role="img" aria-label="Daily logged call trend by model; exact values follow below" className="mt-2 h-40 w-full rounded-lg border border-border bg-surface-2">
              <line x1="20" y1="145" x2="580" y2="145" stroke="currentColor" opacity="0.25" />
              {chartModels.map((model, series) => <g key={model.model}>
                <polyline points={summary.days.map((day, index) => `${x(index)},${y(day.models[model.model] ?? 0)}`).join(" ")} fill="none" stroke={colors[series]} strokeWidth="3" />
                {summary.days.map((day, index) => <circle key={day.day} cx={x(index)} cy={y(day.models[model.model] ?? 0)} r="3" fill={colors[series]}><title>{model.model} · {day.day}: {day.models[model.model] ?? 0} logged calls</title></circle>)}
              </g>)}
            </svg>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">{chartModels.map((model, i) => <span key={model.model}><span aria-hidden="true" style={{ color: colors[i] }}>● </span>{model.model}</span>)}</div>
            <p className="mt-1 text-xs text-ink-3">{summary.days[0].day} — {summary.days[summary.days.length - 1].day} · up to 5 most-used models shown · peak {max} calls/model/day</p>
            <details className="mt-2 text-xs text-ink-2"><summary className="cursor-pointer">Daily values for charted models</summary><ul>{summary.days.map((day) => <li key={day.day}>{day.day}: {chartModels.map((model) => `${model.model} ${day.models[model.model] ?? 0}`).join(" · ")}</li>)}</ul></details>
          </> : <p className="mt-2 text-xs text-ink-3">No valid dates recorded.</p>}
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
