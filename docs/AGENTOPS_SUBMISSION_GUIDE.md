# QORVYNA AgentOps — Submission and Demo Guide

This is the evidence index for reviewing QORVYNA's AgentOps work. It separates
implemented behavior from work that is still partial so a reviewer can verify
the repository instead of relying on a pitch claim.

## One-sentence product

QORVYNA AgentOps makes AI agent runs observable and governable: teams can see
what an agent did, stop costly loops, review risky tool actions, and measure
reliability, latency, token use, and estimated cost from runtime events.

## Problem and intended user

When an agent fails, repeats itself, calls a tool, or spends tokens, operators
need a trace they can inspect and controls they can use while the run is still
active. Logs without relationships hide the cause; cost without task outcomes
does not show whether automation was worthwhile.

AgentOps is for developers and operators building AI workflows. QORVYNA is a
broader product whose AgentOps control centre exposes these capabilities.

## Architecture

### Token optimization in the chat gateway

The chat gateway reads the eight newest stored messages plus the rolling
summary and safe memory, then applies a deterministic 4,000 estimated-token
history budget (system context is capped at 750 estimated tokens). Its
provider-independent estimator counts Latin words, Bengali/Indic scripts,
East Asian scripts and punctuation/code separately; it is a conservative
budget estimate, not a provider tokenizer or billing count. Newest context is
kept first. If a single recent message is too large, the gateway preserves its
opening and ending around an explicit trim marker. Persisted chat history is
never rewritten. Every ten user turns, the summary prompt updates the previous
summary with recent non-system messages, retaining goals, decisions, language
preferences and unresolved next steps. The runtime records the before/after
estimate and trim counts in assistant-message metadata; actual provider usage
is logged separately when reported. Groq pooled-key TPM reservations and the
Agent model scheduler use the same estimate instead of dividing serialized
request bytes by four. This is context budgeting and rolling summary memory,
not provider prompt caching or a claim of measured savings.

Admin → AI configuration → Token optimizer includes a local-only playground
that runs the same limiter in the browser, displays its estimate and output,
and never sends the pasted prompt to the server. The Agent context selector
also ranks relevant project files against each task and the model's available
budget, while RAG retrieves bounded query-focused passages rather than the
whole corpus and removes only very high-overlap duplicates after retrieval.

### Native, agentic, and web RAG

Native RAG uses QORVYNA's own trust-filtered corpus, accessed through the
Supabase-backed document compatibility store, with BM25-style
lexical ranking, query-focused context windows, and explicit-metadata graph
expansion. Agent mode adds a bounded multi-step retrieval controller that
searches the whole request, follows independent clauses when useful, and
deduplicates source IDs plus passages with very high lexical overlap. The
passage filter is a high-precision near-duplicate heuristic, not embedding-
based semantic deduplication. Up to two user-supplied public HTTPS URLs can be read via
Jina Reader as bounded Markdown; external page text is labeled untrusted and
treated only as evidence. This is not vector/embedding RAG, and no retrieval
quality improvement is claimed without evaluation.

The Admin → AI configuration → Knowledge graph screen exposes the current
retrieval design and a live sample of trusted-source metadata relationships.
The pipeline panel distinguishes the native lexical pass, one-hop metadata
expansion, Agent-mode follow-up retrieval, and optional Jina URL reading; the
graph refresh reports the corpus sample and relationship counts returned by
the admin endpoint. It does not expose source text or present these counts as
retrieval accuracy metrics.

Implementation: `src/lib/ai/context-optimization.ts`,
`src/lib/ai/orchestrator/context.ts`, `src/app/api/ai/route.ts`,
`src/lib/server/rag.ts`, `src/components/admin/token-optimization-panel.tsx`,
and `src/lib/ai/prompts.ts`.

```mermaid
flowchart LR
  User[Operator] --> UI[AgentOps control centre]
  UI --> API[Authenticated Next.js API]
  API --> Engine[AgentOps engine]
  Engine --> Agent[Agent orchestrator]
  Agent --> Models[Configured model routes]
  Agent --> Tools[Permissioned tool gateway]
  Engine --> Store[Supabase PostgreSQL document adapter]
  Engine --> Trace[OpenTelemetry span adapter]
  Trace --> Export[OTLP JSON export]
  Engine -. optional signed event delivery .-> N8N[n8n workflow]
```

The API performs user, ownership, and platform-admin checks before returning
execution data or applying operator controls. AgentOps records are stored
through a storage adapter; the UI reports when storage is volatile or degraded.
The optional n8n delivery path is only active when its webhook URL and signing
secret are configured on the server.

## Runtime data flow

