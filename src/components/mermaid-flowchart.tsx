"use client";

import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { Maximize2, Minus, Plus, RotateCcw, X } from "lucide-react";

type Node = { id: string; label: string; level: number; x: number; y: number };
type Edge = { from: string; to: string; label: string };
type Diagram = { direction: "TB" | "TD" | "BT" | "LR" | "RL"; nodes: Node[]; edges: Edge[]; width: number; height: number; omitted: boolean };

// Keep nodes large enough to read at chat-column width. Dense levels wrap into
// multiple rows instead of shrinking the whole SVG to fit a very wide row.
const NODE_W = 300;
const NODE_H = 96;
const NODE_GAP_X = 34;
const NODE_GAP_Y = 46;

function parseDiagram(source: string): Diagram | null {
  const text = source.slice(0, 12_000);
  const directionMatch = text.match(/(?:flowchart|graph)\s+(TB|TD|BT|LR|RL)\b/i);
  const direction = (directionMatch?.[1]?.toUpperCase() ?? "TB") as Diagram["direction"];
  const labels = new Map<string, string>();
  const edges: Edge[] = [];
  const addNode = (id: string, label?: string) => {
    if (!/^[A-Za-z][\w.-]{0,39}$/.test(id)) return;
    if (!labels.has(id)) labels.set(id, (label?.trim() || id).replace(/<[^>]*>/g, "").slice(0, 100));
    else if (label?.trim()) labels.set(id, label.trim().replace(/<[^>]*>/g, "").slice(0, 100));
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/;\s*/g, "\n");
    for (const statement of line.split("\n")) {
      const item = statement.trim();
      if (!item || /^(?:%%|flowchart\b|graph\b|subgraph\b|end\s*$|classDef\b|class\b|style\b|linkStyle\b|click\b)/i.test(item)) continue;

      const edgePattern = /([A-Za-z][\w.-]{0,39})(?:\s*\[([^\]]{0,120})\]|\s*\(([^)]{0,120})\)|\s*\{([^}]{0,120})\})?\s*(-->|---|[-.]=?>|==>|--o|--x|---o|---x)(?:\|([^|]{1,80})\|)?\s*([A-Za-z][\w.-]{0,39})(?:\s*\[([^\]]{0,120})\]|\s*\(([^)]{0,120})\)|\s*\{([^}]{0,120})\})?/g;
      let edgeMatch: RegExpExecArray | null;
      let foundEdge = false;
      while ((edgeMatch = edgePattern.exec(item)) !== null) {
        foundEdge = true;
        const [, from, fromSquare, fromRound, fromDiamond, , edgeLabel, to, toSquare, toRound, toDiamond] = edgeMatch;
        addNode(from, fromSquare ?? fromRound ?? fromDiamond);
        addNode(to, toSquare ?? toRound ?? toDiamond);
        if (from !== to && edges.length < 48 && !edges.some((edge) => edge.from === from && edge.to === to && edge.label === (edgeLabel ?? ""))) {
          edges.push({ from, to, label: edgeLabel?.trim().slice(0, 60) ?? "" });
        }
      }
      if (!foundEdge) {
        const nodePattern = /\b([A-Za-z][\w.-]{0,39})\s*(?:\[([^\]]{1,120})\]|\(([^)]{1,120})\)|\{([^}]{1,120})\})/g;
        let nodeMatch: RegExpExecArray | null;
        while ((nodeMatch = nodePattern.exec(item)) !== null) addNode(nodeMatch[1], nodeMatch[2] ?? nodeMatch[3] ?? nodeMatch[4]);
      }
    }
  }

  if (!labels.size || !edges.length) return null;
  const omitted = labels.size > 18 || edges.length > 36;
  const ids = [...labels.keys()].slice(0, 18);
  const allowed = new Set(ids);
  const visibleEdges = edges.filter((edge) => allowed.has(edge.from) && allowed.has(edge.to)).slice(0, 36);
  // Assign levels with a bounded breadth-first walk. Repeatedly relaxing edge
  // depths makes cyclic graphs grow one level per pass, yielding enormous SVG
  // viewBoxes and tiny, off-centre nodes (especially in the full-screen view).
  const levels = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map(ids.map((id) => [id, [] as string[]]));
  const incoming = new Map(ids.map((id) => [id, 0]));
  for (const edge of visibleEdges) {
    outgoing.get(edge.from)?.push(edge.to);
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  }
  const visited = new Set<string>();
  const roots = ids.filter((id) => (incoming.get(id) ?? 0) === 0);
  for (const root of [...roots, ...ids]) {
    if (visited.has(root)) continue;
    visited.add(root);
    const queue = [root];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const from = queue[cursor];
      for (const to of outgoing.get(from) ?? []) {
        if (visited.has(to)) continue;
        levels.set(to, (levels.get(from) ?? 0) + 1);
        visited.add(to);
        queue.push(to);
      }
    }
  }
  const maxLevel = Math.max(0, ...levels.values());
  const horizontal = direction === "LR" || direction === "RL";
  const groups = new Map<number, string[]>();
  for (const id of ids) {
    const level = levels.get(id) ?? 0;
    const group = groups.get(level) ?? [];
    group.push(id);
    groups.set(level, group);
  }
  const maxGroup = Math.max(1, ...[...groups.values()].map((group) => group.length));
  const width = horizontal
    ? Math.max(680, 90 + (maxLevel + 1) * (NODE_W + NODE_GAP_X))
    : 2 * NODE_W + NODE_GAP_X + 44;
  const levelOffsets = new Map<number, number>();
  let nextLevelOffset = 24;
  for (let level = 0; level <= maxLevel; level += 1) {
    levelOffsets.set(level, nextLevelOffset);
    const count = groups.get(level)?.length ?? 1;
    nextLevelOffset += (horizontal ? 1 : Math.ceil(count / 2)) * (NODE_H + NODE_GAP_Y);
  }
  const height = horizontal
    // Leave a dedicated return lane under LR/RL rows so cycle edges stay
    // visibly separate from the forward arrows between adjacent cards.
    ? Math.max(180, 90 + maxGroup * (NODE_H + NODE_GAP_Y) + NODE_GAP_Y + 28)
    : Math.max(180, nextLevelOffset);
  const nodes = ids.map((id) => {
    const level = levels.get(id) ?? 0;
    const group = groups.get(level) ?? [id];
    const index = group.indexOf(id);
    if (horizontal) {
      const visualLevel = direction === "RL" ? maxLevel - level : level;
      return { id, label: labels.get(id) ?? id, level, x: 30 + visualLevel * (NODE_W + NODE_GAP_X), y: 32 + index * (NODE_H + NODE_GAP_Y) };
    }
    const visualLevel = direction === "BT" ? maxLevel - level : level;
    const column = index % 2;
    const row = Math.floor(index / 2);
    const rowCount = Math.ceil(group.length / 2);
    const offsetX = rowCount === 1 && group.length === 1 ? (width - NODE_W) / 2 : 22 + column * (NODE_W + NODE_GAP_X);
    return { id, label: labels.get(id) ?? id, level, x: offsetX, y: (levelOffsets.get(visualLevel) ?? 24) + row * (NODE_H + NODE_GAP_Y) };
  });
  return { direction, nodes, edges: visibleEdges, width, height, omitted };
}

