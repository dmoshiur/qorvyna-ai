"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, ExternalLink, Loader2, Plug, RefreshCw, Search, ShieldCheck, Unplug } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { rpc } from "@/lib/client/api";
import activepiecesApps from "@/data/activepieces-apps.json";

type ActivepiecesApp = { name: string; pieceName: string; logoUrl: string; pieceId: string };
const appCatalog = activepiecesApps as ActivepiecesApp[];
const featuredAppNames = ["GitHub", "Gmail", "Google Drive", "Vercel"];
const featuredApps = featuredAppNames
  .map((name) => appCatalog.find((app) => app.name === name))
  .filter((app): app is ActivepiecesApp => Boolean(app));
const featuredIds = new Set(featuredApps.map((app) => app.pieceId));
const orderedAppCatalog = [...featuredApps, ...appCatalog.filter((app) => !featuredIds.has(app.pieceId))];

function logoForConnector(id: string): string | undefined {
  const appName = id === "github_mcp" ? "GitHub"
    : id === "google_drive_mcp" ? "Google Drive"
      : id === "gmail_mcp" ? "Gmail"
        : id === "activepieces_mcp" ? "Activepieces Platform" : undefined;
  return appName ? appCatalog.find((app) => app.name === appName)?.logoUrl : undefined;
}

function ConnectorMark({ id, name }: { id: string; name: string }) {
  const className = "h-5 w-5 shrink-0 rounded-sm object-contain";
  const logo = id === "workspace_projects" ? "/brand/qorvyna-app-icon.svg" : logoForConnector(id);
  if (logo) return <img src={logo} alt="" className={className} loading="lazy" />;
  return <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-sky-500/10 text-[10px] font-bold text-sky-300" aria-hidden="true">{name.slice(0, 1)}</span>;
}

function AppLogo({ app }: { app: ActivepiecesApp }) {
  return <span className="relative grid h-5 w-5 shrink-0 place-items-center overflow-hidden rounded bg-[var(--bg-subtle)] text-[9px] font-bold text-[var(--fg-muted)]" aria-hidden="true">
    {app.name.slice(0, 1).toUpperCase()}
    <img src={app.logoUrl} alt="" loading="lazy" className="absolute inset-0 h-full w-full bg-[var(--bg)] object-contain" onError={(event) => { event.currentTarget.style.display = "none"; }} />
  </span>;
}

