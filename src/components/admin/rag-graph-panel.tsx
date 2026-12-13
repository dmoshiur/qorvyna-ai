"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, BookOpen, Globe2, GitBranch, SearchCode } from "lucide-react";
import { Card, Spinner } from "@/components/ui";

type GraphNode = { id: string; label: string; type: string; sources?: number };
type Graph = { nodes: GraphNode[]; edges: { source: string; target: string; label: string }[]; sourceCount: number; nodeCount: number; edgeCount: number; truncated: boolean };
const W = 920, H = 540;

export function RagGraphPanel() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const load = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/ai/knowledge-graph", { cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 403 ? "Your account does not have AI view permission." : "Could not load the knowledge graph.");
      setGraph(await response.json() as Graph);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load the graph."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const layout = useMemo(() => {
    if (!graph) return { points: new Map<string, { x: number; y: number }>(), edges: [] as Graph["edges"] };
    const sources = graph.nodes.filter((n) => n.id.startsWith("source:"));
    const concepts = graph.nodes.filter((n) => !n.id.startsWith("source:"));
    const points = new Map<string, { x: number; y: number }>();
    sources.forEach((n, i) => points.set(n.id, { x: 190 + (i % 3) * 48, y: 48 + i * (H - 96) / Math.max(1, sources.length - 1) }));
    concepts.forEach((n, i) => points.set(n.id, { x: 560 + (i % 2) * 160, y: 48 + i * (H - 96) / Math.max(1, concepts.length - 1) }));
    const visibleEdges = graph.edges.filter((e) => points.has(e.source) && points.has(e.target)).slice(0, 320);
    return { points, edges: visibleEdges };
  }, [graph]);

  return <Card className="p-5">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-ink-3">Retrieval augmented generation</p><h2 className="mt-1 text-xl font-semibold">Knowledge graph</h2><p className="mt-1 max-w-3xl text-sm text-ink-3">Live metadata relationships used by QORVYNA retrieval. Source text is not exposed here. Lines connect trusted knowledge sources to their declared categories, countries, modules, or entities.</p></div>
      <button type="button" onClick={() => void load()} disabled={busy} className="ws-tab">{busy ? <><Spinner /> Loading</> : "Refresh graph"}</button>
    </div>
    <section aria-labelledby="retrieval-pipeline-title" className="mt-5 rounded-xl border border-border bg-surface-2/50 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="retrieval-pipeline-title" className="text-sm font-semibold text-ink">QORVYNA retrieval pipeline</h3>
        <span className="text-[11px] text-ink-3">Implemented behavior · no vector search claimed</span>
      </div>
      <ol className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { icon: BookOpen, title: "Native knowledge", detail: "Trust-filtered internal sources with lexical ranking and focused excerpts." },
          { icon: GitBranch, title: "Metadata graph", detail: "One-hop links from declared categories, countries, modules, and entities." },
          { icon: SearchCode, title: "Agentic retrieval", detail: "Agent mode can split a multi-part query, search follow-ups, and deduplicate sources." },
          { icon: Globe2, title: "Jina Reader", detail: "Reads up to two explicit public HTTPS URLs as bounded, untrusted evidence." },
        ].map(({ icon: Icon, title, detail }, index) => (
          <li key={title} className="relative min-h-24 rounded-lg border border-border bg-surface p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink"><Icon size={14} className="text-accent" />{title}</div>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-3">{detail}</p>
            {index < 3 ? <ArrowRight aria-hidden="true" size={13} className="absolute -right-2.5 top-1/2 z-10 hidden -translate-y-1/2 text-ink-3 xl:block" /> : null}
          </li>
        ))}
      </ol>
    </section>
    {error ? <p role="alert" className="mt-5 text-sm text-red-400">{error}</p> : null}
    {graph ? <>
      <div className="mt-5 flex flex-wrap gap-2 text-xs text-ink-2"><span className="rounded-full border border-border px-3 py-1">{graph.sourceCount} {graph.sourceCount === 1 ? "source" : "sources"}</span><span className="rounded-full border border-border px-3 py-1">{graph.nodeCount} total {graph.nodeCount === 1 ? "node" : "nodes"}</span><span className="rounded-full border border-border px-3 py-1">{graph.edgeCount} {graph.edgeCount === 1 ? "relationship" : "relationships"}</span>{graph.truncated ? <span className="rounded-full border border-amber-500/40 px-3 py-1 text-amber-400">Showing a 120 source sample</span> : null}</div>
      {!graph.edges.length ? <div className="mt-5 rounded-xl border border-border p-8 text-center text-sm text-ink-3">The trusted corpus is loaded, but its records have no explicit graph metadata yet. Add categories, country tags, course module IDs, or declared graph entities to build connected nodes.</div> : <div className="mt-5 overflow-x-auto rounded-xl border border-border bg-black/10"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Knowledge graph of trusted sources and metadata" className="min-w-[760px] w-full">
        <text x="150" y="24" textAnchor="middle" className="fill-current text-[12px] opacity-60">SOURCES</text><text x="650" y="24" textAnchor="middle" className="fill-current text-[12px] opacity-60">METADATA NODES</text>
        {layout.edges.map((edge, i) => { const a = layout.points.get(edge.source), b = layout.points.get(edge.target); return a && b ? <line key={`${edge.source}-${edge.target}-${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="currentColor" opacity=".18" strokeWidth="1.3" /> : null; })}
        {graph.nodes.map((node) => { const p = layout.points.get(node.id); if (!p) return null; const source = node.id.startsWith("source:"); return <g key={node.id} role="button" tabIndex={0} aria-label={`${node.label}, ${node.type}`} onClick={() => setSelected(node)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSelected(node); }} className="cursor-pointer"><circle cx={p.x} cy={p.y} r={source ? 6 : 9} fill={source ? "#36a3ff" : "#40d6a2"} stroke="currentColor" strokeOpacity=".35"/><text x={p.x + (source ? -12 : 16)} y={p.y + 4} textAnchor={source ? "end" : "start"} className="fill-current text-[11px]">{node.label.length > 34 ? `${node.label.slice(0, 33)}…` : node.label}</text></g>; })}
      </svg></div>}
      {selected ? <p className="mt-3 text-sm text-ink-3"><span className="font-medium text-ink">{selected.label}</span> · {selected.type}{selected.sources ? ` · linked to ${selected.sources} sources` : ""}</p> : null}
      <div className="mt-3 flex gap-4 text-xs text-ink-3"><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-blue-400"/>Trusted source</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-400"/>Metadata node</span></div>
    </> : busy ? <p className="mt-6 inline-status"><Spinner /> Building graph from trusted corpus…</p> : null}
  </Card>;
}
