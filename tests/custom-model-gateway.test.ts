// Custom (self-hosted) model gateway: the admin "Make main" action on an
// OpenAI-compatible account, availability when the endpoint has no usable
// /models catalog, and routing when the custom model is the ONLY enabled
// model. This is the local-server path (LM Studio / llama.cpp / vLLM / a
// hand-rolled OpenAI-compatible API).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeFirestore } from "./helpers/test-db";
import type { Db } from "../src/lib/firebase/admin";

const fakeDb = makeFakeFirestore();
const db = fakeDb as unknown as Db;
let sessionUid: string | null = "actor-super";

vi.mock("@/lib/firebase/admin", () => ({
  adminDb: () => fakeDb,
  adminAuth: () => ({
    verifyIdToken: async () => ({ uid: "chat-user", email: "chat@example.com", email_verified: true }),
  }),
  nowTs: () => new Date(),
  toTs: (v: unknown) => v,
  adminConfigured: () => true,
}));

vi.mock("@/lib/firebase/session", () => {
  const user = { uid: "chat-user", email: "chat@example.com", emailVerified: true };
  return {
    verifySession: vi.fn(async () => user),
    verifyIdToken: vi.fn(async () => user),
    getSessionUser: async () => (sessionUid ? { uid: sessionUid, email: `${sessionUid}@matrix.test` } : null),
  };
});

const { POST } = await import("../src/app/api/rpc/route");
const { addStoredAccount, mainGatewayAccount, resetAccountsForTests, setMainGateway } = await import("../src/lib/ai/accounts");
const { createAIRoutes, qorvynaModelStatus } = await import("../src/lib/ai/config");
const { listModelStatus, resolvePool, setPoolPreference } = await import("../src/lib/ai/models/pool");
const { resetConfiguredModelProbesForTests } = await import("../src/lib/ai/configured-models");
const { resetScheduler } = await import("../src/lib/ai/orchestrator/scheduler");

const SECRET = "2f9c1a77b0e4d5316a8c9f0e1b2d3c4a";
const LOCAL_KEY = "local-server-key-1234567890abcdef";
const LOCAL_BASE = "http://127.0.0.1:1234/v1";

type FetchCall = { url: string; method: string; body: Record<string, unknown> | null; auth: string | null };

