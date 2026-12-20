"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import { INITIAL_CATALOG, PAY_AS_YOU_GO_PLAN_ID, type PlanCatalog } from "@/lib/billing/plans";
import { convertMinorToMajor, type ExchangeRatesSnapshot, type FxRate } from "@/lib/billing/exchange-rates";
import styles from "./public-site.module.css";

const commonCurrencies = ["USD", "BDT", "EUR", "GBP", "INR", "JPY", "AED", "SAR", "SGD", "CAD", "AUD"];

function formatPrice(amount: number | null, currency: string) {
  if (amount === null || !Number.isFinite(amount)) return "Rate unavailable";
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function PricingCards({
  catalog = INITIAL_CATALOG,
  snapshot = null,
  compact = false,
  initialCurrency = "USD",
}: {
  catalog?: PlanCatalog | null;
  snapshot?: ExchangeRatesSnapshot | null;
  compact?: boolean;
  initialCurrency?: string;
}) {
  const activeCatalog = catalog ?? INITIAL_CATALOG;
  const rates: Record<string, FxRate> = { ...(snapshot?.rates ?? {}) };
  rates.USD ??= { rate: 1, asOf: snapshot?.asOf ?? "1970-01-01", changePercent: null, previousRate: null, previousAsOf: null };
  if (!snapshot && activeCatalog.usdBdtRate) {
    rates.BDT = { rate: activeCatalog.usdBdtRate, asOf: "1970-01-01", changePercent: null, previousRate: null, previousAsOf: null };
  }
  const currencies = (snapshot?.currencies ?? [
    { code: "USD", name: "United States Dollar", symbol: "$" },
    ...(activeCatalog.usdBdtRate ? [{ code: "BDT", name: "Bangladeshi Taka", symbol: "৳" }] : []),
  ]).filter((currency) => rates[currency.code]).sort((left, right) => {
    const leftRank = commonCurrencies.indexOf(left.code);
    const rightRank = commonCurrencies.indexOf(right.code);
    if (leftRank >= 0 || rightRank >= 0) return (leftRank < 0 ? 99 : leftRank) - (rightRank < 0 ? 99 : rightRank);
    return left.code.localeCompare(right.code);
  });
  if (!currencies.some((item) => item.code === "USD")) currencies.unshift({ code: "USD", name: "United States Dollar", symbol: "$" });
  const safeInitial = currencies.some((currency) => currency.code === initialCurrency) ? initialCurrency : "USD";
  const [currency, setCurrency] = useState(safeInitial);
  const plans = activeCatalog.plans.filter((plan) => plan.published);

  return <div className={`${styles.pricingBlock} ${compact ? styles.pricingCompact : ""}`}>
    <div className={styles.currencyBar}>
      <div><span>DISPLAY CURRENCY</span><p>Prices use the latest available daily reference rates.</p></div>
      <label>
        <span className={styles.visuallyHidden}>Display plan prices in</span>
        <select aria-label="Display plan prices in" value={currency} onChange={(event) => setCurrency(event.target.value)}>
          {currencies.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
        </select>
      </label>
    </div>
    <div className={styles.planGrid}>
      {plans.map((plan) => {
        const isPayg = plan.id === PAY_AS_YOU_GO_PLAN_ID;
        const amount = convertMinorToMajor(plan.monthlyMinor, plan.currency, currency, rates);
        const price = isPayg ? "Usage based" : formatPrice(amount, currency);
        const href = plan.id === "free"
          ? "https://chat.qorvyna.online/register"
          : `https://pay.qorvyna.online/?plan=${encodeURIComponent(plan.id)}${currency === "USD" ? "" : `&currency=${encodeURIComponent(currency)}`}`;
        const dailyItems = isPayg
          ? ["No monthly charge", "Use credits for extra work", "Published credit packs appear at checkout"]
          : [
              `${plan.daily.chat.toLocaleString("en")} chat requests per day`,
              `${plan.daily.agent.toLocaleString("en")} agent requests per day`,
              `${plan.daily.image.toLocaleString("en")} image requests per day`,
            ];
        return <article key={plan.id} className={`${styles.planCard} ${plan.id === "pro" ? styles.planFeatured : ""}`}>
          {plan.id === "pro" && <span className={styles.planBadge}>Most room to work</span>}
          <div className={styles.planCardTop}>
            <span className={styles.planTag}>{isPayg ? "FLEXIBLE USAGE" : plan.id === "free" ? "GET STARTED" : "MONTHLY PLAN"}</span>
            <h3>{plan.name}</h3>
            <p>{plan.description}</p>
          </div>
          <div className={styles.priceLine}><strong>{price}</strong>{!isPayg && <span>{plan.monthlyMinor === 0 ? "no monthly charge" : "/ month"}</span>}</div>
          <ul>{dailyItems.map((item) => <li key={item}><Check aria-hidden="true" />{item}</li>)}</ul>
          <Link className={`${styles.planAction} ${plan.id === "pro" ? styles.planActionPrimary : ""}`} href={href}>
            {plan.id === "free" ? "Start free" : isPayg ? "See credit options" : `Choose ${plan.name}`}<ArrowRight aria-hidden="true" />
          </Link>
        </article>;
      })}
    </div>
    <p className={styles.rateFootnote}>Daily FX values are reference rates for display; provider settlement can differ. Checkout and automatic paid-plan activation require a configured merchant provider.</p>
  </div>;
}
