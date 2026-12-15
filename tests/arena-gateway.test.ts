// Arena AI as the MAIN AI gateway: the provider type, the admin "Make main"
// action, and routing (main gateway first, existing providers as fallback).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeFirestore } from "./helpers/test-db";
import type { Db } from "../src/lib/firebase/admin";

const fakeDb = makeFakeFirestore();
const db = fakeDb as unknown as Db;
let sessionUid: string | null = "actor-super";

vi.mock("@/lib/firebase/admin", () => ({
  adminDb: () => fakeDb,
  nowTs: () => new Date(),
  toTs: (v: unknown) => v,
  adminConfigured: () => true,
}));

vi.mock("@/lib/firebase/session", () => ({
  getSessionUser: async () => (sessionUid ? { uid: sessionUid, email: `${sessionUid}@matrix.test` } : null),
}));

const { POST } = await import("../src/app/api/rpc/route");
const { addStoredAccount, ensureAccounts, listStoredAccounts, mainGatewayAccount, resetAccountsForTests, setMainGateway } = await import("../src/lib/ai/accounts");
const { createAIRoutes, mainGatewayRoute, qorvynaModelRoute, qorvynaModelStatus, resolveExecutionRoutes } = await import("../src/lib/ai/config");
const { probeProvider, validateProviderKey } = await import("../src/lib/ai/providers");
const { ARENA_DEFAULT_BASE_URL, ARENA_DEFAULT_MODEL, PROVIDERS, canBeMainGateway, normalizeProviderBaseUrl } = await import("../src/lib/ai/provider-types");

const SECRET = "2f9c1a77b0e4d5316a8c9f0e1b2d3c4a";
const ARENA_KEY = "arena_" + "k".repeat(32);
const OPENAI_KEY = "sk-" + "b".repeat(32);
const GROQ_KEY = "gsk_" + "a".repeat(32);

function col(name: string) {
  return fakeDb.collection(name);
}

async function clearDb() {
  for (const name of ["provider_accounts", "provider_models", "provider_account_status", "audit_logs", "admin_role_assignments"]) {
    const snap = await col(name).get();
    for (const doc of snap.docs) await col(name).doc(doc.id).delete();
  }
}

async function callRpc(action: string, args: Record<string, unknown> = {}) {
  const req = new Request("http://localhost/api/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify({ action, ...args }),
  });
  const res = await POST(req as never);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(async () => {
  process.env.PROVIDER_SECRET_KEY = SECRET;
  // These cases exercise the in-memory DB adapter. A developer's local
  // Supabase credentials must not silently switch provider storage to the
  // network-backed implementation during the test run.
  vi.stubEnv("QORVYNA_SUPABASE_REST_URL", "");
  vi.stubEnv("QORVYNA_SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  vi.stubEnv("GPT_OSS_API_KEY", "");
  vi.stubEnv("GPT_OSS_BASE_URL", "");
  resetAccountsForTests();
  sessionUid = "actor-super";
  await clearDb();
  await col("admin_role_assignments").doc("actor-super").set({ role_id: "super_admin" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Arena AI provider type", () => {
  it("is an OpenAI-compatible provider at api.arena.ai that can be the main gateway", () => {
    expect(PROVIDERS.arena.defaultBaseUrl).toBe("https://api.arena.ai/v1");
    expect(ARENA_DEFAULT_BASE_URL).toBe("https://api.arena.ai/v1");
    expect(ARENA_DEFAULT_MODEL).toBe("coding-router-preview");
    expect(canBeMainGateway("arena")).toBe(true);
    expect(canBeMainGateway("openai")).toBe(true);
    expect(canBeMainGateway("groq")).toBe(true);
    expect(canBeMainGateway("anthropic")).toBe(false);
  });

  it("validates key shape only (no fixed prefix) and rejects malformed keys", () => {
    expect(validateProviderKey("arena", ARENA_KEY)).toBe(ARENA_KEY);
    expect(validateProviderKey("arena", "short")).toBe("");
    expect(validateProviderKey("arena", "has spaces in the key 1234567890")).toBe("");
  });

  it("probes GET /v1/models with a Bearer key", async () => {
    const spy = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ data: [{ id: "coding-router-preview" }, { id: "some-direct-model" }] }), { status: 200 })));
    vi.stubGlobal("fetch", spy);
    const result = await probeProvider("arena", ARENA_DEFAULT_BASE_URL, ARENA_KEY);
    expect(result.ok).toBe(true);
    expect(result.models).toEqual(["coding-router-preview", "some-direct-model"]);
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.arena.ai/v1/models");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${ARENA_KEY}`);
  });
});

