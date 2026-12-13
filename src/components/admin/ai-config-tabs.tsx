"use client";

// Admin → AI configuration.
//
//   Overview  · live provider status dashboard
//   Model     · the single QORVYNA model (GPT OSS 120B) — read-only status
//   Providers · connected provider accounts (multiple Groq keys + OpenAI,
//               Claude, Gemini and custom endpoints) and their models
//   Image     · image generation service (Together AI)
//   Sandbox   · the ONE shared Daytona Cloud Sandbox configuration
//   Updates   · phone app release management
//   Usage     · real gateway call log
//
// Panels are code-split: opening AI configuration no longer downloads the
// image, text and usage panels up-front.

import { Suspense, lazy, useState } from "react";
import { Spinner } from "@/components/ui";
import { ProviderStatus } from "@/components/admin/provider-status";
import { cn } from "@/lib/utils";

const ModelsClient = lazy(() =>
  import("@/components/models-client").then((m) => ({ default: m.ModelsClient })),
);
const ImageProviderSettings = lazy(() =>
  import("@/components/admin/image-provider-settings").then((m) => ({ default: m.ImageProviderSettings })),
);
const ProviderAccounts = lazy(() =>
  import("@/components/admin/provider-accounts").then((m) => ({ default: m.ProviderAccounts })),
);
const AiUsagePanel = lazy(() =>
  import("@/components/admin/ai-usage-panel").then((m) => ({ default: m.AiUsagePanel })),
);
const RagGraphPanel = lazy(() =>
  import("@/components/admin/rag-graph-panel").then((m) => ({ default: m.RagGraphPanel })),
);
const TokenOptimizationPanel = lazy(() =>
  import("@/components/admin/token-optimization-panel").then((m) => ({ default: m.TokenOptimizationPanel })),
);
const AppReleaseSettings = lazy(() =>
  import("@/components/admin/app-release-settings").then((m) => ({ default: m.AppReleaseSettings })),
);
const DaytonaAdminConnection = lazy(() =>
  import("@/components/daytona-connection").then((m) => ({ default: m.DaytonaAdminConnection })),
);

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "text", label: "AI model" },
  { id: "accounts", label: "Providers & models" },
  { id: "image", label: "Image generation" },
  { id: "sandbox", label: "Sandbox" },
  { id: "updates", label: "Phone & Updates" },
  { id: "usage", label: "Usage" },
  { id: "graph", label: "Knowledge graph" },
  { id: "tokens", label: "Token optimizer" },
] as const;

type TabId = (typeof TABS)[number]["id"];

function Loading() {
  return <span className="inline-status"><Spinner /> Loading…</span>;
}

export function AiConfigTabs({ initialTab = "overview" }: { initialTab?: TabId }) {
  const [tab, setTab] = useState<TabId>(initialTab);

  return (
    <div className="space-y-5">
      <div className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1" role="tablist" aria-label="AI configuration sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn("ws-tab shrink-0")}
            {...(tab === t.id ? { "aria-pressed": true } : {})}
          >
            {t.label}
          </button>
        ))}
      </div>

      <Suspense fallback={<Loading />}>
        {tab === "overview" ? <ProviderStatus /> : null}
        {tab === "text" ? <ModelsClient showChatLink={false} /> : null}
        {tab === "accounts" ? <ProviderAccounts /> : null}
        {tab === "image" ? <ImageProviderSettings /> : null}
        {tab === "sandbox" ? <DaytonaAdminConnection /> : null}
        {tab === "updates" ? <AppReleaseSettings /> : null}
        {tab === "usage" ? <AiUsagePanel /> : null}
        {tab === "graph" ? <RagGraphPanel /> : null}
        {tab === "tokens" ? <TokenOptimizationPanel /> : null}
      </Suspense>
    </div>
  );
}
