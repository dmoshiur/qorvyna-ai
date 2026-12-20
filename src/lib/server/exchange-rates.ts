import "server-only";

import type { Db } from "@/lib/firebase/admin";
import {
  EMPTY_EXCHANGE_RATES,
  exchangeRatesSnapshotSchema,
  type ExchangeRatesSnapshot,
} from "@/lib/billing/exchange-rates";

const CURRENCIES_URL = "https://api.frankfurter.dev/v2/currencies";
const RATES_URL = "https://api.frankfurter.dev/v2/rates?base=USD";
const SNAPSHOT_COLLECTION = "billing_config";
const SNAPSHOT_ID = "exchange_rates";

export async function getExchangeRatesSnapshot(db: Db): Promise<ExchangeRatesSnapshot | null> {
  const doc = await db.collection(SNAPSHOT_COLLECTION).doc(SNAPSHOT_ID).get();
  if (!doc.exists) return null;
  const parsed = exchangeRatesSnapshotSchema.safeParse(doc.data());
  return parsed.success ? parsed.data : null;
}

type ProviderCurrency = { iso_code: string; name: string; symbol?: string; type: string; start_date?: string | null; end_date?: string | null };
type ProviderRate = { date: string; base: string; quote: string; rate: number };

function validDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
}

async function jsonFromProvider<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000), headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("FX_PROVIDER_UNAVAILABLE");
  return await response.json() as T;
}

export async function refreshExchangeRates(db: Db): Promise<ExchangeRatesSnapshot> {
  const startedAt = new Date().toISOString();
  const ref = db.collection(SNAPSHOT_COLLECTION).doc(SNAPSHOT_ID);
  try {
    const [currencyRows, rateRows] = await Promise.all([
      jsonFromProvider<ProviderCurrency[]>(CURRENCIES_URL),
      jsonFromProvider<ProviderRate[]>(RATES_URL),
    ]);
    if (!Array.isArray(currencyRows) || !Array.isArray(rateRows)) throw new Error("FX_PROVIDER_SCHEMA_INVALID");

    const currencyMap = new Map<string, ProviderCurrency>();
    const today = new Date().toISOString().slice(0, 10);
    for (const currency of currencyRows) {
      const activeNow = (!currency.end_date || currency.end_date >= today) && (!currency.start_date || currency.start_date <= today);
      if (currency?.type === "currency" && activeNow && /^[A-Z]{3}$/.test(currency.iso_code ?? "") && typeof currency.name === "string") {
        currencyMap.set(currency.iso_code, currency);
      }
    }
    const rateMap = new Map<string, ProviderRate>();
    for (const row of rateRows) {
      if (row?.base === "USD" && /^[A-Z]{3}$/.test(row.quote ?? "") && Number.isFinite(row.rate) && row.rate > 0 && validDate(row.date)) {
        rateMap.set(row.quote, row);
      }
    }
    const matchedRateCount = [...currencyMap.keys()].filter((code) => rateMap.has(code)).length;
    if (matchedRateCount < 100 || !currencyMap.has("BDT") || !rateMap.has("BDT")) {
      throw new Error("FX_PROVIDER_SCHEMA_INVALID");
    }

    return await db.runTransaction(async (tx) => {
      const oldDoc = await tx.get(ref);
      const parsedOld = oldDoc.exists ? exchangeRatesSnapshotSchema.safeParse(oldDoc.data()) : null;
      const previous = parsedOld?.success ? parsedOld.data : EMPTY_EXCHANGE_RATES;
      const currentDates = [...rateMap.values()].map((row) => row.date);
      const asOf = currentDates.sort().at(-1)!;
      if (previous.asOf && asOf < previous.asOf) throw new Error("FX_PROVIDER_DATE_REGRESSION");

      const rates: ExchangeRatesSnapshot["rates"] = {
        USD: {
          rate: 1,
          asOf,
          changePercent: previous.rates.USD?.changePercent ?? null,
          previousRate: previous.rates.USD?.previousRate ?? null,
          previousAsOf: previous.rates.USD?.previousAsOf ?? null,
        },
      };
      const currencies: ExchangeRatesSnapshot["currencies"] = [{ code: "USD", name: "United States Dollar", symbol: "$" }];

      for (const [code, meta] of currencyMap) {
        const row = rateMap.get(code);
        if (!row) continue;
        const old = previous.rates[code];
        let changePercent = old?.changePercent ?? null;
        let previousRate = old?.previousRate ?? null;
        let previousAsOf = old?.previousAsOf ?? null;
        if (old && row.date > old.asOf) {
          changePercent = ((row.rate / old.rate) - 1) * 100;
          previousRate = old.rate;
          previousAsOf = old.asOf;
        }
        rates[code] = { rate: row.rate, asOf: row.date, changePercent, previousRate, previousAsOf };
        currencies.push({ code, name: meta.name.slice(0, 100), symbol: (meta.symbol ?? code).slice(0, 12) });
      }

      const next = exchangeRatesSnapshotSchema.parse({
        provider: "Frankfurter",
        base: "USD",
        updated: startedAt,
        lastAttempt: startedAt,
        lastSuccess: startedAt,
        asOf,
        rates,
        currencies,
        lastError: null,
      });
      tx.set(ref, next);
      return next;
    });
  } catch (error) {
    const code = error instanceof Error && error.message === "FX_PROVIDER_DATE_REGRESSION"
      ? "FX_PROVIDER_DATE_REGRESSION"
      : error instanceof Error && error.message === "FX_PROVIDER_SCHEMA_INVALID"
        ? "FX_PROVIDER_SCHEMA_INVALID"
        : "FX_PROVIDER_UNAVAILABLE";
    try {
      await db.runTransaction(async (tx) => {
        const doc = await tx.get(ref);
        const parsed = doc.exists ? exchangeRatesSnapshotSchema.safeParse(doc.data()) : null;
        const previous = parsed?.success ? parsed.data : EMPTY_EXCHANGE_RATES;
        tx.set(ref, { ...previous, lastAttempt: startedAt, lastError: code });
      });
    } catch { /* Keep the last good snapshot even when its status cannot be updated. */ }
    throw new Error(code);
  }
}