1. The agent runtime emits execution, agent, model-step, tool, retry, loop,
   approval, circuit, and terminal events.
2. The AgentOps engine updates the execution record and derives OpenTelemetry
   spans from those events.
3. The configured storage adapter persists the execution and spans. Optional
   outbound integrations receive signed event summaries; they do not receive
   provider credentials.
4. The authenticated control centre loads bounded, user-scoped records. A
   platform administrator can request the platform-wide view.
5. An operator can inspect the run, request a supported control, or export
   spans in OTLP-compatible JSON.
6. Evaluation datasets execute against a configured model route. Results show
   the method used, latency, token use, and estimated/provider cost where
   available.

## Implemented capabilities and evidence

| Capability | Current behavior | Evidence |
| --- | --- | --- |
| Runtime monitoring | Execution lifecycle, model steps, tool calls, retries, errors, and metrics come from runtime events. | `src/lib/agentops/index.ts`, `src/components/agentops/agentops-control-center.tsx` |
| Circuit protection | Repetitive cycles and configured budget/limit events can trigger bounded circuit actions. | `src/lib/agentops/index.ts`, `src/lib/agentops/types.ts` |
| Human control | The governance UI exposes supported pause, resume, cancel, and approval paths with server-side checks. | `src/app/api/agentops/executions/route.ts`, `src/app/api/agentops/executions/[id]/control/route.ts` |
| Trace export | Execution records are converted to parent/child spans and OTLP-compatible JSON. | `src/lib/agentops/telemetry.ts`, `src/app/api/agentops/telemetry/route.ts` |
| Evaluation and economics | The same dataset cases run sequentially against up to three enabled models; reports include pass rate, latency, token usage, cost estimates, and ROI only when a baseline/value is supplied. | `src/app/api/agentops/evaluations/route.ts`, `src/lib/agentops/evaluation.ts`, `src/components/agentops/agentops-control-center.tsx` |
| Durable storage | AgentOps uses Supabase PostgreSQL through the server-side document compatibility adapter; degraded/volatile state is reported to operators. | `src/lib/server/supabase-document-store.ts`, `src/lib/agentops/firestore-storage.ts`, `src/lib/agentops/server.ts` |
| n8n delivery | Signed AgentOps summaries can be sent to an explicitly configured n8n webhook. | `src/lib/agentops/n8n-webhook.ts` |
| Native workflow automation | User-owned manual and scheduled automations validate tool actions, gate unattended actions to low-risk tools, claim runs transactionally, and persist run/audit history. | `src/lib/server/automations.ts`, `src/lib/automation-schedule.ts` |
| RAG and metadata GraphRAG | Native BM25-style lexical retrieval, explicit one-hop metadata graph expansion, bounded multi-step agentic retrieval in Agent mode, and Jina Reader for up to two user-supplied public URLs. | `docs/specs/baseline/05-rag.md`, `src/lib/server/rag.ts`, `src/lib/server/jina-reader.ts`, `src/app/api/ai/route.ts` |
| Voice assistant | Local hands-free mode auto-sends after a pause, warms the small local model while the user speaks, and uses bounded recent context; read-aloud filters Markdown and emoji pictographs. Direct identity questions use a deterministic QORVYNA reply. Latency and model compliance remain device/provider dependent and need deployed acceptance. | `src/components/voice/live-conversation.tsx`, `src/app/api/voice/answer/route.ts`, `src/app/api/voice/warm/route.ts`, `src/app/api/voice/speech/route.ts`, `src/lib/chat-speech.ts`, `src/lib/voice/live-config.ts`, `src/lib/voice/response.ts`, `docs/LIVE_VOICE_VIDEO.md` |
| App integrations | A compact MCP picker lists five registered services and the Activepieces app catalog. Activepieces write tools require action review and explicit approval. | `src/components/mcp/mcp-connectors-panel.tsx`, `src/lib/server/mcp/registry.ts`, `src/lib/server/mcp/activepieces.ts`, `docs/CONNECTORS_AND_GITHUB.md` |
| GitHub workflow | User GitHub OAuth, repository import, reviewed branch commits, and reviewed pull requests are available in Agent mode. Writes are bound to a one-use review token and checked against the current remote HEAD. | `src/components/github-connection.tsx`, `src/lib/server/github.ts`, `src/app/api/github/preview/route.ts`, `src/app/api/github/push/route.ts`, `src/app/api/github/pull-requests/push/route.ts`, `docs/CONNECTORS_AND_GITHUB.md` |

## AI use and limits

QORVYNA uses configured language-model routes for agent planning/execution and
live evaluation. The tool gateway enforces authorization and approval rules
outside the model. Circuit detection, token/cost accounting, access control,
and storage-health reporting are based on application events and checks; the
model cannot grant itself permissions.

