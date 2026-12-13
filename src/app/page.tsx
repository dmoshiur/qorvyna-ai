import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/data";
import { LoginScreen } from "@/components/auth/login-screen";
import { isConfigured } from "@/lib/env";
import { ServerProblemScreen } from "@/components/server-problem";
import { getSiteAvailability } from "@/lib/server/site-availability";
import { SitePausedScreen } from "@/components/site-paused-screen";

// Root: unauthenticated users see the professional QORVYNA login;
// authenticated users go straight into the app (spec §4, §61).
// Rendered per-request — the redirect depends on the real session.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  if (!isConfigured()) {
    return <ServerProblemScreen kind="config" />;
  }
  const availability = await getSiteAvailability();
  if (!availability.enabled) return <SitePausedScreen message={availability.message} />;
  const user = await getCurrentUser();
  if (user) redirect("/chat");
  return (
    <Suspense fallback={null}>
      <LoginScreen />
    </Suspense>
  );
}
