import { INITIAL_CATALOG, type PlanCatalog } from "@/lib/billing/plans";
import type { ExchangeRatesSnapshot } from "@/lib/billing/exchange-rates";
import { MarketingHome } from "./public-site";

/** Public landing entry point. Plan and FX data come from the live catalog. */
export function LandingPage({
  catalog = INITIAL_CATALOG,
  snapshot = null,
}: {
  catalog?: PlanCatalog | null;
  snapshot?: ExchangeRatesSnapshot | null;
}) {
  return <MarketingHome catalog={catalog ?? INITIAL_CATALOG} snapshot={snapshot} />;
}