describe("main gateway storage", () => {
  it("defaults the Arena model to coding-router-preview and stores a custom model exactly", async () => {
    await addStoredAccount(db, { label: "Arena", apiKey: ARENA_KEY, addedBy: "actor-super", provider: "arena" });
    const [stored] = await listStoredAccounts(db);
    expect(stored.provider).toBe("arena");
    expect(stored.model).toBe("coding-router-preview");
    expect(stored.main).toBe(false);
    expect(stored.can_be_main).toBe(true);
    const raw = (await col("provider_accounts").get()).docs[0].data();
    expect(JSON.stringify(raw)).not.toContain(ARENA_KEY);
  });

  it("only one account can be main, and a model is required", async () => {
    const a = await addStoredAccount(db, { label: "Arena A", apiKey: ARENA_KEY, addedBy: "u", provider: "arena" });
    const b = await addStoredAccount(db, { label: "Arena B", apiKey: "arena_" + "z".repeat(32), addedBy: "u", provider: "arena", model: "direct-model-1" });
    const o = await addStoredAccount(db, { label: "OpenAI", apiKey: OPENAI_KEY, addedBy: "u", provider: "openai" });

    await setMainGateway(db, a.doc_id);
    expect(mainGatewayAccount()?.label).toBe("Arena A");
    await setMainGateway(db, b.doc_id);
    expect(mainGatewayAccount()?.label).toBe("Arena B");
    expect((await listStoredAccounts(db)).filter((item) => item.main).map((item) => item.label)).toEqual(["Arena B"]);

    await expect(setMainGateway(db, o.doc_id)).rejects.toMatchObject({ code: "INVALID_PROVIDER_MODEL" });
    await setMainGateway(db, o.doc_id, "custom-model");
    expect(mainGatewayAccount()).toMatchObject({ provider: "openai", model: "custom-model" });
    await setMainGateway(db, null);
    expect(mainGatewayAccount()).toBeNull();
  });
});

