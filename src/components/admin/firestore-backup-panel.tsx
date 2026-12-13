"use client";

import { useCallback, useEffect, useState } from "react";
import { Database, Download, RefreshCw } from "lucide-react";
import { Alert, Badge, Button, Card } from "@/components/ui";

type Backup = { name: string; bytes: number; createdAt: string };
type Job = { status: "idle" | "running" | "complete" | "failed"; startedAt?: string; finishedAt?: string; exitCode?: number; error?: string };

export function FirestoreBackupPanel() {
  const [backups, setBackups] = useState<Backup[]>([]);
  const [job, setJob] = useState<Job>({ status: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/firestore-backups", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load local backups.");
      setBackups(data.backups ?? []);
      setJob(data.job ?? { status: "idle" });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load local backups.");
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (job.status !== "running") return;
    const id = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(id);
  }, [job.status, refresh]);

  const createBackup = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/firestore-backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "export" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not start the Firestore export.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start the Firestore export.");
    } finally { setBusy(false); }
  };

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-sky-400" />
          <div>
            <h2 className="text-sm font-semibold">Local Firestore backups</h2>
            <p className="text-xs text-ink-3">SQLite archive on this server PC. Google sign-in remains on Firebase Auth.</p>
          </div>
          <Badge tone={job.status === "complete" ? "success" : job.status === "failed" ? "warning" : "neutral"}>{job.status}</Badge>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => void refresh()} disabled={busy}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Refresh</Button>
          <Button onClick={() => void createBackup()} disabled={busy || job.status === "running"}>{job.status === "running" ? "Exporting…" : "Create backup"}</Button>
        </div>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {job.error && <Alert tone="danger">Export failed: {job.error}</Alert>}
      <p className="text-xs leading-relaxed text-ink-2">An export reads Firestore documents and can fail if the project quota is exhausted. The SQLite backup is a recovery/migration archive; the live application still uses Firestore until the SQL migration is complete.</p>
      {backups.length ? <div className="divide-y divide-border rounded-lg border border-border">
        {backups.map((backup) => <div key={backup.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
          <div><div className="break-all font-mono">{backup.name}</div><div className="text-ink-3">{new Date(backup.createdAt).toLocaleString()} · {(backup.bytes / 1024 / 1024).toFixed(2)} MB</div></div>
          <a className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 hover:bg-surface-2" href={`/api/admin/firestore-backups/download?name=${encodeURIComponent(backup.name)}`}><Download className="h-3.5 w-3.5" />Download</a>
        </div>)}
      </div> : <p className="text-xs text-ink-3">No local backups yet.</p>}
    </Card>
  );
}