The current evaluation comparator uses an expected-outcome substring when a
dataset case supplies one. It is not an independent, calibrated AI judge and
does not evaluate a demo video. Reported ROI is an estimate unless provider
cost data and a meaningful user-supplied baseline are present.

The current RAG implementation combines native lexical retrieval with a
one-hop metadata graph built only from explicit source fields, a bounded
agentic multi-step search controller, and optional Jina Reader context for
explicit public URLs. It is not a vector database, entity-extraction pipeline,
or multi-hop graph engine.
There is no independent calibrated AI judge; evaluation currently checks an
expected-outcome substring (or a non-empty response) and is a baseline, not a
complete quality rubric.

## Four-minute demo sequence

1. **Show the operator problem:** open an execution with its status, model
   steps, tool calls, retries, and measured token/cost metrics.
2. **Show governance:** inspect a pending approval or a circuit event and use
   only the control appropriate to the run's state.
3. **Show evidence:** open the execution trace, explain the parent/child
   relationships, and export the OTLP JSON.
4. **Show evaluation:** load a starter dataset, compare up to three enabled
   models on identical cases, and explain pass rate, latency, tokens, and the
   cost basis. Each model causes its own provider calls.
5. **Close with the product journey:** describe one real failure found, the
   code or policy change made, and the before/after measurement. Do not claim
   a speedup, accuracy gain, ROI, or production integration without recorded
   evidence.

## Final-round presentation checklist

- Prefer a working live demo link and a focused five-minute walkthrough over
  relying on slides alone; keep a short screen recording or screenshots ready
  as a fallback if venue connectivity fails.
- State the actual problem, who experiences it, and what changed because of
  the product. Use a fresh, reproducible scenario and show the complete result
  in the running system. Connect the demo to a credible industry workflow and
  show what makes it operationally useful beyond a polished prototype.
- Be ready to explain the data flow, architecture, model choices, evaluation
  method, safety boundary, and one measured limitation. Never present a
  roadmap item as already implemented.
- Confirm with the event organizers which judging criteria, demo duration,
  internet requirements, and submission links apply; the recording alone
  cannot establish the current event rules.

## Reviewer setup and verification

1. Follow the local setup and deployment instructions in the root README and
   `DEPLOYMENT_GUIDE.md`.
2. Configure credentials only through environment variables or deployment
   secret storage. Never put API keys, service-role keys, or webhook
   signing secrets in the repository, screenshots, demo video, or prompts.
3. Configure the private Supabase service connection and a model provider
   before evaluating durable runs. Configure n8n URL and signing secret only if demonstrating webhook
   delivery.
4. Use the AgentOps control centre and `/api/agentops` routes to verify live
   behavior. Health or configuration status alone is not proof that a
   workflow, provider call, or webhook completed successfully.
5. Verify the public repository contains the intended submission guide and
   reviewable source before submitting its link.

### Validation status for this checkout

On 14 Dec 2026, type-checking and an isolated Windows production build passed;
the release is active on the local production task. The local and public health,
chat page, Paper Nest URL and its CSS/JavaScript assets returned HTTP 200. The
Chromium smoke run passed desktop/mobile login and registration navigation,
responsive-width, offline-recovery, auth/CSRF, microphone-worklet, service
worker, and public health checks. The focused routing, voice-response,
media-policy and deployment-status tests pass (38 tests). Local Whisper, Piper
and Ollama health endpoints responded successfully. A full-suite rerun on 15
Dec reports 129 failures across 27 files and 1,772 passing tests out of 1,901;
failures include Firebase-era auth mocks and retired model/domain assumptions,
while provider cases still need triage. The v10 voice routing fix passed 36
focused tests. In v11, a publish guard also ensures local website detection does
not publish unless the resolved action explicitly requests it; 66 focused build
policy/run tests passed. Neither authenticated Agent Builder
completion nor a real Gemini Live conversation was verified in this release
check. Do not describe every
feature as bug-free until the failing suites and representative signed-in
workflows pass.

## Current gaps to close before claiming full coverage

- Add and benchmark semantic/vector retrieval, broader entity/relationship
  coverage, and multi-hop graph retrieval before claiming full GraphRAG.
- Upgrade evaluation beyond substring checks with a versioned rubric, evidence
  citations, and a human-review path for ambiguous scores.
- Capture a real, reproducible demo run and record its run ID, measured
  latency/cost, and any manual baseline used for ROI.
- Confirm the public repository includes the latest reviewed changes and that
  no local-only endpoint or secret is committed.