function nodeLines(label: string): string[] {
  const lines: string[] = [];
  for (const word of label.split(/\s+/)) {
    const last = lines.length - 1;
    if (last >= 0 && `${lines[last]} ${word}`.length <= 32) lines[last] += ` ${word}`;
    else lines.push(word);
  }
  if (lines.length > 3) return [...lines.slice(0, 2), `${lines.slice(2).join(" ").slice(0, 29)}…`];
  return lines;
}

type Pan = { x: number; y: number };

function GraphSvg({ diagram, className, zoom = 1, pan = { x: 0, y: 0 }, onPointerDown, onPointerMove, onPointerUp, onWheel }: {
  diagram: Diagram;
  className: string;
  zoom?: number;
  pan?: Pan;
  onPointerDown?: (event: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerMove?: (event: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerUp?: (event: ReactPointerEvent<SVGSVGElement>) => void;
  onWheel?: (event: ReactWheelEvent<SVGSVGElement>) => void;
}) {
  const horizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const byId = new Map(diagram.nodes.map((node) => [node.id, node]));
  const markerId = `qorvyna-arrow-${useId().replace(/:/g, "")}`;
  return <svg viewBox={`0 0 ${diagram.width} ${diagram.height}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`Relationship graph with ${diagram.nodes.length} nodes and ${diagram.edges.length} connections`} className={className} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onWheel={onWheel}>
    <title>Interactive relationship graph</title>
    <desc>Drag to pan and use the scroll wheel or zoom controls to explore the diagram.</desc>
    <defs><marker id={markerId} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#38a3ff" /></marker></defs>
    <g transform={`translate(${pan.x} ${pan.y}) translate(${diagram.width / 2} ${diagram.height / 2}) scale(${zoom}) translate(${-diagram.width / 2} ${-diagram.height / 2})`}>
      {diagram.edges.map((edge, index) => {
        const from = byId.get(edge.from), to = byId.get(edge.to);
        if (!from || !to) return null;
        const backEdge = from.level >= to.level;
        let x1: number, y1: number, x2: number, y2: number, path: string;
        if (horizontal && backEdge) {
          // Return/cycle edges travel below the row instead of drawing through
          // every forward edge and making the first connection look doubled.
          x1 = from.x + NODE_W / 2; y1 = from.y + NODE_H;
          x2 = to.x + NODE_W / 2; y2 = to.y + NODE_H;
          const routeY = Math.min(diagram.height - 18, Math.max(y1, y2) + NODE_GAP_Y);
          path = `M${x1} ${y1} L${x1} ${routeY} L${x2} ${routeY} L${x2} ${y2}`;
        } else if (!horizontal && backEdge) {
          // Route vertical return edges down the free right gutter.
          x1 = from.x + NODE_W; y1 = from.y + NODE_H / 2;
          x2 = to.x + NODE_W; y2 = to.y + NODE_H / 2;
          const routeX = diagram.width - 10;
          path = `M${x1} ${y1} L${routeX} ${y1} L${routeX} ${y2} L${x2} ${y2}`;
        } else if (horizontal) {
          const flowRight = diagram.direction === "LR";
          x1 = from.x + (flowRight ? NODE_W : 0); y1 = from.y + NODE_H / 2;
          x2 = to.x + (flowRight ? 0 : NODE_W); y2 = to.y + NODE_H / 2;
          path = `M${x1} ${y1} L${x2} ${y2}`;
        } else {
          x1 = from.x + NODE_W / 2; y1 = from.y + NODE_H;
          x2 = to.x + NODE_W / 2; y2 = to.y;
          path = `M${x1} ${y1} L${x2} ${y2}`;
        }
        return <g key={`${edge.from}-${edge.to}-${index}`}><path d={path} fill="none" stroke={backEdge ? "#a78bfa" : "#38a3ff"} strokeOpacity={backEdge ? ".95" : ".72"} strokeWidth={backEdge ? "3" : "2.5"} strokeDasharray={backEdge ? "8 6" : undefined} markerEnd={`url(#${markerId})`} />{edge.label ? <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle" className="fill-current text-[12px]">{edge.label}</text> : null}</g>;
      })}
      {diagram.nodes.map((node) => {
        const lines = nodeLines(node.label);
        const lineHeight = 20;
        const firstY = node.y + NODE_H / 2 - ((lines.length - 1) * lineHeight) / 2 + 5;
        return <g key={node.id}><title>{node.label}</title><rect x={node.x} y={node.y} width={NODE_W} height={NODE_H} rx="14" fill="#14233d" stroke="#38a3ff" strokeOpacity=".9" strokeWidth="2" />{lines.map((line, index) => <text key={index} x={node.x + NODE_W / 2} y={firstY + index * lineHeight} textAnchor="middle" className="fill-current text-[16px] font-medium">{line}</text>)}</g>;
      })}
    </g>
  </svg>;
}

export function MermaidFlowchart({ source }: { source: string }) {
  const diagram = useMemo(() => parseDiagram(source), [source]);
  const [showSource, setShowSource] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 });
  const dragOrigin = useRef<{ x: number; y: number; pan: Pan } | null>(null);
  useEffect(() => {
    if (!fullScreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setFullScreen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", closeOnEscape); };
  }, [fullScreen]);
  if (!diagram) return <pre className="max-w-full overflow-x-auto" aria-label="Mermaid diagram source"><code>{source}</code></pre>;
  const horizontal = diagram.direction === "LR" || diagram.direction === "RL";

  function startDrag(event: ReactPointerEvent<SVGSVGElement>) {
    dragOrigin.current = { x: event.clientX, y: event.clientY, pan };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: ReactPointerEvent<SVGSVGElement>) {
    const start = dragOrigin.current;
    if (!start) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setPan({ x: start.pan.x + (event.clientX - start.x) * diagram!.width / Math.max(1, rect.width), y: start.pan.y + (event.clientY - start.y) * diagram!.height / Math.max(1, rect.height) });
  }
  function endDrag(event: ReactPointerEvent<SVGSVGElement>) {
    dragOrigin.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function handleZoom(event: ReactWheelEvent<SVGSVGElement>) {
    event.preventDefault();
    setZoom((value) => Math.min(4, Math.max(0.45, value * (event.deltaY < 0 ? 1.12 : 0.89))));
  }

  return <section className="my-3 overflow-hidden rounded-xl border border-border bg-surface-2/50" aria-label="Conversation knowledge graph">
    <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
      <span className="text-xs font-semibold text-ink-2">Conversation-derived graph</span>
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => { setFullScreen(true); setZoom(1); setPan({ x: 0, y: 0 }); }} className="inline-flex items-center gap-1 text-xs text-accent hover:underline"><Maximize2 size={14} /> Expand graph</button>
        <button type="button" onClick={() => setShowSource((value) => !value)} className="text-xs text-ink-3 underline-offset-2 hover:text-ink hover:underline">{showSource ? "Hide Mermaid source" : "Show Mermaid source"}</button>
      </div>
    </div>
    <div className="max-h-[72vh] max-w-full overflow-auto p-3">
      <button type="button" onClick={() => { setFullScreen(true); setZoom(1); setPan({ x: 0, y: 0 }); }} aria-label="Open graph full screen" title="Click to expand and explore" className="mx-auto block w-full max-w-none cursor-zoom-in rounded-lg text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        <GraphSvg diagram={diagram} className={`${horizontal ? "h-auto min-w-[760px] w-full" : "mx-auto h-auto w-full max-w-none"} text-ink`} />
      </button>
    </div>
    <p className="px-3 pb-2 text-[11px] text-ink-3">This diagram comes from the conversation. It is not a retrieved knowledge graph unless linked trusted sources are shown.</p>
    {diagram.omitted ? <p className="px-3 pb-2 text-[11px] text-ink-3">Showing a safe preview of the first 18 nodes and 36 relationships.</p> : null}
    {showSource ? <pre className="max-h-72 overflow-auto border-t border-border p-3 text-xs"><code>{source}</code></pre> : null}
    {fullScreen ? <div role="dialog" aria-modal="true" aria-label="Full-screen graph viewer" className="fixed inset-0 z-[200] flex flex-col bg-[#070b18] text-white">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 px-4 py-3 sm:px-6">
        <div className="min-w-0"><h2 className="truncate text-base font-semibold">Explore relationship graph</h2><p className="text-xs text-white/65">Drag to move · Scroll to zoom · {diagram.nodes.length} nodes</p></div>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => setZoom((value) => Math.max(0.45, value * 0.8))} className="grid h-10 w-10 place-items-center rounded-lg border border-white/20 hover:bg-white/10"><Minus size={18} /></button>
          <span className="min-w-12 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => setZoom((value) => Math.min(4, value * 1.25))} className="grid h-10 w-10 place-items-center rounded-lg border border-white/20 hover:bg-white/10"><Plus size={18} /></button>
          <button type="button" aria-label="Reset view" title="Reset view" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} className="grid h-10 w-10 place-items-center rounded-lg border border-white/20 hover:bg-white/10"><RotateCcw size={17} /></button>
          <button autoFocus type="button" aria-label="Close full-screen graph" title="Close" onClick={() => setFullScreen(false)} className="grid h-10 w-10 place-items-center rounded-lg border border-white/20 hover:bg-white/10"><X size={19} /></button>
        </div>
      </header>
      <div className="min-h-0 flex-1 touch-none overflow-hidden p-3 sm:p-6">
        <GraphSvg diagram={diagram} zoom={zoom} pan={pan} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onWheel={handleZoom} className={`h-full w-full select-none text-white ${dragOrigin.current ? "cursor-grabbing" : "cursor-grab"}`} />
      </div>
      <p className="border-t border-white/10 px-4 py-2 text-center text-xs text-white/55">This graph is conversation-derived unless trusted source links are shown.</p>
    </div> : null}
  </section>;
}