function MiniToggle({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: () => void }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={onChange} className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40 ${checked ? "bg-emerald-500" : "bg-slate-600"}`}><span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} /></button>;
}

interface ConnectorDescriptor {
  id: string;
  label: string;
  provider: string;
  transport: string;
  operations: string[];
  status: "ready" | "disabled" | "not_connected" | "not_configured";
  detail: string;
  lastVerifiedAt: string | null;
  applicationUrl?: string | null;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

type GithubAccount = { configured?: boolean; connected?: boolean; connection?: { login?: string } | null };

export function McpConnectorsPanel({ compact = false }: { compact?: boolean }) {
  const [connectors, setConnectors] = useState<ConnectorDescriptor[]>([]);
  const [githubAccount, setGithubAccount] = useState<GithubAccount | null | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [tools, setTools] = useState<McpTool[]>([]);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState("");
  const [connectionNotice, setConnectionNotice] = useState("");
  const [selected, setSelected] = useState<McpTool | null>(null);
  const [argumentsText, setArgumentsText] = useState("{}");
  const [confirmRun, setConfirmRun] = useState(false);
  const [running, setRunning] = useState(false);
  const [resultText, setResultText] = useState("");
  const [appSearch, setAppSearch] = useState("");
  const [showAllApps, setShowAllApps] = useState(false);

  const activepieces = connectors.find((c) => c.id === "activepieces_mcp");
  const visibleApps = connectors;
  const activepiecesReady = activepieces?.status === "ready";
  const activepiecesConnectHref = activepiecesReady
    ? activepieces.applicationUrl || "https://automation.thamjj13.top/connections"
    : "/api/mcp/activepieces/connect";
  const matchingApps = useMemo(() => {
    const query = appSearch.trim().toLowerCase();
    return query ? orderedAppCatalog.filter((app) => app.name.toLowerCase().includes(query)) : orderedAppCatalog;
  }, [appSearch]);
  const parsedArguments = useMemo(() => {
    try {
      const value: unknown = JSON.parse(argumentsText);
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch { return null; }
  }, [argumentsText]);

  const refreshTools = useCallback(async () => {
    setToolsLoading(true);
    setToolsError("");
    try {
      const response = await fetch("/api/mcp/activepieces/tools", { cache: "no-store", credentials: "same-origin" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "TOOLS_UNAVAILABLE");
      setTools(Array.isArray(data.tools) ? data.tools : []);
    } catch (error) {
      setToolsError(error instanceof Error ? error.message : "TOOLS_UNAVAILABLE");
      setTools([]);
    } finally { setToolsLoading(false); }
  }, []);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("mcp");
    const notices: Record<string, string> = {
      "activepieces-connected": "Activepieces linked. Select Connect beside an app to add its account.",
      "activepieces-denied": "Activepieces connection was cancelled. No app access was added.",
      "activepieces-sign-in-required": "Sign in to QORVYNA again to finish connecting Activepieces.",
      "activepieces-invalid-state": "The connection link expired or could not be verified. Start the connection again.",
      "activepieces-expired": "The connection request expired. Start the connection again.",
      "activepieces-failed": "Activepieces could not finish connecting. Check its public MCP settings, then retry.",
      "activepieces-unavailable": "Activepieces is not reachable right now. Try again after its server is online.",
    };
    if (result && notices[result]) setConnectionNotice(notices[result]);
    let active = true;
    fetch("/api/github/status", { cache: "no-store", credentials: "same-origin" })
      .then((r) => r.ok ? r.json() : null)
      .then((d) => { if (active) setGithubAccount(d as GithubAccount | null); })
      .catch(() => { if (active) setGithubAccount(null); });
    fetch("/api/mcp/connectors", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { connectors: [] }))
      .then((d) => {
        if (active) {
          const list = Array.isArray(d.connectors) ? d.connectors : [];
          setConnectors(list);
          setLoaded(true);
          if (list.find((c: ConnectorDescriptor) => c.id === "activepieces_mcp" && c.status === "ready")) void refreshTools();
        }
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [refreshTools]);

  const disconnect = async () => {
    const response = await fetch("/api/mcp/activepieces/disconnect", { method: "POST", credentials: "same-origin" });
    if (!response.ok) {
      setToolsError("DISCONNECT_FAILED");
      return;
    }
    setTools([]);
    setSelected(null);
    const updated = await fetch("/api/mcp/connectors", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (Array.isArray(updated?.connectors)) setConnectors(updated.connectors);
  };

  const disconnectGithub = async () => {
    const response = await fetch("/api/github/status", { method: "DELETE", credentials: "same-origin" });
    if (!response.ok) { setToolsError("DISCONNECT_FAILED"); return; }
    setGithubAccount((current) => current ? { ...current, connected: false, connection: null } : current);
    const updated = await fetch("/api/mcp/connectors", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (Array.isArray(updated?.connectors)) setConnectors(updated.connectors);
  };

  if (compact) {
    const rows = connectors.map((c) => {
      const name = c.id === "activepieces_mcp" ? "Activepieces MCP" : c.id === "workspace_projects" ? "Projects" : c.id === "github_mcp" ? "GitHub" : c.id === "google_drive_mcp" ? "Google Drive" : c.id === "gmail_mcp" ? "Gmail" : c.label;
      const connected = c.id === "github_mcp" ? githubAccount?.connected === true : c.status === "ready";
      const canConnect = c.id === "activepieces_mcp" ? c.status === "not_connected"
        : c.id === "github_mcp" ? !connected && githubAccount !== undefined && githubAccount !== null
          : (c.id === "google_drive_mcp" || c.id === "gmail_mcp") && activepiecesReady;
      const connectHref = c.id === "activepieces_mcp" ? "/api/mcp/activepieces/connect"
        : c.id === "github_mcp" ? "/settings?tab=integrations#github-connection"
          : activepiecesConnectHref;
      const stateLabel = connected ? "Connected"
        : c.id === "github_mcp" && githubAccount?.configured === true ? "Off"
        : c.id === "github_mcp" && githubAccount?.configured === false ? "Connect account"
          : c.id === "github_mcp" && githubAccount === null ? "Unavailable"
            : c.status === "disabled" ? "Off"
              : c.status === "not_configured" && activepiecesReady && (c.id === "google_drive_mcp" || c.id === "gmail_mcp") ? "Connect in Activepieces"
                : c.status === "not_configured" ? "Setup needed" : "Not connected";
      return <div key={c.id} className="flex min-h-9 items-center gap-2 rounded-lg border border-[var(--border)] px-2.5 py-1">
        <ConnectorMark id={c.id} name={name} />
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">{name}</span>
        {connected && (c.id === "activepieces_mcp" || c.id === "github_mcp") ? <MiniToggle checked label={`Disconnect ${name}`} onChange={() => void (c.id === "activepieces_mcp" ? disconnect() : disconnectGithub())} />
          : canConnect && (c.id === "google_drive_mcp" || c.id === "gmail_mcp") ? <a href={connectHref} target="_blank" rel="noreferrer" className="rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/10">Connect</a>
            : canConnect ? <Link href={connectHref} className="rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/10">Connect</Link>
              : <span className="text-[10px] text-[var(--fg-muted)]">{stateLabel}</span>}
      </div>;
    });
    const shownApps = appSearch.trim() ? matchingApps.slice(0, 40) : showAllApps ? matchingApps : matchingApps.slice(0, 4);
    return <div className="space-y-2 p-0.5">
      {connectionNotice ? <p role="status" className="rounded-lg border border-sky-400/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">{connectionNotice}</p> : null}
      <label className="flex h-9 items-center gap-2 rounded-xl border border-[var(--border)] px-2.5" htmlFor="app-connection-search-mini"><Search className="h-3.5 w-3.5 text-[var(--fg-muted)]" /><input id="app-connection-search-mini" value={appSearch} onChange={(event) => { setAppSearch(event.target.value); setShowAllApps(false); }} placeholder="Search apps" className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--fg-muted)]" /></label>
      <div className="space-y-1">{loaded ? rows : <div className="flex items-center gap-2 py-2 text-xs text-[var(--fg-muted)]"><Loader2 className="h-4 w-4 animate-spin" /> Loading</div>}</div>
      <div className="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto pr-0.5">
      {shownApps.map((app) => <a key={app.pieceId} href={activepiecesConnectHref} target="_blank" rel="noreferrer" title={`Open Activepieces to connect ${app.name}`} className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-[var(--border)] px-2 text-[10px] font-medium hover:bg-[var(--bg-subtle)]">
          <AppLogo app={app} /><span className="min-w-0 flex-1 truncate">{app.name}</span><ExternalLink className="h-3 w-3 shrink-0 text-sky-300" />
        </a>)}
        {appSearch.trim() && matchingApps.length === 0 ? <p className="col-span-2 py-3 text-center text-xs text-[var(--fg-muted)]">No apps found</p> : null}
      </div>
      {!appSearch.trim() && matchingApps.length > 4 ? <button type="button" onClick={() => setShowAllApps((v) => !v)} className="text-left text-[11px] font-semibold text-sky-300">{showAllApps ? "Show fewer" : `View all ${appCatalog.length} apps`}</button> : null}
      {toolsError ? <p role="alert" className="text-[11px] text-rose-300">{toolsError}</p> : null}
    </div>;
  }

  const runTool = async () => {
    if (!selected || !parsedArguments) return;
    setRunning(true);
    setResultText("");
    setToolsError("");
    try {
      const approvedArgs = { name: selected.name, arguments: parsedArguments };
      const approval = await rpc<{ id: string }>("tool_approval_request", {
        tool_id: "activepieces.run_tool",
        args: approvedArgs,
      });
      await rpc("tool_approval_decide", { approval_id: approval.id, approve: true });
      const response = await fetch("/api/mcp/activepieces/tool", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approval_id: approval.id, name: selected.name, arguments: parsedArguments }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "MCP_TOOL_FAILED");
      setResultText(String(data.result ?? "Completed."));
    } catch (error) {
      setToolsError(error instanceof Error ? error.message : "MCP_TOOL_FAILED");
    } finally {
      setRunning(false);
      setConfirmRun(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 pb-8 md:px-6">
      <div className="space-y-4">
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Plug className="h-4 w-4 text-violet-400" />
              <h2 className="text-sm font-semibold">Connections</h2>
            </div>
            <Badge tone="neutral">{loaded ? `${visibleApps.length} apps` : "Loading…"}</Badge>
          </div>
          <div className="mt-2.5 space-y-2">
            {connectionNotice ? <p role="status" className="rounded-md border border-sky-400/30 bg-sky-500/10 px-2.5 py-2 text-[11px] text-sky-200">{connectionNotice}</p> : null}
            {visibleApps.map((c) => {
              const label = c.id === "activepieces_mcp" ? "Activepieces"
                : c.id === "workspace_projects" ? "Projects"
                  : c.id === "github_mcp" ? "GitHub"
                    : c.id === "google_drive_mcp" ? "Drive"
                      : c.id === "gmail_mcp" ? "Gmail" : c.label;
              const githubConnected = c.id === "github_mcp" && githubAccount?.connected === true;
              const ready = c.id === "github_mcp" ? githubConnected : c.status === "ready";
              const status = c.id === "github_mcp"
                ? githubAccount === undefined ? "Checking" : githubAccount === null ? "Unavailable" : githubConnected ? `@${githubAccount.connection?.login || "Connected"}` : "Connect account"
                : c.status === "ready" ? "Connected" : c.status === "not_connected" ? "Not connected" : c.status === "disabled" ? "Off" : "Setup needed";
              return (
                <div key={c.id} className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${ready ? "bg-emerald-400" : "bg-[var(--fg-muted)]"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium" title={label}>{label}</span>
                  <span className="shrink-0 text-[10px] text-[var(--fg-muted)]">{status}</span>
                  {c.id === "activepieces_mcp" && c.status === "not_connected" ? (
                    <Link href="/api/mcp/activepieces/connect" className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-[10px] font-semibold hover:bg-[var(--bg-subtle)]">Connect</Link>
                  ) : null}
                  {c.id === "activepieces_mcp" && c.status === "ready" ? (
                    <a href={c.applicationUrl || "https://automation.thamjj13.top/connections"} target="_blank" rel="noreferrer" className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-[10px] font-semibold hover:bg-[var(--bg-subtle)]">Apps</a>
                  ) : null}
                  {c.id === "github_mcp" && !githubConnected && githubAccount !== undefined && githubAccount !== null ? (
                    <Link href="/settings?tab=integrations#github-connection" className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-[10px] font-semibold hover:bg-[var(--bg-subtle)]">Connect</Link>
                  ) : null}
                  {c.id === "github_mcp" && githubConnected ? (
                    <Link href="/chat?mode=agent&github=connected" className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-[10px] font-semibold hover:bg-[var(--bg-subtle)]">Open</Link>
                  ) : null}
                  {c.id === "workspace_projects" ? <Link href="/projects" className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-[10px] font-semibold hover:bg-[var(--bg-subtle)]">Open</Link> : null}
                </div>
              );
            })}
          </div>
          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold">Connect an app</h3>
              <Badge tone="neutral">{appCatalog.length}</Badge>
            </div>
            <label className="mt-2 flex min-h-9 items-center gap-2 rounded-md border border-[var(--border)] px-2.5" htmlFor="app-connection-search">
              <Search className="h-3.5 w-3.5 text-[var(--fg-muted)]" />
              <input id="app-connection-search" value={appSearch} onChange={(event) => { setAppSearch(event.target.value); setShowAllApps(false); }} placeholder="Search apps" className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--fg-muted)]" />
            </label>
            <div className={`mt-2 grid gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 ${showAllApps || appSearch.trim() ? "max-h-80" : ""}`}>
              {(showAllApps || appSearch.trim() ? matchingApps : matchingApps.slice(0, 8)).map((app) => (
                <div key={app.pieceId} className="flex min-w-0 items-center gap-2 rounded-md border border-[var(--border)] px-2 py-1.5">
                  <AppLogo app={app} />
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium" title={app.name}>{app.name}</span>
                  {activepiecesReady ? (
                    <a href={activepiecesConnectHref} target="_blank" rel="noreferrer" aria-label={`Open app connections to connect ${app.name}`} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/10">
                      Connect <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : activepieces?.status === "not_connected" ? (
                    <Link href={activepiecesConnectHref} aria-label={`Connect QORVYNA to Activepieces before connecting ${app.name}`} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/10">
                      Connect <Plug className="h-3 w-3" />
                    </Link>
                  ) : (
                    <span className="shrink-0 px-1.5 py-1 text-[10px] text-[var(--fg-muted)]" aria-label="Activepieces connection unavailable">Unavailable</span>
                  )}
                </div>
              ))}
            </div>
            {matchingApps.length === 0 ? <p className="mt-2 text-xs text-[var(--fg-muted)]">No apps</p> : null}
            {!appSearch.trim() && matchingApps.length > 8 ? (
              <button type="button" onClick={() => setShowAllApps((value) => !value)} className="mt-2 min-h-8 text-xs font-medium text-sky-300 hover:text-sky-200">
                {showAllApps ? "Show fewer" : `View all ${appCatalog.length} apps`}
              </button>
            ) : null}
          </div>
          {activepieces?.status === "ready" ? (
            <div className="mt-4 border-t border-[var(--border)] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
              <h3 className="text-xs font-semibold">Activepieces tools</h3>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => void refreshTools()} disabled={toolsLoading} className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 text-[11px] font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50">
                    {toolsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh
                  </button>
                  <button type="button" onClick={() => void disconnect()} className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/10">
                    <Unplug className="h-3.5 w-3.5" /> Disconnect
                  </button>
                </div>
              </div>
              {toolsError ? <p role="alert" className="mt-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200">{toolsError}</p> : null}
              {toolsLoading ? <p className="mt-3 flex items-center gap-2 text-xs text-[var(--fg-muted)]"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading enabled tools…</p> : null}
              {!toolsLoading && !toolsError && tools.length === 0 ? <p className="mt-3 text-xs text-[var(--fg-muted)]">No tools</p> : null}
              {tools.length ? (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {tools.map((tool) => (
                    <button key={tool.name} type="button" onClick={() => { setSelected(tool); setArgumentsText("{}"); setResultText(""); }} className={`min-w-0 rounded-lg border p-2.5 text-left transition-colors ${selected?.name === tool.name ? "border-sky-400/60 bg-sky-500/10" : "border-[var(--border)] hover:bg-[var(--bg-subtle)]"}`}>
                      <span className="block whitespace-normal break-words text-xs font-semibold">{tool.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {selected ? (
                <div className="mt-3 rounded-lg border border-[var(--border)] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div><h4 className="text-xs font-semibold">{selected.name}</h4></div>
                    <button type="button" onClick={() => setSelected(null)} className="rounded px-2 py-1 text-[11px] text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)]">Close</button>
                  </div>
                  <details className="mt-2"><summary className="cursor-pointer text-[11px] text-sky-300">Input schema</summary><pre className="mt-1 max-h-36 overflow-auto rounded bg-black/20 p-2 text-[10px]">{JSON.stringify(selected.inputSchema, null, 2)}</pre></details>
                  <label className="mt-2 block text-[11px] font-medium" htmlFor="activepieces-tool-args">Tool arguments (JSON)</label>
                  <textarea id="activepieces-tool-args" value={argumentsText} onChange={(event) => setArgumentsText(event.target.value)} rows={4} spellCheck={false} className="mt-1 w-full resize-y rounded-md border border-[var(--border)] bg-[var(--bg)] p-2 font-mono text-[11px] outline-none focus:border-sky-400" aria-invalid={argumentsText.trim().length > 0 && !parsedArguments} />
                  {!parsedArguments ? <p className="mt-1 text-[11px] text-rose-300">Enter a valid JSON object.</p> : null}
                  <button type="button" disabled={!parsedArguments || running} onClick={() => setConfirmRun(true)} className="mt-2 inline-flex min-h-8 items-center gap-1.5 rounded-md bg-sky-500 px-3 text-[11px] font-semibold text-white hover:bg-sky-400 disabled:opacity-50"><ShieldCheck className="h-3.5 w-3.5" /> Review and approve run</button>
                  {resultText ? <pre className="mt-2 max-h-56 overflow-auto rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2 text-[11px] whitespace-pre-wrap">{resultText}</pre> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </Card>
      </div>
      {confirmRun && selected ? (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="activepieces-approval-title" className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl">
            <div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-amber-300" /><h2 id="activepieces-approval-title" className="text-sm font-semibold">Approve Activepieces tool</h2></div>
            <p className="mt-2 text-xs text-[var(--fg-muted)]">This tool may change data in a connected app. Check the action and arguments before running it.</p>
            <p className="mt-3 rounded-md bg-[var(--bg-subtle)] p-2 text-xs font-semibold">{selected.name}</p>
            <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-black/25 p-2 text-[11px] whitespace-pre-wrap">{JSON.stringify(parsedArguments, null, 2)}</pre>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" disabled={running} onClick={() => setConfirmRun(false)} className="min-h-9 rounded-md border border-[var(--border)] px-3 text-xs">Cancel</button>
              <button type="button" disabled={running || !parsedArguments} onClick={() => void runTool()} className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-amber-400 px-3 text-xs font-semibold text-black disabled:opacity-50">{running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve and run</button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