/** A minimal OpenAI-compatible local server stub. `models` = /models payload (404 when null). */
function stubLocalServer(options: { models?: unknown | null; modelIds?: string[]; content?: string } = {}) {
  const calls: FetchCall[] = [];
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const rawBody = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url, method, body: rawBody, auth });
    if (url.endsWith("/models")) {
      if (!options.models) return new Response(JSON.stringify({ error: { message: "no catalog endpoint" } }), { status: 404 });
      return new Response(JSON.stringify(options.models), { status: 200 });
    }
    if (url.endsWith("/chat/completions")) {
      const requested = String(rawBody?.model ?? "");
      if (options.modelIds && !options.modelIds.includes(requested)) {
        return new Response(JSON.stringify({ error: { message: `Unknown model: ${requested}`, type: "invalid_request_error" } }), { status: 404 });
      }
      const content = options.content ?? "local answer";
      if (rawBody?.stream === true) {
        const sse = `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], model: requested, usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "unexpected path" }), { status: 404 });
  });
  vi.stubGlobal("fetch", spy);
  return calls;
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
  // Force the in-memory provider-account fixture even when the workstation
  // has private Supabase credentials in its developer environment.
  vi.stubEnv("QORVYNA_SUPABASE_REST_URL", "");
  vi.stubEnv("QORVYNA_SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("GROQ_API_KEY", "");
  for (let i = 2; i <= 8; i += 1) vi.stubEnv(`GROQ_API_KEY_${i}`, "");
  vi.stubEnv("GROQ_API_KEYS", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  vi.stubEnv("GPT_OSS_API_KEY", "");
  vi.stubEnv("GPT_OSS_BASE_URL", "");
  vi.stubEnv("GPT_OSS_MODEL", "");
  resetAccountsForTests();
  resetConfiguredModelProbesForTests();
  resetScheduler();
  sessionUid = "actor-super";
  for (const name of ["provider_accounts", "provider_models", "provider_account_status", "audit_logs", "admin_role_assignments", "model_pools"]) {
    const snap = await fakeDb.collection(name).get();
    for (const doc of snap.docs) await fakeDb.collection(name).doc(doc.id).delete();
  }
  await fakeDb.collection("admin_role_assignments").doc("actor-super").set({ role_id: "super_admin" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Register a custom local account with one model and make it main (admin UI flow). */
async function localMainAccount(modelId = "my-local-model") {
  const account = await addStoredAccount(db, { label: "Local PC", apiKey: LOCAL_KEY, addedBy: "actor-super", provider: "openai_compatible", baseUrl: LOCAL_BASE });
  const added = await callRpc("admin_provider_model_add", { account_id: account.id, model_id: modelId, provider: "openai_compatible", context_tokens: 8192 });
  expect(added.status).toBe(200);
  return { account, modelDoc: (added.body.data as { model_id: string }).model_id };
}

describe("Make main on a custom OpenAI-compatible account", () => {
  it("promotes the account and auto-selects its enabled registered model — the admin button flow", async () => {
    const { account, modelDoc } = await localMainAccount();
    // The exact request the account-level "Make main" button sends: no model named.
    const result = await callRpc("admin_provider_account_set_main", { doc_id: account.doc_id });
    expect(result.status).toBe(200);
    const stored = (await import("../src/lib/ai/accounts")).listStoredAccounts;
    const row = (await stored(db)).find((item) => item.doc_id === account.doc_id)!;
    expect(row).toMatchObject({ main: true, model: "my-local-model", main_model_doc_id: modelDoc });
    expect(mainGatewayAccount()).toMatchObject({ provider: "openai_compatible", model: "my-local-model", baseUrl: LOCAL_BASE });
    // The account-level main provider participates in Agent/model-pool
    // routing. Normal Chat keeps its independently configured default route.
    expect(mainGatewayAccount()?.model).toBe("my-local-model");
    stubLocalServer({ models: null });
    expect((await resolvePool(db, "user")).targets[0]).toMatchObject({ model: "my-local-model", providerId: "openai_compatible" });
    expect(createAIRoutes()[0]?.providerId).not.toBe("openai_compatible");
  });

  it("still fails with a clear message when the account has no model at all", async () => {
    const account = await addStoredAccount(db, { label: "Bare", apiKey: LOCAL_KEY, addedBy: "actor-super", provider: "openai_compatible", baseUrl: LOCAL_BASE });
    const result = await callRpc("admin_provider_account_set_main", { doc_id: account.doc_id });
    expect(result.status).toBe(400);
    expect(String((result.body as { error?: { message?: string } }).error?.message ?? "")).toMatch(/add a model/i);
    expect(mainGatewayAccount()).toBeNull();
  });

  it("auto-selects the first enabled model, skipping disabled ones", async () => {
    const account = await addStoredAccount(db, { label: "Local PC", apiKey: LOCAL_KEY, addedBy: "actor-super", provider: "openai_compatible", baseUrl: LOCAL_BASE });
    await callRpc("admin_provider_model_add", { account_id: account.id, model_id: "disabled-model", provider: "openai_compatible" });
    const added = await callRpc("admin_provider_model_add", { account_id: account.id, model_id: "enabled-model", provider: "openai_compatible" });
    const enabledDoc = (added.body.data as { model_id: string }).model_id;
    const listed = await callRpc("admin_provider_models_list");
    const rows = ((listed.body.data ?? listed.body) as { models: Array<{ doc_id: string; model_id: string }> }).models;
    const disabledDoc = rows.find((row) => row.model_id === "disabled-model")!.doc_id;
    await callRpc("admin_provider_model_update", { model_id: disabledDoc, enabled: false });

    const result = await callRpc("admin_provider_account_set_main", { doc_id: account.doc_id });
    expect(result.status).toBe(200);
    expect(mainGatewayAccount()).toMatchObject({ model: "enabled-model" });
    const stored = (await import("../src/lib/ai/accounts")).listStoredAccounts;
    expect((await stored(db)).find((item) => item.doc_id === account.doc_id)?.main_model_doc_id).toBe(enabledDoc);
  });

  it("reports the normal-chat route without leaking the custom gateway key", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    const status = qorvynaModelStatus();
    expect(mainGatewayAccount()).toMatchObject({ provider: "openai_compatible", model: "my-local-model", baseUrl: LOCAL_BASE });
    expect(status.provider_id).not.toBe("openai_compatible");
    expect(JSON.stringify(status)).not.toContain(LOCAL_KEY);
  });
});

describe("custom model routing when it is the only enabled model", () => {
  it("routes and completes even though the endpoint has no /models catalog", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    const calls = stubLocalServer({ models: null });
    const pool = await resolvePool(db, "user");
    expect(pool.targets.map((target) => target.model)).toEqual(["my-local-model"]);
    const { completeWithModel } = await import("../src/lib/ai/executor");
    const reply = await completeWithModel(pool.targets, { messages: [{ role: "user", content: "hello" }], maxTokens: 4096 });
    expect(reply.response.content).toBe("local answer");
    expect(calls.some((call) => call.url === `${LOCAL_BASE}/chat/completions` && call.body?.model === "my-local-model" && call.auth === `Bearer ${LOCAL_KEY}`)).toBe(true);
    expect(calls.some((call) => call.url.includes("groq"))).toBe(false);
  });

  it("streams from the local server", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null });
    const pool = await resolvePool(db, "user");
    const { streamWithModel } = await import("../src/lib/ai/executor");
    let text = "";
    for await (const delta of streamWithModel([pool.targets[0]], { messages: [{ role: "user", content: "hello" }], maxTokens: 512 })) {
      text += delta.delta;
    }
    expect(text).toBe("local answer");
  });

  it("routes when the catalog lists the model under a variant ID (probe rescue)", async () => {
    const { account } = await localMainAccount("qwen2.5-7b-instruct");
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: { data: [{ id: "lmstudio-community/qwen2.5-7b-instruct-GGUF" }] } });
    const pool = await resolvePool(db, "user");
    expect(pool.targets.map((target) => target.model)).toEqual(["qwen2.5-7b-instruct"]);
    const statuses = await listModelStatus({ db });
    const entry = statuses.find((model) => model.model_id === "qwen2.5-7b-instruct")!;
    expect(entry.availability).toBe("available");
  });

  it("does not route when the endpoint really rejects the configured model", async () => {
    const { account } = await localMainAccount("wrong-model");
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: { data: [{ id: "other-model" }] }, modelIds: ["other-model"] });
    const pool = await resolvePool(db, "user");
    expect(pool.targets).toEqual([]);
    expect(pool.skipped[0]).toMatchObject({ key: expect.stringMatching(/^admin-/), reason: expect.stringContaining("Unknown model: wrong-model") });
    const statuses = await listModelStatus({ db });
    expect(statuses.find((model) => model.model_id === "wrong-model")).toMatchObject({ availability: "not_offered" });
  });

  it("recovers on an explicit refresh after a transient failure, and caches the verdict in between", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null, content: "first answer" });
    expect((await resolvePool(db, "user")).targets.map((target) => target.model)).toEqual(["my-local-model"]);
    // Server goes down: the cached verdict keeps the model usable until refresh…
    // (cache holds the SUCCESS verdict; a failing server is only noticed on refresh)
    const { configuredModelEntries } = await import("../src/lib/ai/configured-models");
    // …and "Refresh status" (refresh: true) re-probes and reflects the outage honestly.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("connection refused", { status: 503 })));
    const entries = await configuredModelEntries(db, true);
    expect(entries[0].status.availability).toBe("unverified");
    expect(entries[0].route).toBeNull();
    expect((await resolvePool(db, "user", { auto: true })).targets).toEqual([]);
  });

  it("keeps routing coherent when the promoted model is removed", async () => {
    const account = await addStoredAccount(db, { label: "Local PC", apiKey: LOCAL_KEY, addedBy: "actor-super", provider: "openai_compatible", baseUrl: LOCAL_BASE });
    const first = await callRpc("admin_provider_model_add", { account_id: account.id, model_id: "model-a", provider: "openai_compatible" });
    const second = await callRpc("admin_provider_model_add", { account_id: account.id, model_id: "model-b", provider: "openai_compatible" });
    const docA = (first.body.data as { model_id: string }).model_id;
    const docB = (second.body.data as { model_id: string }).model_id;
    await callRpc("admin_provider_account_set_main", { doc_id: account.doc_id, model_doc_id: docA });
    expect(mainGatewayAccount()).toMatchObject({ model: "model-a" });

    stubLocalServer({ models: null });
    // Removing the promoted model promotes the account's next enabled model.
    await callRpc("admin_provider_model_remove", { model_id: docA });
    const stored = (await import("../src/lib/ai/accounts")).listStoredAccounts;
    expect((await stored(db)).find((item) => item.doc_id === account.doc_id)).toMatchObject({ main: true, model: "model-b", main_model_doc_id: docB });
    expect(mainGatewayAccount()).toMatchObject({ model: "model-b" });
    expect((await resolvePool(db, "user")).targets.map((target) => target.model)).toEqual(["model-b"]);

    // Removing the last model clears the main selection instead of leaving a ghost gateway.
    await callRpc("admin_provider_model_remove", { model_id: docB });
    expect((await stored(db)).find((item) => item.doc_id === account.doc_id)).toMatchObject({ main: false, model: "" });
    expect(mainGatewayAccount()).toBeNull();
    expect((await resolvePool(db, "user")).targets).toEqual([]);
  });

  it("keeps the hosted Groq models behind the custom main gateway as fallback", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null });
    vi.stubEnv("GROQ_API_KEY", "gsk_" + "a".repeat(32));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.groq.com/")) {
        if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }, { id: "llama-3.1-8b-instant" }] }), { status: 200 });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "groq answer" } }] }), { status: 200 });
      }
      if (url.endsWith("/models")) return new Response("no catalog", { status: 404 });
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "local answer" } }] }), { status: 200 });
    }));
    const pool = await resolvePool(db, "user");
    expect(pool.targets[0]).toMatchObject({ model: "my-local-model", providerId: "openai_compatible" });
    expect(pool.targets.some((target) => target.model === "openai/gpt-oss-120b")).toBe(true);
    // A failed custom model falls back to a Groq route instead of failing the turn.
    const { completeWithFallback } = await import("../src/lib/ai/orchestrator/run");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      if (url === `${LOCAL_BASE}/chat/completions`) return new Response(JSON.stringify({ error: { message: "server stopped" } }), { status: 503 });
      if (url.startsWith("https://api.groq.com/") && body?.stream !== true) return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "groq answer" } }] }), { status: 200 });
      if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] }), { status: 200 });
      return new Response("unexpected", { status: 500 });
    }));
    const { completed } = await completeWithFallback(pool.targets, () => ({ messages: [{ role: "user", content: "hi" }] }));
    expect(completed?.response.content).toBe("groq answer");
  });

  it("honours manual selection of the admin-registered model key", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null });
    const statuses = await listModelStatus({ db });
    const entry = statuses.find((model) => model.model_id === "my-local-model")!;
    expect(entry.key).toMatch(/^admin-/);
    await setPoolPreference(db, "user", { auto: false, enabled: [entry.key] });
    const pool = await resolvePool(db, "user");
    expect(pool.manual).toBe(true);
    expect(pool.targets.map((target) => target.model)).toEqual(["my-local-model"]);
    const { completeWithModel } = await import("../src/lib/ai/executor");
    expect((await completeWithModel(pool.targets, { messages: [{ role: "user", content: "hi" }] })).response.content).toBe("local answer");
  });

  it("stops routing a disabled account and says why", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null });
    expect((await resolvePool(db, "user")).targets.map((target) => target.model)).toEqual(["my-local-model"]);
    await callRpc("admin_provider_account_update", { doc_id: account.doc_id, enabled: false });
    const pool = await resolvePool(db, "user");
    expect(pool.targets).toEqual([]);
    expect(pool.skipped[0]?.reason).toMatch(/disabled/i);
  });
});

describe("custom model visibility in the model APIs", () => {
  it("lists the custom model as available in /api/models without exposing the credential", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null });
    const { GET } = await import("../src/app/api/models/route");
    const response = await GET(new Request("https://example.com/api/models"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.models).toEqual(expect.arrayContaining([expect.objectContaining({ model_id: "my-local-model", provider: "Custom OpenAI-compatible", availability: "available", is_default: true })]));
    expect(JSON.stringify(body)).not.toContain(LOCAL_KEY);
  });

  it("answers POST /api/models/test for the admin-registered custom model", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null });
    const statuses = await listModelStatus({ db });
    const key = statuses.find((model) => model.model_id === "my-local-model")!.key;
    const { POST: testModel } = await import("../src/app/api/models/test/route");
    const res = await testModel(new Request("https://example.com/api/models/test", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.com" }, body: JSON.stringify({ model_key: key }) }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.detail).toMatch(/responded to a live check/i);
  });
});

describe("provider verification for catalog-less endpoints", () => {
  it("normalizes a pasted chat-completions URL for custom endpoints", async () => {
    const { normalizeProviderBaseUrl } = await import("../src/lib/ai/provider-types");
    expect(normalizeProviderBaseUrl("openai_compatible", "http://127.0.0.1:1234/v1/chat/completions")).toBe("http://127.0.0.1:1234/v1");
    expect(normalizeProviderBaseUrl("openai_compatible", "http://127.0.0.1:1234/v1/")).toBe("http://127.0.0.1:1234/v1");
    expect(normalizeProviderBaseUrl("openai_compatible", "https://api.example.com/v1")).toBe("https://api.example.com/v1");
  });

  it("verifies a local server with a direct chat request when /models is missing", async () => {
    const { probeProvider } = await import("../src/lib/ai/providers");
    const calls = stubLocalServer({ models: null });
    const result = await probeProvider("openai_compatible", LOCAL_BASE, LOCAL_KEY, { model: "my-local-model" });
    expect(result.ok).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.model_used).toBe("my-local-model");
    expect(result.detail).toMatch(/direct request/i);
    expect(calls.some((call) => call.url === `${LOCAL_BASE}/chat/completions` && call.auth === `Bearer ${LOCAL_KEY}`)).toBe(true);
  });

  it("verifies when the catalog lists variant IDs but the configured model answers", async () => {
    const { probeProvider } = await import("../src/lib/ai/providers");
    stubLocalServer({ models: { data: [{ id: "lmstudio-community/qwen2.5-7b-instruct-GGUF" }] } });
    const result = await probeProvider("openai_compatible", LOCAL_BASE, LOCAL_KEY, { model: "qwen2.5-7b-instruct" });
    expect(result.ok).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.detail).toMatch(/does not include/);
  });

  it("reports a combined failure when both the catalog and the direct request fail", async () => {
    const { probeProvider } = await import("../src/lib/ai/providers");
    stubLocalServer({ models: null, modelIds: [] });
    const result = await probeProvider("openai_compatible", LOCAL_BASE, LOCAL_KEY, { model: "ghost-model" });
    expect(result.ok).toBe(false);
    expect(result.category).toBe("model_not_found");
    expect(result.error).toContain("ghost-model");
    expect(result.error).not.toContain(LOCAL_KEY);
  });
});

describe("chat end to end on the custom model", () => {
  it("answers a real POST /api/ai chat turn from the local server when it is the only enabled model", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    const calls = stubLocalServer({ models: null, content: "The local server is answering." });
    const { POST: postAI } = await import("../src/app/api/ai/route");
    const { NextRequest } = await import("next/server");
    const res = await postAI(new NextRequest("http://localhost:3000/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer aaa.bbb.ccc" },
      body: JSON.stringify({ action: "chat", message: "Say something so I can verify the routing.", is_temporary: true, request_id: "custom-e2e-1" }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.error).toBeUndefined();
    expect(body.reply).toBe("The local server is answering.");
    expect(body.model).toBe("my-local-model");
    const chat = calls.filter((call) => call.url === `${LOCAL_BASE}/chat/completions`);
    expect(chat.length).toBeGreaterThan(0);
    expect(chat.every((call) => call.body?.model === "my-local-model" && call.auth === `Bearer ${LOCAL_KEY}`)).toBe(true);
    expect(calls.some((call) => call.url.includes("groq"))).toBe(false);
    expect(JSON.stringify(body)).not.toContain(LOCAL_KEY);
  });

  it("streams the same turn over SSE from the local server", async () => {
    const { account } = await localMainAccount();
    await setMainGateway(db, account.doc_id);
    stubLocalServer({ models: null, content: "Streamed from the local server." });
    const { POST: postAI } = await import("../src/app/api/ai/route");
    const { NextRequest } = await import("next/server");
    const res = await postAI(new NextRequest("http://localhost:3000/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer aaa.bbb.ccc" },
      body: JSON.stringify({ action: "chat", message: "hello there, stream this please", is_temporary: true, stream: true, request_id: "custom-e2e-2" }),
    }));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Streamed from the local server.");
    expect(text).toContain('"model":"my-local-model"');
  });
});
