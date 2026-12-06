import "server-only";
import type { AIRouteTarget } from "@/lib/ai/config";

// Only targets constructed on the server from stored, authorized credentials
// may use model IDs outside the static registry. Pin their identity and fields.
const trusted = new WeakMap<AIRouteTarget, { model: string; provider: string; providerId: string | undefined; client: AIRouteTarget["client"] }>();
export function trustConfiguredTarget(target: AIRouteTarget): AIRouteTarget {
  trusted.set(target, { model: target.model, provider: target.provider, providerId: target.providerId, client: target.client });
  return target;
}
export function isTrustedConfiguredTarget(target: AIRouteTarget): boolean {
  const entry = trusted.get(target);
  return !!entry && entry.model === target.model && entry.provider === target.provider && entry.providerId === target.providerId && entry.client === target.client;
}
