// =============================================================================
// Admin-managed models for connected provider accounts.
//
// Each connected provider account (see ./accounts.ts) can carry a list of
// models the administrator wants to expose for it: the exact provider model ID,
// a friendly label and the context window when the provider reports one.
//
// Model IDs are never invented or normalized: they are stored exactly as
// entered and validated only for shape (bounded length, no control
// characters). Whether a model is actually offered to the account is verified
// against the provider's live catalog when the administrator tests the
// account (see ./providers.ts `probeProvider`).
// =============================================================================

import "server-only";
import type { Db } from "@/lib/firebase/admin";
import { randomUUID } from "node:crypto";
import { privateSupabase, privateSupabaseConfigured, PrivateSupabaseError } from "@/lib/server/supabase-private";
import { RpcError } from "@/lib/server/errors";
import { providerInfo, type ProviderType } from "@/lib/ai/providers";


export const PROVIDER_MODELS_COLLECTION = "provider_models";

export type StoredProviderModel = {
  doc_id: string;
  model_id: string;
  label: string;
  /** The provider account this model belongs to (account hash id). */
  account_id: string;
  provider: ProviderType;
  provider_label: string;
  context_tokens: number | null;
  enabled: boolean;
  created_at: string | null;
};

const MODEL_ID_MAX = 220;

/** Accept a model ID: bounded length, no whitespace or control characters. */
export function normalizeModelId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || id.length > MODEL_ID_MAX || /[\s\x00-\x1f]/.test(id)) return "";
  return id;
}

function normalizeContextTokens(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 10_000_000) return null;
  return parsed;
}

function toStored(row: { id: string; model_id?: string; label?: string; account_id?: string; provider?: string; context_tokens?: number | null; enabled?: boolean; created_at?: string | null }) {
  const provider = providerInfo(String(row.provider ?? ""))?.type ?? "groq";
  return {
    doc_id: row.id, model_id: String(row.model_id ?? ""), label: String(row.label ?? ""), account_id: String(row.account_id ?? ""),
    provider, provider_label: providerInfo(provider)?.label ?? provider,
    context_tokens: normalizeContextTokens(row.context_tokens), enabled: row.enabled !== false, created_at: row.created_at ?? null,
  } satisfies StoredProviderModel;
}

async function modelRows(query = "select=*") {
  return privateSupabase<Array<{ id: string; model_id?: string; label?: string; account_id?: string; provider?: string; context_tokens?: number | null; enabled?: boolean; created_at?: string | null }>>(`qorvyna_provider_models?${query}`);
}

async function documentModelRows(d: Db) {
  const snapshot = await d.collection(PROVIDER_MODELS_COLLECTION).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() ?? {}) })) as Array<{ id: string; model_id?: string; label?: string; account_id?: string; provider?: string; context_tokens?: number | null; enabled?: boolean; created_at?: string | null }>;
}

async function documentProviderRowsForModelFallback(d: Db, accountId: string) {
  const snapshot = await d.collection("provider_accounts").where("account_id", "==", accountId).limit(1).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() ?? {}) })) as Array<{ id: string; main_model_doc_id?: string | null }>;
}

export async function listProviderModels(d: Db): Promise<StoredProviderModel[]> {
  const rows = privateSupabaseConfigured() ? await modelRows("select=*&order=created_at.asc") : await documentModelRows(d);
  return rows.map(toStored).sort((a, b) => (a.label || a.model_id).localeCompare(b.label || b.model_id));
}

export async function listModelsForAccount(d: Db, accountId: string): Promise<StoredProviderModel[]> {
  const rows = privateSupabaseConfigured() ? await modelRows(`select=*&account_id=eq.${encodeURIComponent(accountId)}&order=created_at.asc`) : await documentModelRows(d).then((items) => items.filter((item) => item.account_id === accountId));
  return rows.map(toStored);
}

