import type { Metadata } from "next";
import { ArrowRight, Check } from "lucide-react";
import Link from "next/link";
import { PageCallout, PageHero, PublicSiteFrame, SectionHeading } from "@/components/marketing/public-site";
import { PricingCards } from "@/components/marketing/pricing-cards";
import { INITIAL_CATALOG } from "@/lib/billing/plans";
import { db } from "@/lib/data";
import { isConfigured } from "@/lib/env";
import { getPlanCatalog } from "@/lib/server/billing-plans";
import { getExchangeRatesSnapshot } from "@/lib/server/exchange-rates";
import styles from "@/components/marketing/public-site.module.css";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Compare QORVYNA Free, Starter, Pro, and Pay as you go plans and their account allowances.",
};
export const dynamic = "force-dynamic";

export default async function PricingPage({ searchParams }: { searchParams: Promise<{ currency?: string }> }) {
  const store = isConfigured() ? db() : null;
  const [catalog, snapshot, params] = await Promise.all([
    store ? getPlanCatalog(store).catch(() => INITIAL_CATALOG) : Promise.resolve(INITIAL_CATALOG),
    store ? getExchangeRatesSnapshot(store).catch(() => null) : Promise.resolve(null),
    searchParams,
  ]);
  return <PublicSiteFrame current="pricing">
    <PageHero eyebrow="SIMPLE, ACCOUNT-LEVEL PLANS" title="Choose a plan that fits the work." description="Start with a free workspace, step up to a monthly plan, or use credits when you need more. Daily allowances are tied to the active account plan." actionHref="https://chat.qorvyna.online/register" actionLabel="Create a free account" />
    <section className={styles.pricingSection}>
      <SectionHeading eyebrow="FOUR WAYS TO WORK" title="Clear options. No hidden tiers." description="Plan prices and daily allowances come from QORVYNA's active catalog. Currency conversion uses the latest available daily reference rates." />
      <PricingCards catalog={catalog} snapshot={snapshot} initialCurrency={params.currency ?? "USD"} />
      <div className={styles.capabilityStrip}>
        <div><span><Check aria-hidden="true" /></span><div><b>Daily limits by plan</b><p>Chat, agent, image, music, and automation allowances are checked server side.</p></div></div>
        <div><span><ArrowRight aria-hidden="true" /></span><div><b>Credit option</b><p>Pay as you go uses published credit packs when an administrator has configured them.</p></div></div>
      </div>
      <p className={styles.pricingNote}>Checkout options are shown in the payment portal. Paid orders only activate after provider confirmation or authorized administrator review. Exchange rates are display references; final BDT settlement amounts are fixed when an order is created.</p>
      <div className={styles.pricingNote}><Link href="https://pay.qorvyna.online/pay" className={styles.cardLink}>Open the payment portal<ArrowRight aria-hidden="true" /></Link></div>
    </section>
    <PageCallout title="Start with the free plan." description="Create an account and see the limits, settings, and usage for your workspace." actionHref="https://chat.qorvyna.online/register" actionLabel="Start free" />
  </PublicSiteFrame>;
}
