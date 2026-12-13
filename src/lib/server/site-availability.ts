import "server-only";
import { adminDb, nowTs } from "@/lib/firebase/admin";
import type { Db } from "@/lib/firebase/admin";

export type SiteAvailability = { enabled: boolean; message: string; updatedAt: string | null };

// This value is read on every page and API request. Keep a short shared
// process cache so traffic bursts do not turn into one Firestore read/request.
const CACHE_MS = 30_000;
let cached: { value: SiteAvailability; until: number } | null = null;

export async function getSiteAvailability(d: Db = adminDb()): Promise<SiteAvailability> {
  if (cached && cached.until > Date.now()) return cached.value;
  try {
    const snap = await d.collection("system_settings").doc("site_availability").get();
    const data = snap.data() ?? {};
    const updatedAt = data.updated_at as { toDate?: () => Date } | undefined;
    const value: SiteAvailability = {
      enabled: data.enabled !== false,
      message: typeof data.message === "string" ? data.message.slice(0, 180) : "QORVYNA is temporarily unavailable while maintenance is in progress.",
      updatedAt: updatedAt?.toDate ? updatedAt.toDate().toISOString() : null,
    };
    cached = { value, until: Date.now() + CACHE_MS };
    return value;
  } catch (error) {
    // Availability should fail open if Firestore is unavailable. Do not turn a
    // temporary control-plane outage into a whole-site outage. Cache the
    // fallback too: without this, every incoming request retries a read against
    // an exhausted database and floods logs while making no progress.
    const value = { enabled: true, message: "", updatedAt: null } satisfies SiteAvailability;
    cached = { value, until: Date.now() + CACHE_MS };
    const now = Date.now();
    const lastLogged = (globalThis as typeof globalThis & { __qorvynaAvailabilityErrorAt?: number }).__qorvynaAvailabilityErrorAt ?? 0;
    if (now - lastLogged >= CACHE_MS) {
      (globalThis as typeof globalThis & { __qorvynaAvailabilityErrorAt?: number }).__qorvynaAvailabilityErrorAt = now;
      console.error("[QORVYNA] Site availability status could not be read; temporarily allowing requests.", error);
    }
    return value;
  }
}

export async function setSiteAvailability(d: Db, enabled: boolean, actorId: string): Promise<SiteAvailability> {
  const value: SiteAvailability = {
    enabled,
    message: enabled ? "" : "QORVYNA is temporarily unavailable while maintenance is in progress.",
    updatedAt: new Date().toISOString(),
  };
  await d.collection("system_settings").doc("site_availability").set({
    enabled,
    message: value.message,
    updated_by: actorId,
    updated_at: nowTs(),
  }, { merge: true });
  cached = { value, until: Date.now() + CACHE_MS };
  return value;
}
