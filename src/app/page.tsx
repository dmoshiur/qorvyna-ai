import { Suspense } from "react";
import { redirect } from "next/navigation";
import { db, getCurrentUser } from "@/lib/data";
import { getPlanCatalog } from "@/lib/server/billing-plans";
import { LandingPage } from "@/components/marketing/landing";
import { isConfigured } from "@/lib/env";
import { getSiteAvailability } from "@/lib/server/site-availability";
import { getExchangeRatesSnapshot } from "@/lib/server/exchange-rates";
import { SitePausedScreen } from "@/components/site-paused-screen";
import { chatOriginUrl } from "@/lib/seo";

// Root: unauthenticated users see the QORVYNA product landing page;
// authenticated users go straight into the app (spec §4, §61).
// Rendered per-request — the redirect depends on the real session.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  if (!isConfigured()) return <LandingPage />;
  const availability = await getSiteAvailability();
  if (!availability.enabled) return <SitePausedScreen message={availability.message} />;
  const user = await getCurrentUser();
  if (user) redirect(chatOriginUrl());
  const store = db();
  const [catalog, snapshot] = await Promise.all([
    getPlanCatalog(store).catch(() => null),
    getExchangeRatesSnapshot(store).catch(() => null),
  ]);
  return (
    <Suspense fallback={null}>
      <LandingPage catalog={catalog} snapshot={snapshot} />
    </Suspense>
  );
}
