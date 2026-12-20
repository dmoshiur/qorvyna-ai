import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Db } from "@/lib/firebase/admin";
import { catalogSchema, INITIAL_CATALOG, normalizePlanCatalog, type PlanCatalog, type UsageKind } from "@/lib/billing/plans";
import { tokenCreditCost, utcUsageDay } from "@/lib/billing/plans";

export async function getPlanCatalog(db: Db): Promise<PlanCatalog> {
  const snapshot = await db.collection("billing_config").doc("plans").get();
  return snapshot.exists ? normalizePlanCatalog(catalogSchema.parse(snapshot.data())) : INITIAL_CATALOG;
}

export async function getAccountPlan(db: Db, uid: string) {
  const [catalog, assignment] = await Promise.all([
    getPlanCatalog(db), db.collection("billing_accounts").doc(uid).get(),
  ]);
  const account = assignment.data();
  const active = !account?.expires_at || Date.parse(String(account.expires_at)) > Date.now();
  const plan = active ? catalog.plans.find((p) => p.id === account?.plan_id) : undefined;
  return plan ?? catalog.plans.find((p) => p.id === catalog.defaultPlanId)!;
}

export async function getPlanAssignment(db: Db, uid: string) {
  const snap = await db.collection("billing_accounts").doc(uid).get();
  const data = snap.data();
  return { planId: String(data?.plan_id ?? ""), expiresAt: data?.expires_at ? String(data.expires_at) : null };
}

export async function getPlanHistory(db: Db, uid: string) {
  const snapshot = await db.collection("billing_plan_history").where("user_id", "==", uid)
    .orderBy("created_at", "desc").limit(20).get();
  return snapshot.docs.map((doc) => {
    const item = doc.data();
    return { id: doc.id, previousPlanId: String(item.previous_plan_id ?? ""),
      planId: String(item.plan_id ?? ""), expiresAt: item.expires_at ? String(item.expires_at) : null,
      actorId: String(item.actor_id ?? ""), createdAt: String(item.created_at ?? "") };
  });
}

export async function pricedModelsForScope(db: Db, uid: string, scope: "chat" | "agent" | "orchestrator"): Promise<Set<string> | null> {
  const [plan, catalog] = await Promise.all([getAccountPlan(db, uid), getPlanCatalog(db)]);
  const enabled = scope === "chat" ? plan.chatTokenBilling : scope === "agent" ? plan.agentTokenBilling : plan.orchestratorTokenBilling;
  return enabled ? new Set(catalog.modelRates.map((rate) => rate.model)) : null;
}
export const pricedChatModels = (db: Db, uid: string) => pricedModelsForScope(db, uid, "chat");

export async function assignAccountPlan(db: Db, uid: string, planId: string, expiresAt: string | null, actor: string) {
  const account = db.collection("billing_accounts").doc(uid);
  const event = db.collection("billing_plan_history").doc(randomUUID());
  await db.runTransaction(async (tx) => {
    const previous = await tx.get(account);
    const now = new Date().toISOString();
    tx.set(account, { plan_id: planId, expires_at: expiresAt, updated_by: actor, updated_at: now });
    tx.set(event, { user_id: uid, previous_plan_id: previous.data()?.plan_id ?? null,
      plan_id: planId, expires_at: expiresAt, actor_id: actor, created_at: now, source: "manual" });
  });
}

export async function getDailyUsage(db: Db, uid: string) {
  const day = utcUsageDay();
  const snap = await db.collection("billing_daily_usage").doc(`${uid}_${day}`).get();
  return { day, counts: (snap.data()?.counts ?? {}) as Partial<Record<UsageKind, number>> };
}

export async function getCreditWallet(db: Db, uid: string) {
  const [wallet, entries] = await Promise.all([
    db.collection("billing_wallets").doc(uid).get(),
    db.collection("billing_ledger").where("user_id", "==", uid).orderBy("created_at", "desc").limit(20).get(),
  ]);
  return {
    balance: Number(wallet.data()?.balance ?? 0),
    entries: entries.docs.map((doc) => {
      const data = doc.data();
      return { id: doc.id, type: String(data.type ?? ""), kind: String(data.kind ?? ""),
        reason: String(data.reason ?? ""), created_at: String(data.created_at ?? ""), amount: Number(data.amount ?? 0) };
    }),
  };
}

/** Record an administrator's manual credit grant. */
export async function grantCredits(db: Db, uid: string, amount: number, actor: string, reason: string, grantId: string = randomUUID()) {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000 || !reason.trim()) throw new Error("Invalid credit grant");
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(grantId)) throw new Error("Invalid grant ID");
  const wallet = db.collection("billing_wallets").doc(uid);
  const entry = db.collection("billing_ledger").doc(grantId);
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(entry);
    if (existing.exists) {
      const data = existing.data();
      if (data?.user_id !== uid || data?.amount !== amount || data?.actor_id !== actor) throw new Error("Grant ID already used");
      return;
    }
    const snap = await tx.get(wallet);
    const balance = Number(snap.data()?.balance ?? 0) + amount;
    tx.set(wallet, { user_id: uid, balance });
    tx.set(entry, { user_id: uid, amount, balance, type: "grant", actor_id: actor,
      reason: reason.trim().slice(0, 200), created_at: new Date().toISOString() });
  });
}

/** Settle reported chat tokens once per request, model and usage category. */
export async function settleChatTokens(db: Db, uid: string, model: string, requestId: string, category: string,
  input: number, output: number) {
  return settleModelTokens(db, uid, model, requestId, category, input, output, "chat");
}

