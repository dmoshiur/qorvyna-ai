import { z } from "zod";

export const USAGE_KINDS = ["chat", "image", "music", "agent", "automation"] as const;
export type UsageKind = typeof USAGE_KINDS[number];
const creditRates = z.object({
  chat: z.number().int().min(0).max(1000000),
  image: z.number().int().min(0).max(1000000),
  music: z.number().int().min(0).max(1000000),
  agent: z.number().int().min(0).max(1000000),
  automation: z.number().int().min(0).max(1000000),
});
export const PLAN_FEATURES = ["chat", "image", "music", "agent", "automation"] as const;
export type PlanFeature = typeof PLAN_FEATURES[number];
export const defaultFeatures = { chat: true, image: true, music: true, agent: true, automation: true };
export const NO_OVERAGE = { chat: 0, image: 0, music: 0, agent: 0, automation: 0 };
export const planSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200),
  currency: z.enum(["BDT", "USD"]),
  monthlyMinor: z.number().int().min(0).max(100000000).nullable(),
  yearlyMinor: z.number().int().min(0).max(100000000).nullable(),
  published: z.boolean(),
  daily: z.object({
    chat: z.number().int().min(0).max(1000000),
    image: z.number().int().min(0).max(1000000),
    music: z.number().int().min(0).max(1000000),
    agent: z.number().int().min(0).max(1000000),
    automation: z.number().int().min(0).max(1000000),
  }),
  features: z.object({
    chat: z.boolean().default(true),
    image: z.boolean().default(true),
    music: z.boolean().default(true),
    agent: z.boolean().default(true),
    automation: z.boolean().default(true),
  }).default(defaultFeatures),
  overageCredits: creditRates.default(NO_OVERAGE),
  chatTokenBilling: z.boolean().default(false),
  agentTokenBilling: z.boolean().default(false),
  orchestratorTokenBilling: z.boolean().default(false),
  mediaBilling: z.object({ image: z.boolean().default(false), music: z.boolean().default(false) }).default({ image: false, music: false }),
});
export const modelRateSchema = z.object({
  model: z.string().trim().min(1).max(220),
  inputCreditsPer1000: z.number().int().min(0).max(1000000),
  outputCreditsPer1000: z.number().int().min(0).max(1000000),
});
export const creditPackSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200),
  currency: z.enum(["USD", "BDT"]),
  priceMinor: z.number().int().min(1).max(100000000),
  credits: z.number().int().min(1).max(1000000),
  published: z.boolean(),
});
export type CreditPack = z.infer<typeof creditPackSchema>;
export type ModelRate = z.infer<typeof modelRateSchema>;
export const mediaRateSchema = z.object({
  kind: z.enum(["image", "music"]),
  model: z.string().trim().min(1).max(220),
  creditsPerUnit: z.number().int().min(0).max(1000000),
});
export type BillingPlan = z.infer<typeof planSchema>;
export const PAY_AS_YOU_GO_PLAN_ID = "payg";
export const catalogSchema = z.object({
  defaultPlanId: z.string(),
  /** Explicit admin-maintained BDT per 1 USD rate; null disables conversion. */
  usdBdtRate: z.number().min(1).max(1000).nullable().default(null),
  plans: z.array(planSchema).min(1).max(30),
  creditPacks: z.array(creditPackSchema).max(20).default([]),
  modelRates: z.array(modelRateSchema).max(200).default([]),
  mediaRates: z.array(mediaRateSchema).max(200).default([]),
}).refine((catalog) => new Set(catalog.plans.map((p) => p.id)).size === catalog.plans.length &&
  catalog.plans.some((p) => p.id === catalog.defaultPlanId) &&
  new Set(catalog.modelRates.map((r) => r.model)).size === catalog.modelRates.length &&
  new Set(catalog.mediaRates.map((r) => `${r.kind}:${r.model}`)).size === catalog.mediaRates.length &&
  new Set(catalog.creditPacks.map((pack) => pack.id)).size === catalog.creditPacks.length &&
  catalog.plans.every((p) => (!p.chatTokenBilling || p.overageCredits.chat === 0) &&
    (!(p.agentTokenBilling || p.orchestratorTokenBilling) || p.overageCredits.agent === 0) &&
    (!p.mediaBilling.image || (p.overageCredits.image === 0 && catalog.mediaRates.some((r) => r.kind === "image" && r.model === "*"))) &&
    (!p.mediaBilling.music || (p.overageCredits.music === 0 && catalog.mediaRates.some((r) => r.kind === "music" && r.model === "*")))), "Invalid plan or model configuration");
