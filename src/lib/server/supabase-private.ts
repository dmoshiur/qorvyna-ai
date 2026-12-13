import "server-only";

/** Server-only PostgREST client for private QORVYNA records. */
export class PrivateSupabaseError extends Error {
  constructor(readonly status: number, readonly code = "SUPABASE_STORE_ERROR") {
    super(code);
    this.name = "PrivateSupabaseError";
  }
}

function config() {
  const base = process.env.QORVYNA_SUPABASE_REST_URL?.trim().replace(/\/+$/, "");
  const key = process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base || !key) throw new PrivateSupabaseError(503, "SUPABASE_STORE_NOT_CONFIGURED");
  return { base, key };
}

export function privateSupabaseConfigured(): boolean {
  return Boolean(process.env.QORVYNA_SUPABASE_REST_URL?.trim() && process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export async function privateSupabase<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  if (!/^(?:qorvyna_[a-z0-9_]+(?:\?.*)?|rpc\/qorvyna_[a-z0-9_]+)$/.test(path)) throw new PrivateSupabaseError(400, "INVALID_PRIVATE_RESOURCE");
  const { base, key } = config();
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  headers.set("Authorization", `Bearer ${key}`);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${base}/${path}`, {
    ...init,
    headers,
    cache: "no-store",
    signal: init.signal ?? AbortSignal.timeout(8_000),
  }).catch(() => { throw new PrivateSupabaseError(503, "SUPABASE_STORE_UNREACHABLE"); });
  if (!response.ok) {
    const errorBody = await response.text().catch(() => "");
    const recognized = ["QORVYNA_TX_CONFLICT", "QORVYNA_DOC_EXISTS", "QORVYNA_DOC_NOT_FOUND", "INVALID_QUERY_WINDOW", "UNSUPPORTED_QUERY_OPERATOR"]
      .find((marker) => errorBody.includes(marker));
    const code = response.status === 401 || response.status === 403
      ? "SUPABASE_STORE_FORBIDDEN"
      : recognized ?? "SUPABASE_STORE_ERROR";
    throw new PrivateSupabaseError(response.status, code);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export async function privateSupabaseRpc<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!/^qorvyna_[a-z0-9_]+$/.test(name)) throw new PrivateSupabaseError(400, "INVALID_PRIVATE_RPC");
  return privateSupabase<T>(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
}