describe("routing with a main gateway", () => {
  it("keeps normal Chat on its default route and pins Agent execution to Arena", async () => {
    vi.stubEnv("GROQ_API_KEY", GROQ_KEY);
    const arena = await addStoredAccount(db, { label: "Arena", apiKey: ARENA_KEY, addedBy: "u", provider: "arena" });
    expect(mainGatewayRoute()).toBeNull();
    expect(qorvynaModelRoute()?.providerId).not.toBe("arena");

    await setMainGateway(db, arena.doc_id);
    const routes = createAIRoutes();
    expect(routes[0]).toMatchObject({ providerId: "groq", model: "openai/gpt-oss-120b" });
    expect(mainGatewayRoute()).toMatchObject({ providerId: "arena", model: "coding-router-preview" });
    expect((await resolveExecutionRoutes(db)).routes).toMatchObject([{ providerId: "arena", model: "coding-router-preview" }]);
    const status = qorvynaModelStatus();
    expect(status).toMatchObject({ configured: true, provider_id: "groq", credential: "GROQ_API_KEY" });

    await setMainGateway(db, null);
    expect(createAIRoutes()[0]?.providerId).not.toBe("arena");
  });

  it("sends chat to Arena's OpenAI-compatible endpoint with the admin key and model", async () => {
    const arena = await addStoredAccount(db, { label: "Arena", apiKey: ARENA_KEY, addedBy: "u", provider: "arena", model: "direct-model-1" });
    await setMainGateway(db, arena.doc_id);
    const spy = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hello from Arena" } }] }), { status: 200 })));
    vi.stubGlobal("fetch", spy);
    const route = mainGatewayRoute()!;
    const response = await route.client.chat({ model: route.model, messages: [{ role: "user", content: "Hi" }] });
    expect(response.content).toContain("Hello from Arena");
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.arena.ai/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${ARENA_KEY}`);
    expect(JSON.parse(String(init.body)).model).toBe("direct-model-1");
  });

  it("a disabled main gateway is skipped; promoting it again re-enables it", async () => {
    const arena = await addStoredAccount(db, { label: "Arena", apiKey: ARENA_KEY, addedBy: "u", provider: "arena" });
    await setMainGateway(db, arena.doc_id);
    await col("provider_accounts").doc(arena.doc_id).set({ enabled: false }, { merge: true });
    await ensureAccounts(db, true);
    expect(mainGatewayRoute()).toBeNull();
    await setMainGateway(db, arena.doc_id);
    expect(mainGatewayRoute()?.providerId).toBe("arena");
  });
});

describe("Arena base URL without /v1 (HTTP 400 regression)", () => {
  it("maps the Anthropic-format root and full endpoint URLs to the /v1 API", () => {
    expect(normalizeProviderBaseUrl("arena", "https://api.arena.ai")).toBe("https://api.arena.ai/v1");
    expect(normalizeProviderBaseUrl("arena", "https://api.arena.ai/")).toBe("https://api.arena.ai/v1");
    expect(normalizeProviderBaseUrl("arena", "https://api.arena.ai/v1/")).toBe("https://api.arena.ai/v1");
    expect(normalizeProviderBaseUrl("arena", "https://api.arena.ai/v1/chat/completions")).toBe("https://api.arena.ai/v1");
    expect(normalizeProviderBaseUrl("arena", "https://api.arena.ai/anthropic/v1/messages")).toBe("https://api.arena.ai/v1");
    // Other hosts / providers are untouched.
    expect(normalizeProviderBaseUrl("arena", "https://my-proxy.example.com/api")).toBe("https://my-proxy.example.com/api");
    expect(normalizeProviderBaseUrl("openai_compatible", "https://api.arena.ai")).toBe("https://api.arena.ai");
  });

  it("an account saved as https://api.arena.ai probes and routes via /v1", async () => {
    const spy = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith("/models")
          ? new Response(JSON.stringify({ data: [{ id: "gpt-6.1-sol" }] }), { status: 200 })
          : new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }), { status: 200 }),
      ),
    );
    vi.stubGlobal("fetch", spy);
    const added = await callRpc("admin_provider_account_add", { provider: "arena", label: "arena ai", api_key: ARENA_KEY, base_url: "https://api.arena.ai", model: "gpt-6.1-sol" });
    const docId = String((added.body.data as { doc_id?: string } | undefined)?.doc_id ?? added.body.doc_id);
    const [stored] = await listStoredAccounts(db);
    expect(stored.base_url).toBe("https://api.arena.ai/v1");

    const test = await callRpc("admin_provider_account_test", { doc_id: docId });
    const result = (test.body.data ?? test.body) as { ok: boolean; model_used: string | null };
    expect(result).toMatchObject({ ok: true, model_used: "gpt-6.1-sol" });
    const urls = spy.mock.calls.map(([url]) => url);
    expect(urls).toEqual(["https://api.arena.ai/v1/models", "https://api.arena.ai/v1/chat/completions"]);
    expect(JSON.parse(String((spy.mock.calls[1] as unknown as [string, RequestInit])[1].body)).model).toBe("gpt-6.1-sol");

    await setMainGateway(db, docId);
    expect(mainGatewayRoute()).toMatchObject({ model: "gpt-6.1-sol" });
  });

  it("an older record still stored without /v1 is corrected when loaded", async () => {
    const added = await addStoredAccount(db, { label: "Arena", apiKey: ARENA_KEY, addedBy: "u", provider: "arena" });
    await col("provider_accounts").doc(added.doc_id).set({ base_url: "https://api.arena.ai" }, { merge: true });
    await setMainGateway(db, added.doc_id);
    expect(mainGatewayAccount()?.baseUrl).toBe("https://api.arena.ai/v1");
  });

  it("reports Arena's own error text and flags a model the key cannot use", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith("/models")
          ? new Response(JSON.stringify({ data: [{ id: "coding-router-preview" }] }), { status: 200 })
          : new Response(JSON.stringify({ error: { message: "Unknown model: not-a-model" } }), { status: 400 }),
      ),
    ));
    const result = await probeProvider("arena", "https://api.arena.ai", ARENA_KEY, { model: "not-a-model" });
    expect(result.ok).toBe(false);
    expect(result.category).toBe("model_not_found");
    expect(result.error).toContain("Unknown model: not-a-model");
    expect(result.error).toContain("not in this key's model list");
    expect(result.error).not.toContain(ARENA_KEY);
  });
});

describe("admin RPC", () => {
  it("adds an Arena account, makes it main, edits the model and clears it", async () => {
    const added = await callRpc("admin_provider_account_add", { provider: "arena", label: "Arena", api_key: ARENA_KEY, base_url: ARENA_DEFAULT_BASE_URL });
    expect(added.status).toBe(200);
    const docId = String((added.body.data as { doc_id?: string } | undefined)?.doc_id ?? added.body.doc_id);

    const setMain = await callRpc("admin_provider_account_set_main", { doc_id: docId });
    expect(setMain.status).toBe(200);
    let list = await callRpc("admin_provider_accounts_list");
    const payload = (list.body.data ?? list.body) as { stored: Array<{ doc_id: string; main: boolean; model: string }>; accounts: Array<{ main: boolean; can_be_main: boolean }> };
    expect(payload.stored.find((item) => item.doc_id === docId)).toMatchObject({ main: true, model: "coding-router-preview" });
    expect(payload.accounts[0]).toMatchObject({ main: true, can_be_main: true });

    const badModel = await callRpc("admin_provider_account_update", { doc_id: docId, model: "has spaces" });
    expect(badModel.status).toBe(400);
    const update = await callRpc("admin_provider_account_update", { doc_id: docId, model: "direct-model-2" });
    expect(update.status).toBe(200);
    expect(mainGatewayRoute()?.model).toBe("direct-model-2");

    const clear = await callRpc("admin_provider_account_set_main", { doc_id: null });
    expect(clear.status).toBe(200);
    list = await callRpc("admin_provider_accounts_list");
    const cleared = (list.body.data ?? list.body) as { stored: Array<{ main: boolean }> };
    expect(cleared.stored.every((item) => !item.main)).toBe(true);
  });

  it("requires the system.settings permission", async () => {
    sessionUid = "plain-user";
    const res = await callRpc("admin_provider_account_set_main", { doc_id: null });
    expect(res.status).toBe(403);
  });
});

describe("admin-selected model routing", () => {
  it("makes an attached custom model main, lists it after catalog verification and honors manual selection", async () => {
    const account = await addStoredAccount(db, { label: "Custom", apiKey: "custom_" + "k".repeat(30), addedBy: "u", provider: "openai_compatible", baseUrl: "https://custom.example/v1" });
    const added = await callRpc("admin_provider_model_add", { account_id: account.id, model_id: "vendor/model-x", provider: "openai_compatible" });
    const modelDoc = (added.body.data as { model_id: string }).model_id;
    const result = await callRpc("admin_provider_account_set_main", { doc_id: account.doc_id, model_doc_id: modelDoc });
    expect(result.status).toBe(200);
    expect(mainGatewayRoute()).toMatchObject({ providerId: "openai_compatible", model: "vendor/model-x" });
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => new Response(JSON.stringify(String(url).endsWith("/models") ? { data: [{ id: "vendor/model-x" }] } : { choices: [{ message: { role: "assistant", content: "configured response" } }] }), { status: 200 })));
    const { listModelStatus, resolvePool, adminMainModelKey, setPoolPreference } = await import("../src/lib/ai/models/pool");
    const key = adminMainModelKey()!;
    expect((await listModelStatus({ refresh: true })).find((m) => m.key === key)).toMatchObject({ model_id: "vendor/model-x", availability: "available" });
    await setPoolPreference(db, "user", { auto: false, enabled: [key] });
    const resolved = await resolvePool(db, "user");
    expect(resolved.targets.map((r) => r.model)).toEqual(["vendor/model-x"]);
    const { completeWithModel } = await import("../src/lib/ai/executor");
    expect((await completeWithModel(resolved.targets, { messages: [{ role: "user", content: "hello" }] })).response.content).toBe("configured response");
    await expect(completeWithModel([{ ...resolved.targets[0] }], { messages: [{ role: "user", content: "hello" }] })).rejects.toThrow("unregistered model");
    await setMainGateway(db, account.doc_id, "another-model");
    expect(adminMainModelKey()).not.toBe(key);
    expect((await resolvePool(db, "user")).targets.map((route) => route.model)).toEqual(["vendor/model-x"]);
  });
  it("rejects a model attached to a different account", async () => {
    const a = await addStoredAccount(db, { label: "A", apiKey: ARENA_KEY, addedBy: "u", provider: "arena" });
    const b = await addStoredAccount(db, { label: "B", apiKey: OPENAI_KEY, addedBy: "u", provider: "openai" });
    const added = await callRpc("admin_provider_model_add", { account_id: a.id, model_id: "model-x", provider: "arena" });
    const result = await callRpc("admin_provider_account_set_main", { doc_id: b.doc_id, model_doc_id: (added.body.data as { model_id: string }).model_id });
    expect(result.status).toBe(400);
    expect(mainGatewayAccount()).toBeNull();
  });
});

it("exposes the configured Arena main model in the Models API without exposing the key", async () => {
  const account = await addStoredAccount(db, { label: "Arena", apiKey: ARENA_KEY, addedBy: "u", provider: "arena", model: "example-arena-model" });
  await setMainGateway(db, account.doc_id);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "example-arena-model" }] }), { status: 200 })));
  const { GET } = await import("../src/app/api/models/route");
  const response = await GET(new Request("https://example.com/api/models"));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.models).toEqual(expect.arrayContaining([expect.objectContaining({ model_id: "example-arena-model", provider: "Arena AI", availability: "available" })]));
  expect(JSON.stringify(body)).not.toContain(ARENA_KEY);
});

describe("registered account models", () => {
  it("discovers and routes a non-main model in manual Chat and Agent pools, without leaking its credential", async () => {
    const keySecret = "thm_" + "x".repeat(30);
    const account = await addStoredAccount(db, { label: "THM", apiKey: keySecret, addedBy: "u", provider: "openai_compatible", baseUrl: "https://thm.example/v1" });
    const added = await callRpc("admin_provider_model_add", { account_id: account.id, model_id: "qwen3:8b", context_tokens: 4096, provider: "openai_compatible" });
    expect(added.status).toBe(200);
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, options?: RequestInit) => {
      const urlString = String(url);
      if (urlString.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "qwen3:8b" }] }), { status: 200 });
      calls.push({ url: urlString, body: JSON.parse(String(options?.body)), auth: new Headers(options?.headers).get("authorization") ?? "" });
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }), { status: 200 });
    }));
    const { listModelStatus, resolvePool, setPoolPreference } = await import("../src/lib/ai/models/pool");
    const status = (await listModelStatus({ db, refresh: true })).find((m) => m.model_id === "qwen3:8b")!;
    expect(status).toMatchObject({ availability: "available", context_tokens: 4096, is_default: false });
    expect(JSON.stringify(status)).not.toContain(keySecret);
    await setPoolPreference(db, "user", { auto: false, enabled: [status.key] });
    const { completeWithModel } = await import("../src/lib/ai/executor");
    for (const intent of ["conversation", "artifact"] as const) {
      const pool = await resolvePool(db, "user", null, { intent });
      expect(pool.targets).toHaveLength(1);
      expect(pool.targets[0]).toMatchObject({ model: "qwen3:8b", contextTokens: 4096 });
      const reply = await completeWithModel(pool.targets, { messages: [{ role: "user", content: "hello" }], maxTokens: 16384 });
      expect(reply.response.content).toBe("OK");
    }
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.body.model === "qwen3:8b" && Number(c.body.max_tokens) <= 2048 && c.auth === `Bearer ${keySecret}`)).toBe(true);
    const modelDoc = (added.body.data as { model_id: string }).model_id;
    const promoted = await callRpc("admin_provider_account_set_main", { doc_id: account.doc_id, model_doc_id: modelDoc });
    expect(promoted.status).toBe(200);
    expect((await listStoredAccounts(db)).find((a) => a.id === account.id)).toMatchObject({ main: true, model: "qwen3:8b" });
    expect((await listModelStatus({ db })).find((m) => m.key === status.key)).toMatchObject({ is_default: true, context_tokens: 4096 });
    await col("provider_models").doc(modelDoc).set({ enabled: false }, { merge: true });
    expect((await resolvePool(db, "user")).targets).toEqual([]);
    expect((await resolvePool(db, "user")).skipped[0].reason).toMatch(/disabled/i);
    expect((await resolvePool(db, "user", { auto: true })).targets).toEqual([]);
    await col("provider_models").doc(modelDoc).delete();
    expect((await resolvePool(db, "user", { auto: true })).targets).toEqual([]);
    expect((await listModelStatus({ db })).some((m) => m.key === status.key)).toBe(false);
    await setPoolPreference(db, "user", { auto: false, enabled: [] });
    expect((await resolvePool(db, "user")).targets).toEqual([]);
  });

  it("rejects oversized context without sending a partial project to a provider", async () => {
    const { fitConfiguredContext } = await import("../src/lib/ai/executor");
    const { configuredAccountModelRoute } = await import("../src/lib/ai/config");
    const route = configuredAccountModelRoute({ id: "test", label: "test", provider: "openai_compatible", source: "admin", baseUrl: "https://test.example/v1", key: "not-a-real-secret", enabled: true }, "qwen3:8b", 4096)!;
    expect(() => fitConfiguredContext(route, { messages: [{ role: "user", content: "x".repeat(20_000) }], maxTokens: 16384 })).toThrow(/context/i);
  });
});
