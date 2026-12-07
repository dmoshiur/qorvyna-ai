# AI provider routing and reliability

Automatic pools prefer GPT OSS 120B then GPT OSS 20B, followed by available Cloudflare GLM and other specialists (maximum four); availability depends on credentials and model catalog/probe. Task-specific collaboration can assign specialists by strengths. Users can select a manual pool in Models. No latency comparison of live services was performed.

Cloudflare previously led every artifact request because `resolvePool` explicitly prepended the artifact tier, while the registry gave GLM coordinator rank 0. That was a policy decision, not measured evidence. Automatic artifact pools now prefer 120B and GLM's coordinator rank is lower; manual choices and the existing Cloudflare quota gate remain.

`QORVYNA_GROQ_LATENCY_BUDGET_MS`, `QORVYNA_CLOUDFLARE_LATENCY_BUDGET_MS`, `QORVYNA_OPENAI_LATENCY_BUDGET_MS` set the non-streaming answer / first visible stream-output deadline (1,000–180,000 ms; defaults 60s, 20s, 60s). After visible output, an idle watchdog is 60s; aggregated build streams also have an overall cap. The executor also bounds callers when an adapter ignores its abort signal; cleanup is best-effort and an uncooperative underlying operation can continue consuming resources until the transport ends. Adapters should still honor cancellation. A timeout before visible output permits orchestrator fallback; after visible output the error and partial answer are preserved and no restart occurs. User cancellation is not a fallback. Streaming completion can still be slow when continuously producing output.

Groq reads available rate-limit headers and Retry-After; unknown numbers are not filled in as remaining quota. The in-memory scheduler is a local token policy, not provider billing data. Its provider cooldown uses Retry-After where available; otherwise 30s. Pooled Groq chat also shares conservative model rate state across workers using Firestore; all keys with unknown organization identity are grouped together. Direct non-pooled calls do not participate. See [GROQ_CREDENTIAL_POOL.md](GROQ_CREDENTIAL_POOL.md). Cloudflare keeps its existing Firestore/analytics-based quota policy (`cloudflare-quota.ts`).

The UI status indicator does not automatically poll inference; it learns from successful responses. Both public health endpoints report AI configuration as unknown without performing inference. An authenticated explicit model check or operator provider test can still consume quota. The existing OpenAI-compatible health cache and Groq error pauses are not a distributed latency-aware circuit breaker. There is no fleet-wide provider health dashboard or P50/P95 analysis in this change.

Tests: `npx vitest run tests/routing-policy.test.ts tests/final-round-reliability.test.ts tests/self-healing.test.ts tests/cloudflare-provider.test.ts`. No live provider, latency or quota tests were performed.

## Main AI gateway (Arena AI)

Admins can add an **Arena AI** account in Admin → AI → Provider accounts (provider "Arena AI", base URL `https://api.arena.ai/v1`, an OpenAI-compatible API with `Authorization: Bearer`). The key is entered in the admin panel and stored encrypted (`PROVIDER_SECRET_KEY`), so no environment variable is needed. **Make main** makes that account the main gateway. Only one account can be main, and promoting an account also enables it.

When a main gateway is set:

- `configuredRoutes()` / `createAIRoutes()` put it first. Cloudflare Workers AI and Groq / the dedicated GPT OSS endpoint follow as automatic fallback.
- Automatic per-user pools (`resolvePool`, auto mode) also put it first, after the user's own BYO providers. A user's manual model selection is still honoured; the main gateway is only the fallback when nothing in that selection is available.
- The chat model defaults to `coding-router-preview` (Arena Router). Any direct model ID from `GET /v1/models` (shown by "Test connection") can be saved per account. Arena notes that direct models need paid or promotional funds.
- "Use default routing" / "Remove as main" clears it. Account changes reach other server instances within the existing 60 s account cache.

## Custom OpenAI-compatible gateways (self-hosted models)

Any self-hosted OpenAI-compatible server (LM Studio, llama.cpp, vLLM, Ollama, a hand-rolled API) can be the ONLY model a deployment uses:

1. Admin → AI → Provider accounts → add the account with provider **Custom OpenAI-compatible**, its base URL (e.g. `http://127.0.0.1:1234/v1`; a pasted `/chat/completions` suffix is stripped automatically) and its API key.
2. Add the model ID under **Models** for that account (exactly as the server names it).
3. Click **Make main** on the account — the model is selected automatically (the account's stored chat model, else its first enabled registered model). Chat, Agent, builds and streaming all route to it first; other configured providers stay behind it as fallback.

Availability for custom endpoints is evidence-based, not catalog-gated: a `GET /models` listing is used when the server has one, but a server without a catalog — or one that lists the model under a variant ID — is verified with a small direct inference request to the configured model ID instead (cached for two minutes; "Refresh status" re-probes). If the model itself is rejected by the endpoint, the model is reported unavailable with the endpoint's own reason and is never routed. The admin "Test" action follows the same rule. When every other provider is disabled, the custom model still serves all requests on its own; the models page and chat steps name the reason when a model cannot serve.

Tests: `npx vitest run tests/arena-gateway.test.ts tests/custom-model-gateway.test.ts` (mocked HTTP, no live provider call).
