"use client";

import { BookOpen, Check, Layers3, Moon, Palette, Sprout, Waves } from "lucide-react";
import type { CSSProperties } from "react";
import { QorvynaMark } from "@/components/logo";
import { Button } from "@/components/ui";
import { useTheme } from "@/lib/theme";
import { THEME_TEMPLATES } from "@/lib/theme-templates";
import { cn } from "@/lib/utils";

const TEMPLATE_ICONS = {
  default: Palette,
  midnight: Moon,
  ivory: BookOpen,
  carbon: Layers3,
  aurora: Waves,
  forest: Sprout,
} as const;

export function ThemeGallery({ compact = false }: { compact?: boolean }) {
  const { template, resolved, setTemplate } = useTheme();

  return (
    <div className="space-y-4">
      <div className={cn("grid gap-3", compact ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3")}>
        {THEME_TEMPLATES.map((item, index) => {
          const swatch = resolved === "light" ? item.light : item.dark;
          const active = template === item.id;
          const Icon = TEMPLATE_ICONS[item.id];

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTemplate(item.id)}
              className={cn(
                "theme-template-card group relative overflow-hidden rounded-2xl border p-3 text-left",
                active ? "is-selected" : "border-border",
              )}
              style={{ "--template-accent": swatch.accent, animationDelay: `${index * 45}ms` } as CSSProperties}
              aria-pressed={active}
              aria-label={`${item.name}${active ? ", selected" : ", select theme"}`}
            >
              <span className="relative mb-3 block overflow-hidden rounded-xl border border-white/10 p-2" style={{ background: swatch.bg }}>
                <span className="flex h-5 items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <QorvynaMark className="h-4 w-4" />
                    <span className="h-1 w-12 rounded-full opacity-65" style={{ background: swatch.ink }} />
                  </span>
                  <span className="flex gap-1" aria-hidden="true">
                    {[swatch.accent, swatch.surface, swatch.ink].map((color) => (
                      <span key={color} className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
                    ))}
                  </span>
                </span>
                <span className="mt-2 grid grid-cols-[1fr_2fr] gap-1.5">
                  <span className="h-12 rounded-md border border-white/10 p-1" style={{ background: swatch.surface }}>
                    <span className="block h-1 w-3/4 rounded-full opacity-60" style={{ background: swatch.ink }} />
                    <span className="mt-1.5 block h-1 w-1/2 rounded-full opacity-35" style={{ background: swatch.ink }} />
                    <span className="mt-2 block h-2 w-2/3 rounded-sm" style={{ background: swatch.accent }} />
                  </span>
                  <span className="flex h-12 flex-col justify-between rounded-md border border-white/10 p-1.5" style={{ background: swatch.surface }}>
                    <span className="h-1 w-1/3 rounded-full opacity-35" style={{ background: swatch.ink }} />
                    <span className="h-4 w-full rounded-sm opacity-90" style={{ background: `linear-gradient(110deg, ${swatch.accent}, ${swatch.surface})` }} />
                  </span>
                </span>
              </span>

              <span className="flex items-start gap-2.5">
                <span className="theme-template-icon mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-2 text-accent">
                  <Icon size={16} strokeWidth={1.8} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <span className="truncate">{item.name}</span>
                    {active ? <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent"><Check size={11} /> Active</span> : null}
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-ink-3">{item.description}</span>
                </span>
              </span>
              <span className="mt-3 flex h-1 overflow-hidden rounded-full" aria-hidden="true">
                {[swatch.bg, swatch.surface, swatch.ink, swatch.accent].map((color) => (
                  <span key={color} className="flex-1" style={{ background: color }} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <Button type="button" variant="outline" onClick={() => setTemplate("default")}>
        <QorvynaMark className="h-4 w-4" /> Reset to QORVYNA default
      </Button>
    </div>
  );
}
