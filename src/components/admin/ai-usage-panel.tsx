"use client";

import { useEffect, useState } from "react";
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
        <p className="mt-1 text-sm text-ink-2">Latest 80 gateway log entries, not all traffic. Collaboration and final-answer entries can describe the same request. Prompt tokens represent recorded context input, not context-window utilization.</p>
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
