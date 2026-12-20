import { z } from "zod";

const rateSchema = z.object({
  rate: z.number().finite().positive().max(1_000_000_000),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  changePercent: z.number().finite().nullable(),
  previousRate: z.number().finite().positive().nullable(),
  previousAsOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});

const currencySchema = z.object({
  code: z.string().regex(/^[A-Z]{3}$/),
  name: z.string().trim().min(1).max(100),
  symbol: z.string().max(12),
});

export const exchangeRatesSnapshotSchema = z.object({
  provider: z.literal("Frankfurter"),
  base: z.literal("USD"),
  updated: z.string().datetime().nullable(),
  lastAttempt: z.string().datetime().nullable(),
  lastSuccess: z.string().datetime().nullable(),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  rates: z.record(z.string().regex(/^[A-Z]{3}$/), rateSchema),
  currencies: z.array(currencySchema).max(250),
  lastError: z.string().max(120).nullable(),
});

export type FxRate = z.infer<typeof rateSchema>;
export type FxCurrency = z.infer<typeof currencySchema>;
export type ExchangeRatesSnapshot = z.infer<typeof exchangeRatesSnapshotSchema>;

export const EMPTY_EXCHANGE_RATES: ExchangeRatesSnapshot = {
  provider: "Frankfurter",
  base: "USD",
  updated: null,
  lastAttempt: null,
  lastSuccess: null,
  asOf: null,
  rates: {},
  currencies: [],
  lastError: null,
};

/** Prices in the billing catalog use two decimal places for their source currency. */
export function convertMinorToMajor(
  amountMinor: number | null,
  fromCurrency: string,
  toCurrency: string,
  rates: Record<string, FxRate>,
): number | null {
  if (amountMinor === null || !Number.isFinite(amountMinor)) return null;
  if (fromCurrency === toCurrency) return amountMinor / 100;
  const fromPerUsd = fromCurrency === "USD" ? 1 : rates[fromCurrency]?.rate;
  const toPerUsd = toCurrency === "USD" ? 1 : rates[toCurrency]?.rate;
  if (!fromPerUsd || !toPerUsd) return null;
  return (amountMinor / 100 / fromPerUsd) * toPerUsd;
}

export function formatCurrencyAmount(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "Rate unavailable";
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function isRateSnapshotFresh(snapshot: ExchangeRatesSnapshot | null, now = Date.now()): boolean {
  const bdtDate = snapshot?.rates.BDT?.asOf;
  if (!bdtDate) return false;
  const age = now - Date.parse(`${bdtDate}T00:00:00.000Z`);
  return Number.isFinite(age) && age >= -24 * 60 * 60_000 && age <= 7 * 24 * 60 * 60_000;
}

export function currencyDisplayName(code: string, suppliedName?: string): string {
  if (suppliedName) return suppliedName;
  try { return new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? code; }
  catch { return code; }
}
