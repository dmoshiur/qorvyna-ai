import { BRAND } from "@/lib/brand";

export function SitePausedScreen({ message }: { message?: string }) {
  return (
    <section className="grid min-h-[70vh] place-items-center bg-bg px-5 py-12 text-center">
      <div className="w-full max-w-lg rounded-3xl border border-border bg-surface p-8 shadow-[var(--shadow-pop)] sm:p-10">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-accent">{BRAND.name} · Maintenance</p>
        <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight text-ink">We’ll be back soon</h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-ink-2">
          {message || "QORVYNA is temporarily unavailable while maintenance is in progress."}
        </p>
      </div>
    </section>
  );
}
