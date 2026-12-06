// Admin-defined models and their server-only executable targets. No credentials
// or targets returned from here may be serialized into browser responses.
import "server-only";
import { createHash } from "node:crypto";
import type { Db } from "@/lib/firebase/admin";
import { ensureAccounts, listAccounts, listStoredAccounts, mainGatewayAccount, type ProviderAccount } from "@/lib/ai/accounts";
import { listProviderModels, type StoredProviderModel } from "@/lib/ai/provider-models";
import { configuredAccountModelRoute, type AIRouteTarget } from "@/lib/ai/config";
import { PROBE_STATE_LABEL, type ModelStatus, type ModelAvailability, type ModelProbeState } from "@/lib/ai/models/types";

/** Compatible with PR #24's main-model key, independent of main flag or label. */
export function configuredModelKey(account: Pick<ProviderAccount, "id" | "baseUrl">, model: string): string {
  return `admin-${createHash("sha256").update(`${account.id}\0${account.baseUrl}\0${model}`).digest("hex").slice(0, 24)}`;
}
export function adminMainModelKey(): string | null {
  const account = mainGatewayAccount();
  return account?.model ? configuredModelKey(account, account.model) : null;
}

export type ConfiguredModelEntry = { status: ModelStatus; route: AIRouteTarget | null };

type CatalogEntry = { ids: Set<string>; contexts: Map<string, number> };
const catalogs = new Map<string, { expires: number; value: Promise<CatalogEntry | null> }>();
function readCatalog(account: ProviderAccount, route: AIRouteTarget, refresh: boolean): Promise<CatalogEntry | null> {
  const key = `${account.id}\0${account.provider}\0${account.baseUrl}`;
  const cached = catalogs.get(key);
  if (!refresh && cached && cached.expires > Date.now()) return cached.value;
  const value = (async () => {
    try {
      const rows = await route.client.listModels?.({ refresh });
      if (!rows) return null;
      return { ids: new Set(rows.map((item) => item.id)), contexts: new Map(rows.flatMap((item) => item.contextTokens ? [[item.id, item.contextTokens] as const] : [])) };
    } catch { return null; }
  })();
  catalogs.set(key, { value, expires: Date.now() + 60_000 });
  void value.then((result) => { if (!result && catalogs.get(key)?.value === value) catalogs.delete(key); });
  if (catalogs.size > 100) catalogs.delete(catalogs.keys().next().value!);
  return value;
}

/** Read canonical records on each resolution, so disabled or removed entries cannot route from a stale process cache. */
export async function configuredModelEntries(d: Db | null, refresh = false): Promise<ConfiguredModelEntry[]> {
  if (!d) return [];
  await ensureAccounts(d);
  const [storedAccounts, storedModels] = await Promise.all([listStoredAccounts(d), listProviderModels(d)]);
  const liveAccounts = listAccounts();
  const entries: ConfiguredModelEntry[] = [];
  for (const stored of storedAccounts) {
    const account = liveAccounts.find((item) => item.source === "admin" && item.id === stored.id && item.provider === stored.provider && item.baseUrl === stored.base_url);
    const models: Array<Pick<StoredProviderModel, "model_id" | "label" | "enabled" | "context_tokens"> & { doc_id?: string }> = storedModels.filter((item) => item.account_id === stored.id);
    // Preserve existing account-level main models created before the model list existed.
    if (stored.main && !stored.main_model_doc_id && stored.model && !models.some((model) => model.model_id === stored.model)) {
      models.push({ model_id: stored.model, label: stored.model, enabled: true, context_tokens: null });
    }
    for (const model of models) {
      if (!model.model_id) continue;
      const key = configuredModelKey({ id: stored.id, baseUrl: stored.base_url }, model.model_id);
      const canRoute = stored.enabled && stored.readable && model.enabled && account?.enabled;
      let route = canRoute && account ? configuredAccountModelRoute(account, model.model_id, model.context_tokens ?? undefined) : null;
      let availability: ModelAvailability = "not_configured";
      let state: ModelProbeState = "configuration_missing";
      let reason = !model.enabled ? "This model is disabled by the administrator." : !stored.enabled ? "This provider account is disabled by the administrator." : !stored.readable ? "The provider credential cannot be read; an administrator must check secret storage." : !stored.can_be_main ? "This provider does not have a supported chat adapter." : "Provider configuration is not loaded. Refresh or ask the administrator to check it.";
      let context = model.context_tokens ?? 0;
      if (route && account) {
        const catalog = await readCatalog(account, route, refresh);
        const catalogId = account.provider === "google" ? model.model_id.replace(/^models\//, "") : model.model_id;
        if (!catalog) { availability = "unverified"; state = "temporarily_unavailable"; reason = "Provider model catalog could not be checked. Test the provider connection and retry."; }
        else if (!catalog.ids.has(catalogId)) { availability = "not_offered"; state = "model_not_found"; reason = "The provider does not list this exact model ID. Check the provider catalog and model ID."; }
        else { availability = "available"; state = "available"; reason = "Listed by the provider; test the model for a live response."; context = model.context_tokens ?? catalog.contexts.get(catalogId) ?? 0; }
      }
      // Recreate the trusted target with the final context; do not copy a WeakMap-trusted target.
      route = availability === "available" && account ? configuredAccountModelRoute(account, model.model_id, context || undefined) : null;
      const status: ModelStatus = {
        key, label: model.label || model.model_id, summary: `${stored.label} · administrator-managed model`, model_id: model.model_id,
        provider: stored.provider_label, availability, reason, is_default: stored.main && stored.model === model.model_id && (!stored.main_model_doc_id || stored.main_model_doc_id === model.doc_id),
        strengths: [], context_tokens: context, max_output_tokens: 0, streaming: Boolean(route?.client.streamChat),
        tool_calling: route?.client.supportsToolCalls === true, structured_output: false,
        status_code: state, status_label: PROBE_STATE_LABEL[state], supported_modes: [], last_tested_at: null, last_error: null, diagnostic_hint: null,
      };
      entries.push({ status, route });
    }
  }
  return entries.sort((a, b) => Number(b.status.is_default) - Number(a.status.is_default) || a.status.label.localeCompare(b.status.label));
}
