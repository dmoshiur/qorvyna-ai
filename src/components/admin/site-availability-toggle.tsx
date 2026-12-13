"use client";

import { useEffect, useState } from "react";
import { Loader2, Power } from "lucide-react";
import { Card } from "@/components/ui";

type Status = { enabled: boolean; updatedAt: string | null };

export function SiteAvailabilityToggle() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/admin/site-availability", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load site status.");
        if (active) setStatus(data);
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Could not load site status."); });
    return () => { active = false; };
  }, []);

  async function setEnabled(enabled: boolean) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/site-availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not change site status.");
      setStatus(data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not change site status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="!p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink"><Power size={15} className="text-accent" /> Website availability</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-3">Pause public app pages and published sites during maintenance. Admin remains available so you can turn it back on.</p>
          {status ? <p className={`mt-2 text-xs font-medium ${status.enabled ? "text-success" : "text-warning"}`}>{status.enabled ? "Site is online" : "Maintenance mode is on"}</p> : null}
          {error ? <p role="alert" className="mt-2 text-xs text-danger">{error}</p> : null}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={status?.enabled ?? true}
          aria-label="Website online"
          disabled={busy || !status}
          onClick={() => void setEnabled(!status?.enabled)}
          className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl border px-3.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${status?.enabled ? "border-success/40 bg-success-soft text-success" : "border-warning/40 bg-warning-soft text-warning"}`}
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <span className={`relative h-5 w-9 rounded-full transition-colors ${status?.enabled ? "bg-success" : "bg-warning"}`}><span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${status?.enabled ? "translate-x-4" : "translate-x-0.5"}`} /></span>}
          {status?.enabled ? "Online" : "Offline"}
        </button>
      </div>
    </Card>
  );
}