export type PlanCatalog = z.infer<typeof catalogSchema>;

// Initial allowance policy. Administrators can edit the persisted catalog.
export const INITIAL_CATALOG: PlanCatalog = {
  defaultPlanId: "free",
  usdBdtRate: null,
  modelRates: [],
  mediaRates: [],
  plans: [
    { id: "free", name: "Free", description: "Try the QORVYNA workspace with a daily allowance.", currency: "USD",
      monthlyMinor: 0, yearlyMinor: null, published: true,
      daily: { chat: 300, image: 10, music: 3, agent: 5, automation: 10 },
      features: defaultFeatures, overageCredits: NO_OVERAGE, chatTokenBilling: false, agentTokenBilling: false, orchestratorTokenBilling: false, mediaBilling: { image: false, music: false } },
    { id: "starter", name: "Starter", description: "More room for personal projects and regular AI work.", currency: "USD",
      monthlyMinor: 500, yearlyMinor: null, published: true,
      daily: { chat: 1000, image: 50, music: 15, agent: 25, automation: 50 },
      features: defaultFeatures, overageCredits: { chat: 1, image: 4, music: 8, agent: 5, automation: 3 }, chatTokenBilling: false, agentTokenBilling: false, orchestratorTokenBilling: false, mediaBilling: { image: false, music: false } },
    { id: "pro", name: "Pro", description: "High daily limits for serious individual and team workflows.", currency: "USD",
      monthlyMinor: 1500, yearlyMinor: null, published: true,
      daily: { chat: 5000, image: 250, music: 60, agent: 100, automation: 200 },
      features: defaultFeatures, overageCredits: { chat: 1, image: 3, music: 6, agent: 4, automation: 2 }, chatTokenBilling: false, agentTokenBilling: false, orchestratorTokenBilling: false, mediaBilling: { image: false, music: false } },
    { id: PAY_AS_YOU_GO_PLAN_ID, name: "Pay as you go", description: "No monthly commitment. Use credits when you need more work.", currency: "USD",
      monthlyMinor: null, yearlyMinor: null, published: true,
      daily: { chat: 0, image: 0, music: 0, agent: 0, automation: 0 },
      features: defaultFeatures, overageCredits: { chat: 1, image: 10, music: 30, agent: 10, automation: 5 }, chatTokenBilling: false, agentTokenBilling: false, orchestratorTokenBilling: false, mediaBilling: { image: false, music: false } },
  ],
  creditPacks: [],
};

/** Add missing standard plans without overwriting administrator customizations. */
export function normalizePlanCatalog(catalog: PlanCatalog): PlanCatalog {
  const existing = new Map(catalog.plans.map((plan) => [plan.id, plan]));
  const standardIds = new Set(INITIAL_CATALOG.plans.map((plan) => plan.id));
  const standard = INITIAL_CATALOG.plans.map((plan) => existing.get(plan.id) ?? plan);
  const custom = catalog.plans.filter((plan) => !standardIds.has(plan.id));
  const plans = [...standard, ...custom];
  const defaultPlanId = plans.some((plan) => plan.id === catalog.defaultPlanId) ? catalog.defaultPlanId : INITIAL_CATALOG.defaultPlanId;
  return catalogSchema.parse({ ...catalog, defaultPlanId, plans });
}

export function tokenCreditCost(input: number, output: number, rate: ModelRate): number {
  if (![input, output].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error("Invalid token usage");
  return Math.ceil((input * rate.inputCreditsPer1000 + output * rate.outputCreditsPer1000) / 1000);
}

export function utcUsageDay(now = new Date()): string { return now.toISOString().slice(0, 10); }
export function formatPlanPrice(minor: number | null, currency: BillingPlan["currency"]): string {
  return minor === null ? "Contact for pricing" : new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 2 }).format(minor / 100);
}
