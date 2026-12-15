# Collaborative model pool

QORVYNA can use several models on one request. This replaces the
"GPT OSS 120B only" rule described in `SINGLE_MODEL.md`; GPT OSS 120B remains
the default and the preferred coordinator.

## Which models

Defined in `src/lib/ai/models/registry.ts`: Groq GPT OSS 120B (default), GPT OSS 20B, Llama 3.3 70B, Qwen3 32B, Llama 3.1 8B, and optional Cloudflare GLM 4.7 Flash. Automatic artifact requests no longer prefer Cloudflare merely because it is configured. See [AI_PROVIDER_ROUTING.md](AI_PROVIDER_ROUTING.md).

A model is used only when a credential exists **and** the provider's live model
list contains it. Otherwise it is shown as not configured / not offered /
unverified with the reason, and is never scheduled. If the model list cannot be
read, only the default model is used. Nothing in the UI claims a model that is
not actually reachable.

## Choosing models

- Settings → Models, or the picker in the chat composer.
- Auto = every available model; otherwise up to 4 chosen models.
- Stored per user in `model_pools/{uid}`; API `GET/PUT /api/models`.

## How a request runs

Planning is deterministic (no model call): `src/lib/ai/orchestrator/plan.ts`.

- Short/simple request, or one active model → one request.
- Otherwise specialists work on sub-tasks in parallel (dependent tasks wait for
  their inputs), their results are compared, and the coordinator writes one
  final answer. Asking for "separate answers from each model" returns one
  section per model instead.
- A model that fails, is rate-limited or is over its budget is replaced by the
  next suitable one. If none can do a task, the task is reported as failed —
  no text is invented. If every model is down the request fails with
  `AI_PROVIDER_UNAVAILABLE` and the user's message is kept.
- The Agent build pipeline splits design / implement / repair / review across
  the pool the same way; files are written only when a model actually produced them.

### Agent provider failover

Agent builds put the enabled administrator main gateway first, then add other
server-configured models whose live catalogs report them available. Agent mode
ignores a single-model Chat picker selection so a busy or empty-response main
model cannot block a project build when another provider is ready. Each stage
tries its candidate list in order and records the provider/model attempts in
the build log and AgentOps. Manual model selection in Chat remains strict.

Production verification on 2026-12-15 resolved the Agent pool as Arena
`glm-5p3`, Groq GPT OSS 120B, and Groq GPT OSS 20B. The Agent fallback source
is included in release v16. An earlier live task stopped on the old v15 bundle,
which still locked Agent to Arena; restarting the scheduled-task wrapper alone
did not replace its child Node process. Confirm the listener on port 3003 uses
the intended release after a restart. Model-catalog availability does not
guarantee every generation succeeds; inspect per-stage provider attempts and
saved files before claiming completion.

## Rate budgets

`src/lib/ai/orchestrator/scheduler.ts` keeps a rolling 60-second token ledger
per model. The per-minute budgets are QORVYNA's own scheduling limits
(`QORVYNA_MODEL_TPM_<KEY>`; the earlier `MATRIX_MODEL_TPM_<KEY>` is still read), not a statement of the provider account's quota.
A provider rate-limit response cools the model down using Retry-After when available, otherwise 30 seconds. Groq keys with unknown organization identity share per-model limit state per process.

## Verification limits

The live model pool was checked on 2026-12-15 and returned the three routes
listed above. After v21 deployed, Agent repaired the Applex smartphone landing
page using Groq GPT OSS 120B, passed the local build and endpoint check, and
published it. The public URL returned HTTP 200 and served a complete 11,359-byte
HTML document: https://applex-phone-2026.thamjj13.top. Earlier attempts also
observed GLM timeouts, a Groq TPM rejection and a four-site host capacity limit;
the output budget, HTML validation and local site capacity were addressed before
this successful run.

## Static publish verification

Release v17 fixes verification for projects previously served by a local
container. During verification, the staged static release now receives the
request instead of the old container. If verification fails, the previous
runtime is restored; after a successful publish, only that project's old
container is retired.

Release v18 bounds Agent source context; release v19 dynamically fits each
Agent output-token allowance under a conservative 7,500-token TPM budget,
including Groq's up-front reservation. This prevents oversized requests from
being rejected before generation.

Release v20 continues a truncated Agent file in compact, file-scoped chunks
instead of replaying the entire project prompt for one oversized retry. It
persists no incomplete file and proceeds to validation only after the file
protocol is closed.

Release v21 also checks each generated HTML page for a complete document
skeleton and closing tags. If a provider closes its file marker around a
truncated HTML fragment, the Agent repairs the full page or stops before saving.