export async function addProviderModel(d: Db, input: { accountId: string; modelId: string; label?: string; contextTokens?: number | null; provider?: string; addedBy?: string }): Promise<{ model_id: string }> {
  const provider = providerInfo(input.provider ?? "groq");
  if (!provider) throw new RpcError("INVALID_PROVIDER", 400, "That provider type is not supported.");
  const accountId = typeof input.accountId === "string" ? input.accountId.trim() : "";
  const modelId = normalizeModelId(input.modelId);
  if (!accountId || !modelId) throw new RpcError("INVALID_PROVIDER_MODEL", 400, "Choose a provider account and a valid model ID.");
  const existing = await listProviderModels(d);
  if (existing.some((model) => model.account_id === accountId && model.model_id === modelId)) throw new RpcError("PROVIDER_MODEL_EXISTS", 409, "This model is already added to that provider account.");
  const id = randomUUID();
  try {
    const row = {
      id, provider: provider.type, account_id: accountId, model_id: modelId,
      label: (typeof input.label === "string" ? input.label.trim() : "").slice(0, 80) || modelId,
      context_tokens: normalizeContextTokens(input.contextTokens), enabled: true, added_by: input.addedBy ?? "",
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    if (privateSupabaseConfigured()) await privateSupabase("qorvyna_provider_models", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([row]) });
    else await d.collection(PROVIDER_MODELS_COLLECTION).doc(id).set(row);
  } catch (error) {
    if (error instanceof PrivateSupabaseError && error.status === 409) throw new RpcError("PROVIDER_MODEL_EXISTS", 409, "This model is already added to that provider account.");
    throw error;
  }
  return { model_id: id };
}

export async function updateProviderModel(d: Db, modelRefId: string, patch: { label?: string; enabled?: boolean }): Promise<void> {
  const rows = privateSupabaseConfigured() ? await modelRows(`select=id,account_id&id=eq.${encodeURIComponent(modelRefId)}&limit=1`) : await documentModelRows(d).then((items) => items.filter((item) => item.id === modelRefId));
  const before = rows[0];
  if (!before) throw new RpcError("NOT_FOUND", 404);
  const update = {
      ...(typeof patch.label === "string" ? { label: patch.label.trim().slice(0, 80) } : {}),
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}), updated_at: new Date().toISOString(),
  };
  if (!privateSupabaseConfigured()) await d.collection(PROVIDER_MODELS_COLLECTION).doc(modelRefId).update(update);
  else await privateSupabase(`qorvyna_provider_models?id=eq.${encodeURIComponent(modelRefId)}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      ...update,
    }),
  });
  if (patch.enabled === false) await reconcileAccountMainModel(d, String(before.account_id ?? ""), modelRefId);
}

async function reconcileAccountMainModel(d: Db, accountId: string, modelRefId: string): Promise<void> {
  if (!accountId) return;
  const accounts = privateSupabaseConfigured()
    ? await privateSupabase<Array<{ id: string; main_model_doc_id?: string | null }>>(`qorvyna_provider_accounts?select=id,main_model_doc_id&account_id=eq.${encodeURIComponent(accountId)}&limit=1`)
    : await documentProviderRowsForModelFallback(d, accountId);
  const target = accounts[0];
  if (!target || target.main_model_doc_id !== modelRefId) return;
  const remaining = (await listProviderModels(d)).filter((model) => model.account_id === accountId && model.enabled && model.doc_id !== modelRefId);
  const next = remaining[0] ?? null;
  const update = {
      ...(next ? { model: next.model_id, main_model_doc_id: next.doc_id } : { model: "", main: false, main_model_doc_id: null }),
      updated_at: new Date().toISOString(),
  };
  if (!privateSupabaseConfigured()) await d.collection("provider_accounts").doc(target.id).update(update);
  else await privateSupabase(`qorvyna_provider_accounts?id=eq.${encodeURIComponent(target.id)}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      ...update,
    }),
  });
}

export async function removeProviderModel(d: Db, modelRefId: string): Promise<void> {
  const rows = privateSupabaseConfigured() ? await modelRows(`select=id,account_id&id=eq.${encodeURIComponent(modelRefId)}&limit=1`) : await documentModelRows(d).then((items) => items.filter((item) => item.id === modelRefId));
  if (!rows[0]) throw new RpcError("NOT_FOUND", 404);
  if (!privateSupabaseConfigured()) await d.collection(PROVIDER_MODELS_COLLECTION).doc(modelRefId).delete();
  else await privateSupabase(`qorvyna_provider_models?id=eq.${encodeURIComponent(modelRefId)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  await reconcileAccountMainModel(d, String(rows[0].account_id ?? ""), modelRefId);
}
