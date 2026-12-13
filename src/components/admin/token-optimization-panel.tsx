"use client";

import { useMemo, useState } from "react";
import { Check, Clipboard, Files, Gauge, Scissors, Sparkles } from "lucide-react";
import { Card, Textarea } from "@/components/ui";
import { optimizeConversationContext } from "@/lib/ai/context-optimization";
import { estimateTokens } from "@/lib/ai/orchestrator/context";

const TOOLS = [
  { icon: Gauge, name: "Script-aware estimator", detail: "Tighter budgets for Bengali, Indic scripts, Latin text and code." },
  { icon: Scissors, name: "Context window selector", detail: "Keeps recent context first and trims oversized turns with an omission marker." },
  { icon: Sparkles, name: "Rolling summaries", detail: "Refreshes compact conversation memory every ten user turns." },
  { icon: Files, name: "Selective context & dedup", detail: "Agent runs rank relevant files; RAG removes only very high-overlap duplicate passages." },
] as const;

export function TokenOptimizationPanel() {
  const [prompt, setPrompt] = useState("");
  const [copied, setCopied] = useState(false);
  const result = useMemo(() => optimizeConversationContext([{ role: "user", content: prompt }]), [prompt]);
  const compacted = result.messages[0]?.content ?? "";
  const before = estimateTokens(prompt);
  const after = estimateTokens(compacted);
  const saved = Math.max(0, before - after);
  const percent = before ? Math.round((saved / before) * 100) : 0;

  async function copyResult() {
    try {
      await navigator.clipboard.writeText(compacted);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-ink">Token optimization lab</h2>
          <p className="mt-1 text-sm text-ink-2">Try the same deterministic context limiter used before QORVYNA model requests. Text stays in this browser.</p>
        </div>
        <label className="block text-sm font-medium text-ink" htmlFor="token-optimization-input">Long prompt or conversation text</label>
        <Textarea
          id="token-optimization-input"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="Paste repeated or oversized context to preview safe trimming…"
          rows={8}
          maxLength={100_000}
        />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Estimated input" value={`${before.toLocaleString()} tokens`} />
          <Metric label="After limiter" value={`${after.toLocaleString()} tokens`} />
          <Metric label="Estimated saved" value={`${saved.toLocaleString()} tokens`} />
          <Metric label="Reduction" value={`${percent}%`} />
        </div>
        <p className="text-xs leading-relaxed text-ink-3">Counts are conservative estimates, not provider billing tokens. Runtime logs use the provider-reported token usage when available. This preview only applies the history budget and never rewrites saved chats.</p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={copyResult} disabled={!prompt.trim()} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium text-ink transition hover:border-border-strong hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50">
            {copied ? <Check size={15} /> : <Clipboard size={15} />}{copied ? "Copied" : "Copy compact context"}
          </button>
          {result.trimmedMessages > 0 || result.droppedMessages > 0 ? <span className="text-xs text-ink-3">{result.trimmedMessages} oversized turn trimmed · {result.droppedMessages} older turn omitted</span> : null}
        </div>
        {prompt && compacted !== prompt ? (
          <details className="rounded-xl border border-border bg-surface-2 p-3">
            <summary className="cursor-pointer text-sm font-medium text-ink">Preview compact context</summary>
            <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-2">{compacted}</pre>
          </details>
        ) : null}
      </Card>

      <div className="grid gap-3 sm:grid-cols-2">
        {TOOLS.map(({ icon: Icon, name, detail }) => (
          <Card key={name} className="flex items-start gap-3 !p-4">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-2 text-accent"><Icon size={17} /></span>
            <span><span className="block text-sm font-semibold text-ink">{name}</span><span className="mt-1 block text-xs leading-relaxed text-ink-3">{detail}</span></span>
          </Card>
        ))}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl border border-border bg-surface-2 p-3"><span className="block text-[11px] text-ink-3">{label}</span><span className="mt-1 block font-mono text-sm font-semibold text-ink">{value}</span></div>;
}