export async function settleModelTokens(db: Db, uid: string, model: string, requestId: string, category: string,
  input: number, output: number, scope: "chat" | "agent" | "orchestrator") {
  if (![input, output].every((n) => Number.isSafeInteger(n) && n >= 0) || input + output === 0) return;
  const [plan, catalog] = await Promise.all([getAccountPlan(db, uid), getPlanCatalog(db)]);
  if (!(scope === "chat" ? plan.chatTokenBilling : scope === "agent" ? plan.agentTokenBilling : plan.orchestratorTokenBilling)) return;
  const rate = catalog.modelRates.find((r) => r.model === model);
  const cost = rate ? tokenCreditCost(input, output, rate) : 0;
  const id = createHash("sha256").update(JSON.stringify([uid, requestId, model, category])).digest("hex");
  const entry = db.collection("billing_ledger").doc(id);
  const wallet = db.collection("billing_wallets").doc(uid);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(entry)).exists) return;
    const current = await tx.get(wallet);
    const balance = Number(current.data()?.balance ?? 0) - cost;
    tx.set(wallet, { user_id: uid, balance });
    tx.set(entry, { user_id: uid, amount: -cost, balance, type: rate ? "token_usage" : "unpriced_usage",
      kind: scope, model, input_tokens: input, output_tokens: output, request_id: requestId,
      input_rate: rate?.inputCreditsPer1000 ?? null, output_rate: rate?.outputCreditsPer1000 ?? null,
      created_at: new Date().toISOString() });
  });
}

export async function settleMediaOutput(db: Db, uid: string, kind: "image" | "music", model: string, requestId: string, units: number) {
  if (!Number.isFinite(units) || units <= 0) return;
  const [plan, catalog] = await Promise.all([getAccountPlan(db, uid), getPlanCatalog(db)]);
  if (!plan.mediaBilling[kind]) return;
  const rate = catalog.mediaRates.find((entry) => entry.kind === kind && entry.model === model)
    ?? catalog.mediaRates.find((entry) => entry.kind === kind && entry.model === "*");
  if (!rate) throw new Error("MEDIA_RATE_NOT_CONFIGURED");
  const cost = Math.ceil(units * rate.creditsPerUnit);
  const id = createHash("sha256").update(JSON.stringify([uid, requestId, kind, model])).digest("hex");
  const entry = db.collection("billing_ledger").doc(id);
  const wallet = db.collection("billing_wallets").doc(uid);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(entry)).exists) return;
    const current = await tx.get(wallet);
    const balance = Number(current.data()?.balance ?? 0) - cost;
    tx.set(wallet, { user_id: uid, balance });
    tx.set(entry, { user_id: uid, amount: -cost, balance, type: "media_usage", kind, model,
      units, credits_per_unit: rate.creditsPerUnit, request_id: requestId, created_at: new Date().toISOString() });
  });
}

export async function assertMediaBillingReady(db: Db, uid: string, kind: "image" | "music") {
  const [plan, catalog, wallet] = await Promise.all([
    getAccountPlan(db, uid), getPlanCatalog(db), db.collection("billing_wallets").doc(uid).get(),
  ]);
  if (!plan.mediaBilling[kind]) return;
  if (!catalog.mediaRates.some((entry) => entry.kind === kind && entry.model === "*")) throw new Error("MEDIA_RATE_NOT_CONFIGURED");
  if (Number(wallet.data()?.balance ?? 0) <= 0) throw new Error("CREDITS_REQUIRED");
}

/** Count each accepted operation attempt against the daily allowance. */
export async function reservePlanUsage(db: Db, uid: string, kind: UsageKind) {
  const plan = await getAccountPlan(db, uid);
  const day = utcUsageDay();
  const usageRef = db.collection("billing_daily_usage").doc(`${uid}_${day}`);
  const walletRef = db.collection("billing_wallets").doc(uid);
  const ledgerRef = db.collection("billing_ledger").doc(randomUUID());
  return db.runTransaction(async (tx) => {
    const usage = await tx.get(usageRef);
    const counts = (usage.data()?.counts ?? {}) as Partial<Record<UsageKind, number>>;
    const used = Number(counts[kind] ?? 0);
    if (!plan.features[kind]) return { allowed: false, used, limit: plan.daily[kind], plan: plan.name, reason: "feature" };
    if ((kind === "chat" && plan.chatTokenBilling) || (kind === "agent" && (plan.agentTokenBilling || plan.orchestratorTokenBilling))) {
      const wallet = await tx.get(walletRef);
      if (Number(wallet.data()?.balance ?? 0) <= 0) return { allowed: false, used, limit: plan.daily[kind], plan: plan.name, reason: "credits" };
    }
    if ((kind === "image" || kind === "music") && plan.mediaBilling[kind]) {
      const wallet = await tx.get(walletRef);
      if (Number(wallet.data()?.balance ?? 0) <= 0) return { allowed: false, used, limit: plan.daily[kind], plan: plan.name, reason: "credits" };
    }
    if (used >= plan.daily[kind]) {
      const cost = plan.overageCredits[kind];
      if (!cost) return { allowed: false, used, limit: plan.daily[kind], plan: plan.name };
      const wallet = await tx.get(walletRef);
      const balance = Number(wallet.data()?.balance ?? 0);
      if (balance < cost) return { allowed: false, used, limit: plan.daily[kind], plan: plan.name };
      tx.set(walletRef, { user_id: uid, balance: balance - cost });
      tx.set(ledgerRef, { user_id: uid, amount: -cost, balance: balance - cost, type: "usage",
        kind, created_at: new Date().toISOString() });
    }
    tx.set(usageRef, { user_id: uid, day, counts: { ...counts, [kind]: used + 1 } });
    return { allowed: true, used: used + 1, limit: plan.daily[kind], plan: plan.name };
  });
}
