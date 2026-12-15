# QORVYNA

QORVYNA is an AI workspace for chat, agent-assisted project building,
operational visibility, and user-authorized app connections. The web app is
built with Next.js App Router, React, and TypeScript. Authentication and
application data use self-hosted Supabase Auth and PostgreSQL. Historical
`src/lib/firebase/*` imports are compatibility facades; Firebase is not the
active identity or database service.

## Product areas

- **Chat:** streaming model responses, conversation history, attachments,
  image support, voice input, and read-aloud controls.
- **Agent and Projects:** plan and execute project changes, inspect saved files,
  build/validate a preview, and use reviewed GitHub actions. A run is successful
  only when its actual validation and preview complete; never infer success
  from generated text alone.
- **AgentOps:** inspect execution traces, model/tool steps, token estimates,
  latency, estimated cost, and supported run controls. Cost and token estimates
  are not billing records.
- **App connections:** connect user-authorized services through the configured
  MCP/Activepieces integration. An item in the app catalog is not proof that a
  provider account is connected or that an action has succeeded.
- **Voice:** optional local Whisper transcription, a configured small model for
  replies, and Piper speech output. Gemini Live is a separate optional path.
- **Retrieval:** native lexical retrieval with explicit metadata graph
  expansion and bounded Agent follow-up. This is not vector search or full
  multi-hop GraphRAG.

## Architecture and code map

| Area | Main code |
| --- | --- |
| Web routes and API | `src/app/`, `src/app/api/` |
| Chat, Agent, Workspace | `src/components/`, `src/lib/server/build.ts` |
| Auth and session | `src/lib/auth/supabase-client.ts`, `src/lib/server/supabase-auth.ts`, `src/app/api/auth/` |
| Postgres document adapter | `src/lib/server/supabase-document-store.ts`, `src/lib/server/supabase-private.ts` |
| AgentOps | `src/lib/agentops/`, `src/app/api/agentops/`, `src/components/agentops/` |
| AI providers and routing | `src/lib/ai/` |
| RAG | `src/lib/server/rag.ts`, `src/lib/server/jina-reader.ts` |
| Connectors | `src/lib/server/mcp/`, `src/components/mcp/` |
| Voice | `src/components/voice/`, `src/app/api/voice/` |
| Product documentation | `src/content/docs.ts`, `docs/` |

## Local development

Use Node.js and the repository's package lockfile. Copy `.env.example` to
`.env.local` and configure the public Supabase URL/anon key and private
server-only Supabase Auth, REST, and service-role settings. Configure model
provider credentials through the existing secret storage or private server
environment. Never put real credentials in the repository or browser bundle.

```powershell
npm ci
npm run dev
```

Useful checks:

```powershell
npm run typecheck
npm test
npm run build
```

`npm run test:browser` runs a real Chromium smoke against an already-running
production server. Set `BROWSER_BASE_URL` to its origin. The smoke tests do not
log in or claim that authenticated Agent Builder and provider workflows have
been completed.

## Current verification status

On 14 Dec 2026, the self-hosted production site, public health endpoint,
desktop/mobile browser smoke, focused routing/voice/media tests, local
Whisper/Piper/Ollama health endpoints, TypeScript check, and isolated production
build were verified. On 15 Dec, release v9 added the public AgentOps guide and
corrected the storage warning; v10 made local Whisper opt-in by endpoint
configuration while preserving hosted-provider fallback. Local/public health,
docs, and desktop/mobile browser smoke were rechecked. Agent health reported
Arena AI `glm-5p3` during the 14 Dec check.
On 15 Dec, v11 changed local website detection so it starts the isolated runtime
without publishing unless the resolved request explicitly asks to publish;
the preview/publish regression checks and browser smoke passed. Release v12
publishes that explicit preview/publish boundary in `/docs/projects`.
These checks do not establish a successful signed-in Agent build, a complete
spoken Bengali conversation, full MCP provider authorization, or a green full
test suite.

The latest full test run on 15 Dec 2026 reported 1,772 passing and 129 failing
tests out of 1,901 across 27 test files. Failures include Firebase-era
auth mocks, retired model-routing assumptions, old domain expectations, and
provider cases that still need independent triage. See
[`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) for the current
evidence and judging-safe claims.

## Submission and demo material

- [`docs/AGENTOPS_SUBMISSION_GUIDE.md`](docs/AGENTOPS_SUBMISSION_GUIDE.md)
  describes implemented AgentOps behavior and its limits.
- [`docs/CONGRESS_VIDEO_PITCH.md`](docs/CONGRESS_VIDEO_PITCH.md) includes the
  three-minute submission structure and recording gates. The existing video
  remains unchanged; do not show an unverified Agent build as successful.
- [`docs/specs/baseline/README.md`](docs/specs/baseline/README.md) indexes the
  as-built technical baselines.

Do not invent user counts, ROI, token savings, success rates, or production
SLAs. Clearly label estimates and show external integrations only after the
exact demonstrated action completes successfully.
