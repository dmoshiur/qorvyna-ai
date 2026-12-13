<p align="center">
  <img src="public/brand/qorvyna-logo-dark.png" alt="QORVYNA — One Intelligence. Infinite Possibilities." width="420" />
</p>

# QORVYNA

**ONE INTELLIGENCE. INFINITE POSSIBILITIES.**

QORVYNA is a technology platform built around one assistant, **QORVYNA AI**:

- **AI** — chat, study, research and writing in English and Bangla, with voice
  input, file and image attachments, and exports (PDF, DOCX, XLSX, CSV).
- **Agents** — an Agent that plans, writes, validates, builds and publishes real
  projects, with a file workspace, live preview and review-before-push GitHub
  commits.
- **AgentOps** — observe real agent executions, inspect OpenTelemetry traces,
  govern risky tool actions, stop runaway loops, and compare evaluation and
  workflow economics. The evidence, data flow, limits, and demo path for the
  CloudCamp AgentOps project are in [`docs/AGENTOPS_SUBMISSION_GUIDE.md`](docs/AGENTOPS_SUBMISSION_GUIDE.md).
- **IoT** — pairing and control of ESP32 boards and companion phone, watch and
  desktop apps.
- **Automation** — scheduled tasks run by a separate worker.
- **Cloud** — hosting for what the Agent builds, with versions and rollback.
- **Developers** — project workspace, ZIP export and GitHub integration; the HTTP
  API used by the web and native apps is documented in `API_DOCUMENTATION.md`.
- Cyber-safety tools from the product's origin remain: screenshot scanner, scam
  library and reporting, courses with certificates, family supervision, and an
  admin console with role-based permissions.

Robotics is part of the QORVYNA direction and is **planned**; no robotics
feature exists in this repository yet.

QORVYNA AI is a product of [OKGS](https://okgs.info) and is designed for
users aged 11–17. It runs on **Firebase (Auth + Firestore)**, **Cloudinary** for
private media and **Groq** for language models. Provider keys and GitHub tokens
never reach the browser or a prompt.

> **Renamed from MATRIX.** QORVYNA is the new name of the platform previously
> called MATRIX (and, earlier, THAMJJ13.TOP Cyber Safety AI). Accounts, data,
> installed apps and published sites are unaffected; some internal identifiers
> intentionally still say `matrix`. See
> [docs/REBRAND_MIGRATION.md](docs/REBRAND_MIGRATION.md) and
> [CHANGELOG.md](CHANGELOG.md).

| Read this | For |
|---|---|
| [docs/AI_IDENTITY_AND_EXECUTION.md](docs/AI_IDENTITY_AND_EXECUTION.md) | How the assistant identifies itself, answers "which model are you?", and why a request for real work is executed or parked for approval instead of being answered in prose |
| [docs/BRAND.md](docs/BRAND.md) | Name, logo, colours, generated artwork |
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) | How the styles are layered, the type scale, shared primitives, development previews |
| [docs/REBRAND_MIGRATION.md](docs/REBRAND_MIGRATION.md) | What the rename changed, what it kept, optional environment clean-up |
| [docs/MULTI_MODEL.md](docs/MULTI_MODEL.md) | The model pool and how a request is split across models |
| [.specify/memory/constitution.md](.specify/memory/constitution.md) | The project principles every feature plan is checked against |
| [docs/specs/baseline/README.md](docs/specs/baseline/README.md) | As-built baseline specs: what exists, what is partial, what is planned |
| [docs/AGENTOPS_SUBMISSION_GUIDE.md](docs/AGENTOPS_SUBMISSION_GUIDE.md) | AgentOps problem, architecture, data flow, current evidence, limits, and demo sequence |
| [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md), [API_DOCUMENTATION.md](API_DOCUMENTATION.md), [mobile/README.md](mobile/README.md) | Deploying, the HTTP API, the Android and Wear OS apps |

---

## Table of contents

1. [Stack](#stack)
2. [Architecture](#architecture)
3. [Repository layout](#repository-layout)
4. [Firebase setup (new project → prod)](#firebase-setup-new-project--prod)
5. [Quick start (local)](#quick-start-local)
6. [Deploy to production](#deploy-to-production)
7. [Environment variables](#environment-variables)
8. [Firestore data model](#firestore-data-model)
9. [AI pipeline](#ai-pipeline)
   · [Identity and model transparency](#identity-and-model-transparency)
   · [Chat answers, the Agent executes](#chat-answers-the-agent-executes)
   · [Sandbox execution (Daytona)](#sandbox-execution-daytona)
10. [Context-aware UI & intent-driven responses](#context-aware-ui--intent-driven-responses)
11. [Security model](#security-model)
12. [Admin roles & permissions](#admin-roles--permissions)
13. [Testing](#testing)
14. [Production security checklist](#production-security-checklist)
15. [Fakes-free behavior & health](#fakes-free-behavior--health)
16. [Troubleshooting deployments](#troubleshooting-deployments)
17. [Internationalization](#internationalization)
18. [Migration notes (Supabase → Firebase)](#migration-notes-supabase--firebase)
19. [Spec-Driven Development with GitHub Spec-Kit](#spec-driven-development-with-github-spec-kit)

---

## Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| Design | Brand defined once in `src/lib/brand.ts`; logo, favicons and app icons generated from vector geometry (`npm run brand:assets`). Tokens in `src/styles/tokens.css`: navy ground, blue primary, cyan-to-violet gradient; dark theme by default, light theme and optional theme templates. Inter for text, lucide icons, a static background glow (no animation). See [docs/BRAND.md](docs/BRAND.md) and [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) |
| Database | **Cloud Firestore** (single source of truth — no other database) |
| Auth | **Firebase Auth** (email/password, Google, Facebook, TOTP MFA) with server-verified **session cookies** for SSR |
| Storage | **Cloudinary** (free tier) — server-signed uploads, private (authenticated) assets only |
| Authorization | Firestore **security rules** + a server-side RPC layer (`src/lib/server/rpc.ts`) that ports every Postgres `SECURITY DEFINER` function |
| Backend/API | Next.js route handlers (Node runtime, Admin SDK) |
| AI | Language models served by **Groq**, with optional Cloudflare Workers AI. **GPT OSS 120B** (`openai/gpt-oss-120b`) is the default and the coordinator; the other registered models (`src/lib/ai/models/registry.ts`) join a user's model pool only when Groq's live model list offers them to the account. Model IDs are written only in `src/lib/ai/model.ts` and the registry. Speech-to-text is Whisper; image generation is a separate media service |
| i18n | English + Bangla dictionaries (architecture ready for more) |
| Tests | Vitest — 99 suites: AI pipeline, identity, execution routing, build pipeline, PII, classification, exports, PDF engine, security, RBAC, rename compatibility |

The Firebase service account, AI provider keys, GitHub OAuth secret and encrypted GitHub access tokens exist **only server-side** and are never exposed to the browser.

---

## Architecture

```
Browser
  ├─ Firebase JS SDK ── sign-in (password / Google / Facebook / TOTP MFA)
  │      └─ idToken → POST /api/auth/session → httpOnly `__session` cookie (5 d)
  ├─ /api/upload-signature → signed Cloudinary grant → direct upload
  │      (private screenshots & ID docs — owner-folder-bound, image-only, ≤8 MB)
  └─ fetch /api/ai (chat + scan, SSE streaming)   ← session-cookie authenticated
                     │
Next.js server (any Node host / Firebase App Hosting)
  ├─ middleware.ts      edge routing only (unverified cookie presence check)
  ├─ Server components  Admin SDK + `src/lib/server/queries.ts` (scoped by verified uid)
  ├─ /api/rpc           ALL mutations — ports of the Postgres RPC layer
  │                      (ownership checks, validation, RBAC, audit, security events)
  ├─ /api/ai            AI gateway: rate limit → PII redaction → domain/safety
  │                      classification → RAG → model pool → validation.
  │                      Answers in words only; never writes project files
  ├─ /api/build         the Agent's build pipeline: plan → write files →
  │                      validate → build → publish, streamed as a stored run
  ├─ /api/upload-signature  one-shot signed Cloudinary upload grants
  ├─ /api/account/*     data export (GDPR-style) + self-service deletion w/ re-auth
  └─ /api/auth/session  session-cookie minting + user provisioning
                     │
Firebase (Admin SDK bypasses rules ONLY server-side)
  ├─ Auth               users, MFA factors, custom claims (admin)
  └─ Firestore          30+ collections (see data model)

Cloudinary (free tier)
  └─ Private images     security-screenshots/{uid}/…, identity-documents/{uid}/…
                        (authenticated assets — bytes only via server-signed URLs)
```

Key invariants (unchanged from the Supabase edition):

- **Every write goes through the server.** Browser Firestore rules deny all writes; `quiz_answers`,
  `audit_logs`, `ai_*` collections are not even client-readable. Clients can never fake a quiz score,
  an assistant message, or an audit entry.
- **The server is the only path to an AI provider.** PII is redacted before anything leaves the server.
  Provider accounts can be added by an admin at runtime (Admin → AI) or by environment variables;
  failures return honest error codes — never a fabricated reply.
- **Words and work are separate.** `/api/ai` answers; only `/api/build` changes a project. A request for
  real work asked in a chat mode waits for one tap of approval instead of being answered in prose, and
  every run ends in a stated outcome taken from its record
  ([docs/AI_IDENTITY_AND_EXECUTION.md](docs/AI_IDENTITY_AND_EXECUTION.md)).
- **GitHub never auto-pushes.** Agent output becomes a reviewable file set; the user chooses a repository,
  branch and commit message, confirms review, and then one atomic commit is created. OAuth tokens are
  AES-256-GCM encrypted at rest and never sent to an AI provider.
- **No demo mode.** Missing configuration renders honest error screens, never fake data.

---

Final-round operational status: see [audit and plan](docs/FINAL_ROUND_PLAN.md),
[provider routing](docs/AI_PROVIDER_ROUTING.md), [GitHub integration](docs/GITHUB_INTEGRATION.md),
[backup and recovery](docs/BACKUP_AND_RECOVERY.md), and [known limitations](docs/KNOWN_LIMITATIONS.md).
Existing production host and native identifiers have not been migrated to `qorvyna.online`.

---

## Repository layout

```
src/
  app/                     Next.js App Router (pages + API routes)
    api/ai/                AI gateway (chat, scan, health) — SSE streaming
    api/build/             Agent build pipeline (plan → files → validate → publish)
    dev-preview/           development-only previews (unavailable in production)
    api/rpc/               typed server mutations (the RPC layer port)
    api/auth/session/      session cookie mint/refresh/clear
    api/upload-signature/  one-shot signed Cloudinary upload grants
    api/account/           export + delete (with password re-auth)
    api/health/            honest service health for uptime checks
  components/              app shell, chat, scanner, courses, admin panel, settings…
  lib/
    firebase/              client SDK (Auth/Firestore), Admin SDK, session cookies
    server/                rpc.ts (Postgres function ports) + queries.ts (page reads)
    brand.ts               the one definition of name, tagline, colours, assets
    ai/                    model.ts + models/registry.ts: model IDs and the pool;
                           identity.ts: who the assistant is and what runs it;
                           build-intent.ts + execution-policy.ts: is this real
                           work, and where may it run; task-outcome.ts: how it
                           ended; prompts, PII redaction, Agent file parser
    deploy/                build-run state machine, validation, hosting provider
    server/github.ts       encrypted OAuth token store + atomic Git push
    server/cloudinary.ts   signed upload grants, private downloads, user asset wipe
    client/api.ts          browser helper: rpc(), mintSessionCookie(), uploads
    data.ts, env.ts        server data core + centralised env
  middleware.ts            edge routing guard
firestore.rules            security rules (RLS port)
firestore.indexes.json     composite indexes
scripts/generate-brand-assets.mjs   every logo, favicon and app icon (npm run brand:assets)
scripts/seed.mjs           seeds Firestore from seed/0007_seed.sql
scripts/set-admin.mjs      promote a user to an admin role (+ custom claim)
scripts/daytona-example.mjs  Daytona sandbox smoke test (npm run daytona:example)
seed/0007_seed.sql         seed source of truth (original SQL seed)
mobile/matrix_app, mobile/matrix_wear   Flutter apps for Android and Wear OS
src-tauri/                 Tauri desktop shell
apphosting.yaml            Firebase App Hosting backend config
firebase.json              deploy config (rules, indexes, hosting, emulators)
```

---

## Firebase setup (new project → prod)

1. **Create the project** at [console.firebase.google.com](https://console.firebase.google.com)
   (Analytics optional). Note the **project id**.
2. **Register a Web app** (Project settings → Your apps → `</>`) and copy the config values —
   they become the `NEXT_PUBLIC_FIREBASE_*` env vars.
3. **Authentication** → Get started → enable:
   - **Email/Password** (leave "Email link" off),
   - **Google** and/or **Facebook** (for the OAuth buttons),
   - **Multi-factor authentication → TOTP** (for 2FA), and add your domain under
     **Authorized domains** (localhost is already there; add your deploy domain later).
   - Templates → customize the verification/reset emails if you like (they carry the
     `/verify` and `/reset-password` handlers automatically).
4. **Firestore Database** → Create database → **Production mode** → pick a region.
5. **Cloudinary** (free account — replaces Firebase Storage, which now requires
   the paid plan): create an account at [cloudinary.com](https://cloudinary.com),
   copy the **Cloud name**, **API key** and **API secret** from
   Dashboard → Settings → API keys. Nothing else to enable — uploads are signed
   by this app and stored as private assets.
6. **Service account** (Project settings → Service accounts → *Generate new private key*):
   take `client_email` and `private_key` from the JSON → `FIREBASE_CLIENT_EMAIL` /
   `FIREBASE_PRIVATE_KEY` env vars (keep the `\n` escapes on hosts like Render/Vercel).
   On Firebase App Hosting / Cloud Run / GCE you can skip this — Application Default
   Credentials are used automatically.
7. **Deploy rules (+ optional indexes):**
   ```bash
   npm run deploy          # firestore rules (+ the performance indexes)
   ```
   The app itself never requires composite indexes (all reads use
   equality-only filters with in-memory ordering), so this step only deploys
   the **security rules** — the indexes in `firestore.indexes.json` are an
   optional performance extra for large datasets.
8. **Seed the content** (countries, scam library, 7 courses, admin RBAC):
   ```bash
   npm run seed
   ```
9. **Make yourself an admin** (after signing up once in the app):
   ```bash
   npm run set-admin you@example.com super_admin
   ```

## Quick start (local)

```bash
npm install
cp .env.example .env.local   # fill in the Firebase values from the setup above
npm run seed                 # seed Firestore
npm run dev                  # http://localhost:3000
```

Optional — run Firebase against local emulators (no cloud project needed;
Cloudinary still needs real credentials for uploads):
```bash
npm run emulators            # auth :9099, firestore :8080, UI :4000
# in another shell, with the emulator env set:
FIRESTORE_EMULATOR_HOST=localhost:8080 FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 \
NEXT_PUBLIC_FIREBASE_API_KEY=demo NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-matrix-ai \
npm run seed && npm run dev
```

## Deploy to production

**Option A — Firebase App Hosting (recommended, fully on Firebase):**
requires the Blaze plan (a card on file; the free tier still covers this app comfortably).
```bash
npm i -g firebase-tools
firebase login
firebase experiments:enable webframeworks   # for `hosting.source` in firebase.json
firebase use --add                           # pick your project
firebase deploy                              # app + rules + indexes in one shot
```
(Or create a backend in the console with **App Hosting** and connect the repo —
`apphosting.yaml` configures runtime + env/secrets.)

**Option B — any Node host (Render, Railway, Fly, Docker…):**
`npm ci && npm run build && npm start` with the env vars from `.env.example`
(`render.yaml` is provided for Render). Health check: `GET /api/health`.

**Option C — Vercel:** import the repo, set the same env vars, deploy.

Whichever you choose, remember to:
- add your domain to Firebase Auth → Settings → Authorized domains,
- run `npm run deploy` once so the Firestore security rules exist in the
  Firebase project (composite indexes are optional — see
  [Troubleshooting deployments](#troubleshooting-deployments)).

---

## Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_API_KEY` | client + server | Firebase web config (public by design) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | client | Firebase web config |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | client + server | Firebase project id |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` / `..._APP_ID` | client | Firebase web config |
| `NEXT_PUBLIC_APP_URL` | client + server | canonical URL for links/emails (not used as a redirect target). Must be a host that is actually attached to the Render service |
| `FIREBASE_CLIENT_EMAIL` | server only | Admin SDK service account |
| `FIREBASE_PRIVATE_KEY` | server only | Admin SDK private key |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | server only | Private image and authenticated voice storage |
| `GROQ_API_KEY` | server only | Every language model (GPT OSS 120B by default; others only when Groq offers them to the account) and Whisper speech-to-text |
| `GPT_OSS_API_KEY` + `GPT_OSS_BASE_URL` | server only | Optional dedicated OpenAI-compatible endpoint serving the same GPT OSS 120B model instead of Groq (not a fallback) |
| `GROQ_AUDIO_MODEL` | server only | Optional STT model (`whisper-large-v3-turbo` by default; `whisper-large-v3` for accuracy-sensitive multilingual recordings) |
| `OPENAI_API_KEY` / `OPENAI_AUDIO_MODEL` | server only | Optional second speech-to-text service (`whisper-1` default). Speech only — never used for text generation |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | server only | GitHub OAuth App for Agent-mode repository access |
| `GITHUB_TOKEN_ENCRYPTION_KEY` | server only | Encrypts GitHub tokens at rest (32+ random characters) |
| `GITHUB_OAUTH_CALLBACK_URL` | server only | Exact OAuth callback (`https://host/api/github/callback`) |
| `IDENTITY_PEPPER` | server only | HMAC pepper for birth-certificate numbers (32+ chars). Missing → identity submit fails honestly |
| `ADMIN_BOOTSTRAP_KEY` | server only | One-time key for `/admin/setup` to create the first super_admin |
| `QORVYNA_TRUST_PROXY_HEADERS` | server only | Optional. `true` also accepts the origin named by the proxy's `X-Forwarded-Host` / `-Proto` headers in same-origin checks. Only behind a proxy that overwrites them |
| `QORVYNA_ANDROID_APK_URL` / `QORVYNA_ANDROID_APK_SHA256` | server only | Optional. Where the phone app downloads its update, and its checksum |
| `QORVYNA_MODEL_TPM_<KEY>` | server only | Optional. Tokens-per-minute scheduling budget for one model of the pool, e.g. `QORVYNA_MODEL_TPM_QWEN3_32B` |
| `QORVYNA_WORKER_TARGET_URL` | automation worker | The deployed URL the automation worker calls |

Every `QORVYNA_…` setting is also read under its former `MATRIX_…` name, so a deployment configured before
the rename needs no change; if both are set the new name wins. The complete annotated list is in
[`.env.example`](.env.example).

## Firestore data model

Snake_case collections mirror the original tables. Timestamps are Firestore
`Timestamp`s; date-of-birth is an ISO `YYYY-MM-DD` string.

| Area | Collections |
|---|---|
| Identity | `profiles/{uid}`, `user_security_settings/{uid}`, `guardian_consents/{uid}`, `identity_verifications`, `countries/{ISO-2}` |
| Chat | `conversations` + `conversations/{id}/messages`, `conversation_summaries/{conversationId}`, `user_memories`, `attachments`, `security_analyses` |
| Learning | `courses`, `course_modules`, `lessons`, `quizzes`, `quiz_questions` (options embedded **without** the correct flag), `quiz_answers` (server-only correct answers), `quiz_attempts`, `course_progress/{uid}_{lessonId}`, `certificates/{uid}_{courseId}`, `certificate_verification` |
| Scam library | `scam_categories`, `scam_articles`, `scam_reports`, `reporting_resources`, `document_chunks` (RAG knowledge) |
| Security & integrations | `notifications`, `security_events`, `user_sessions`, server-only `github_connections` (encrypted token) |
| Admin | `admin_roles`, `admin_permissions`, `admin_role_permissions/{role}__{perm}`, `admin_role_assignments/{uid}`, `admin_access_grants`, `audit_logs` |
| AI ops | `ai_usage_logs` (rate limits + usage), `ai_safety_events` |

Quiz options deliberately ship without `is_correct` (the port of the old
`quiz_options_public` view); grading happens server-side in `/api/rpc` using
`quiz_answers` — scores can never be faked client-side.

## AI pipeline

`/api/ai` (port of the `ai-gateway` edge function, spec §24):

```
Auth → Rate limit (ai_usage_logs: 20/min · 300/day chat; 5/min · 50/day scan)
     → PII detection/redaction (never sent to an AI provider)
     → Broad task/coding detection + cyber-safety classification
     → Prompt construction (system + rolling summary + last 8 messages + safe memories)
     → RAG retrieval (document_chunks + scam articles + lessons + reporting resources)
     → The user's model pool (GPT OSS 120B by default and as coordinator).
       A short request, or a pool of one, is a single call; otherwise
       specialists work in parallel and the coordinator writes one answer.
       A model that fails or is rate-limited is replaced by the next suitable
       one; if none can do it the real error is returned — never a
       fabricated reply. See docs/MULTI_MODEL.md.
     → streaming or structured Agent artifacts + output validation + PII-leak filter
     → Store allowed response → usage/safety logs
```

Voice messages use browser MediaRecorder and an AnalyserNode-backed Canvas in the existing
composer. Stop uploads an authenticated private Cloudinary recording, transcribes it with
Whisper speech-to-text (Groq, then OpenAI if configured), and
sends its transcript to GPT OSS 120B as text in the same conversation. Firestore
`chat_audio_assets` stores duration, real waveform samples, detected language,
transcription status, and atomic conversation/message linkage; retry uses the stored
asset without duplicating uploads. New-format unattached drafts older than a day are
cleaned opportunistically. The recording cap is ten minutes / 24 MB; longer inputs
must be split by the user (arbitrary byte slicing would corrupt compressed audio).
Actual language accuracy and mobile device codec support require live-provider/device tests.

`POST { action: "health", mode?: "agent" }` is unauthenticated and performs a real reachability check for the selected provider. `/api/health` reports Chat, Code, and Agent health independently; Agent reports only the configured Arena main gateway and is `not-configured` when that route is absent.

### Identity and model transparency

The assistant is **QORVYNA AI** in every mode and language. Asked who it is, it answers with the brand's
sentence (`IDENTITY_STATEMENT` in `src/lib/ai/identity.ts`). Asked which model or provider powers it, it
answers from the routing the request really used — by default *GPT OSS 120B (`openai/gpt-oss-120b`), an
open-weight model published by OpenAI, served by Groq* — and says QORVYNA did not create that model. Nothing
about the model is typed into a prompt by hand.

Standalone identity questions are answered by the gateway without a model call; the same facts are part of
every system prompt. Robotics appears in the introduction because it is part of the ecosystem, and is marked
`planned` in `src/lib/brand.ts`: the assistant is told to say it is not available yet.

### Chat answers, the Agent executes

`/api/ai` never changes a project. `detectBuildIntent` decides whether a message asks for real work (build,
change, fix, publish) — in English, Bangla and Banglish — and then:

| Asked in | Result |
|---|---|
| Agent mode | The build pipeline runs it and streams its real stages |
| A chat mode | Nothing is sent to the model. An **Awaiting approval** card offers *Run with Agent* or *Answer in chat instead* |
| `/api/ai` in Agent mode | `409 AGENT_RUNTIME_REQUIRED`; the browser starts the pipeline with the same request |

Every run ends as **Completed**, **Failed**, **Blocked** or **Awaiting approval**, derived from the stored
run and never from the model's own account of what it did. A chat reply that claims project work with no run
behind it is labelled **Text only**. Details and the full reasoning:
[docs/AI_IDENTITY_AND_EXECUTION.md](docs/AI_IDENTITY_AND_EXECUTION.md).

### Sandbox execution (Daytona)

Code and shell commands that the chat/Agent flows execute for users run in **[Daytona](https://www.daytona.io)
Cloud Sandboxes** (`@daytona/sdk`), never on the host. Each run creates an **ephemeral** sandbox, executes,
then deletes it — nothing lingers and no billable sandbox is left behind. Sandbox language is TypeScript,
JavaScript or Python; output is scanned for secrets (`scrubSecrets` + the API key itself) before it reaches
a user, and every action is written to `audit_logs`.

| Concern | Where |
|---|---|
| SDK client, credentials, code/command execution | `src/lib/server/daytona.ts` |
| Governed per-user execution for chat/Agent (lease, TTL, allowlist, network blocked) | `src/lib/server/conversation-sandbox.ts` |
| HTTP API (status, configure, disconnect, code_run, exec) | `src/app/api/daytona/route.ts` |
| Admin panel UI (Admin → AI configuration → Sandbox) | `src/components/daytona-connection.tsx` |

Configuration is **system-wide**: an admin saves one API key in the admin panel (encrypted at rest with
AES-256-GCM) or provides it through env. Regular users execute code through it but never see or set the key.

```
# Server-side env (alternative to the admin panel key):
DAYTONA_API_KEY=dtn_...
DAYTONA_TARGET=us                            # optional region
DAYTONA_API_URL=https://app.daytona.io/api   # optional custom endpoint; server only
```

SDK note: in `@daytona/sdk` 2.x the sandbox-management methods (`create`, `get`, `delete`) moved from the
root client to the `v0` namespace — `daytona.v0.create(...)`. `openDaytonaSdk()` in
`src/lib/server/daytona.ts` resolves that transparently; `conversation-sandbox.ts` uses the `v0` client
(`RootOnlyClientV0`) directly. Standalone smoke test (create → run code → shell → upload → delete):

```
DAYTONA_API_KEY=dtn_... npm run daytona:example
```

## Context-aware UI & intent-driven responses

The chat surface is **minimal by default, intelligent when needed, powerful on
demand**. Capabilities exist in the system, but the interface only reveals the
ones the user's message actually asked for:

```
USER INTENT → CAPABILITY SELECTION → EXECUTION → CONTEXTUAL UI
```

| Layer | Module | Responsibility |
| --- | --- | --- |
| Intent detection | `src/lib/ai/intent.ts` | `detectIntent()` classifies one message into `CHAT · EXPORT · IMAGE_GENERATION · AGENT_TASK · CODE · RESEARCH · STUDY · HEALTH · FORMAT_CLARIFY`, plus the requested artifact (`NONE · PDF · DOCX · CSV · XLSX · JSON · TXT · MARKDOWN · CODE · IMAGE · …`). `analyzeContent()` reads the reply (code fence, table, JSON, sources, flashcards) and `planResponseActions()` decides which actions are valid for it. |
| Capability selection | `selectCapability()` / `effectiveMode()` | Chooses the gateway action (`chat · image · agent · orchestrate`) and the mode sent for that one message — an explicit image or agent request in General mode upgrades only that request, never the whole UI. |
| Artifact lifecycle | `src/lib/ai/artifacts.ts` | `Not Requested → Requested → Generating → Ready → Available`. The transition helpers refuse to skip a step, so an artifact can never be shown as available before it was asked for. Also holds the execution state and the **whitelisted** activity lines (no chain-of-thought is ever rendered). |
| File building | `src/lib/export/response-export.ts` + `src/lib/export/zip.ts` | Real PDF pages (paginated, correct xref), zipped OOXML `.docx` and `.xlsx`, CSV from detected tabular data, JSON extraction, Markdown/TXT. A format that the content cannot honestly produce returns `null` instead of an empty file. |
| Rendering | `src/components/assistant-message.tsx`, `chat-client.tsx` | Every panel is mounted conditionally from that state — nothing is painted and then hidden with CSS. |

What the user sees:

- **Normal chat** — the message, the reply, and `Copy · Regenerate · More ▾`. No
  export bar, no sandbox, no analytics, no reasoning panel.
- **`More ▾`** — only actions valid for that reply (Listen, Export, Report, …).
  `Export` opens an inline *Export as* row listing formats that fit the content:
  CSV appears only for tabular data, JSON only for structured data.
- **Explicit export** ("turn this into a PDF") — `PDF requested → Generating PDF…
  → ✓ PDF ready [Open] [Save]`. `pickArtifactContent()` resolves what "this"
  refers to (the previous answer for an acknowledgement, the reply's own table
  for a CSV request).
- **Ambiguous request** ("make a report") — a normal answer plus a minimal
  `What format would you like? [PDF] [DOCX] [Markdown]`. Never four files at once.
- **`don't export`** — export is removed from the actions and the More menu.
- **Image request** — `Preparing image… → Together AI → ✓ Image ready` with
  `Save · Regenerate · Edit prompt`. Ordinary messages never trigger generation.
- **Agent task** — the stage list while it runs, then one collapsed line
  (`Agent task completed [View]`). Performance numbers live behind
  `Activity ▾ → Performance ▾`, and plain chat records no execution trace at all.
- **Code answer** — `Copy code · Run · Explain` (Run only when a workspace or
  project really exists); the full workspace opens only for real project files.
- **Top bar** — `[Mode ▾] [Model ▾] … ● Ready [Settings ▾]`; strategy, auto-read,
  demo mode and routing detail are inside Settings.
- **Mobile** — one visible action plus `More ▾`, collapsed agent/activity panels.

Review it without credentials at `/dev-preview/chat` (dev builds only, mocked
gateway, same components and same intent logic; 404 in production).

## Security model

- **Session cookies**: the browser signs in with the Firebase client SDK, then the
  ID token is exchanged for a signed httpOnly `__session` cookie (5 days) —
  server components and every API route verify it with the Admin SDK.
- **Server-side authorization**: `src/lib/server/rpc.ts` re-checks ownership,
  RBAC permissions, audit logging and security events on every mutation —
  the direct port of the old `SECURITY DEFINER` functions.
- **Rules as the outer wall**: browsers can read only their own documents and
  public content; every client write is denied; `quiz_answers`, `audit_logs`,
  `admin_access_grants`, `ai_safety_events`, `certificate_verification` are
  server-only.
- **Private image storage (Cloudinary)**: uploads require a server-signed
  grant that pins the exact folder (`…/{uid}/`) and public_id; assets are
  stored as *authenticated* (not public) and their bytes are only reachable
  through server-signed URLs; the scan endpoint re-validates magic bytes,
  type and dimensions; account deletion wipes the user's folders.
- **Sensitive profile columns** (`date_of_birth`, `age_verified*`) change only via
  `complete_profile` / `review_identity_verification` — never direct writes.
- **Privileged admin access** to user conversations requires a reason, a
  time-limited grant (1–168 h) and an audit entry (`request_admin_access`).
- **Account deletion** requires password re-authentication, then removes storage,
  Firestore data, an audit row, and the Auth user.

## Admin roles & permissions

Seeded by `npm run seed` (see `seed/0007_seed.sql`):

| Role | Highlights |
|---|---|
| `super_admin` | everything |
| `security_admin` | verification/consent review, security events, reports, AI logs, privacy access |
| `content_admin` | scam library, courses, resources |
| `support_admin` | user lookups, report triage, consent review |
| `auditor` | read-only audit + AI-safety access |

Promote/demote with `npm run set-admin <email> [role|none]`. The Firestore
assignment applies immediately; the `admin` custom claim (used by rules +
middleware) activates on the user's next sign-in/token refresh.

### AI provider configuration

`super_admin` accounts can configure the AI provider from **Admin → AI provider
& usage**. The endpoint (OpenAI-compatible base URL or a full
`.../chat/completions` URL), model ID and API key are saved server-side in
Firestore `system_settings/ai_provider` and take effect on the next request —
no code deploy or restart. Only a masked key status (last four characters) is
returned to the browser. If nothing is saved, or the provider is disabled, the
Chat defaults to configured OSS 120B; Agent selects the best eligible configured
tool-capable model, with automatic fallback on verified model/provider outages.
Model preferences are stored separately per mode under `user_security_settings`.

## Testing

```bash
npm test             # vitest, 99 suites
npm run typecheck    # tsc --noEmit
npm run build        # production build
```

Suites added with the QORVYNA change:

- `tests/ai-identity.test.ts` — the identity sentence, model facts built from the real routing, the identity
  block in every system prompt, the gateway answering identity questions without a model call.
- `tests/execution-routing.test.ts` — which requests are real work (English and Bangla), the approval
  hand-off, `409` rerouting, outcome resolution and the "Text only" label.
- `tests/rebrand-compat.test.ts` — old and new file blocks both parse, `window.MATRIX_ENV` alias, settings
  read under both names.

### Development previews

In development these pages render the real components against sample data, so the interface can be reviewed
without a Firebase project. They are unavailable in production (signed-out visitors are sent to sign-in, signed-in ones get a 404) and are not linked from the app.

```bash
# placeholder values are enough: the previews never contact Firebase
NEXT_PUBLIC_FIREBASE_API_KEY=demo NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-matrix-ai npm run dev
```

| Page | Shows |
|---|---|
| `/dev-preview/chat` | The chat interface with a mock gateway: replies, exports, images, identity answers, the approval card, and runs that end completed, failed and blocked |
| `/dev-preview/app` | The signed-in frame (sidebar, top bar, mobile navigation), the security overview, and every shared primitive |
| `/dev-preview/admin` | The admin console |
| `/dev-preview/certificate` | The certificate document |

The context-aware UI is covered by four suites:

- `tests/intent.test.ts` — the spec's intent examples (`hi` → `CHAT/NONE`, "turn
  this into a PDF" → `EXPORT/PDF`, "generate an image…" → `IMAGE_GENERATION`,
  multi-step requests → `AGENT_TASK`, ambiguous "make a report" → format choice)
  plus content analysis and action planning.
- `tests/artifacts.test.ts` — the artifact lifecycle refuses to skip a step,
  activity lines never leak un-whitelisted text, and `pickArtifactContent()`
  resolves what an export request refers to.
- `tests/response-export.test.ts` — the built files are real: PDF pagination and
  xref offsets, zipped DOCX/XLSX packages readable entry by entry, CSV quoting,
  and "no spreadsheet out of prose".
- `tests/chat-render.test.ts` / `tests/contextual-ui.test.ts` — render the real
  component tree and assert what a user sees for each spec test case, and that
  the panels stay unmounted (not CSS-hidden) by default.

## Production security checklist

- [ ] Firestore + Storage deployed from this repo (`npm run deploy`)
- [ ] Auth providers enabled; unnecessary ones disabled; MFA (TOTP) on
- [ ] Deploy domain added to Auth → Authorized domains
- [ ] Service account key set **only** as server env (never `NEXT_PUBLIC_*`)
- [ ] `npm run seed` + `npm run set-admin` run exactly once
- [ ] `GET /api/health` wired to an uptime monitor
- [ ] Backup policy enabled (Firestore → scheduled exports; Cloudinary → account backups)

## Fakes-free behavior & health

If Firebase env vars are missing/invalid, the app renders honest
"Server problem — service not configured" screens and `/api/health` returns
`503 {"ok":false,"firebase":"not-configured",...}`. With credentials present it
performs live checks (Firestore, Cloudinary, configured AI provider and environment fallback
reachability) — never a cached lie.

**Health checks verify the real thing.** An AI provider is reported
`online` only after a request that proves it:

- dedicated GPT OSS 120B endpoint (`GPT_OSS_BASE_URL`) → a **real 1-token
  `/chat/completions` call against the model** (results cached 60 s for
  successes / 5 s for failures so the UI poller cannot hammer quotas). A
  `GET /models` check is NOT used there: many proxies answer it `200`
  **without any valid key**.
- Groq → `GET /models` with the API key (Groq's `/models` requires a valid
  key, so it is an honest signal).

### Structured error logging & end-to-end probe

Every AI-gateway failure is logged server-side as structured JSON with no
secrets and no message contents: `event` (`ai_provider_failure` /
`ai_gateway_failure`), `timestamp`, `route`, `provider`, `model`, `httpStatus`,
`errorType`, `requestId` (echoed to the browser as the `X-QORVYNA-Request-ID`
header and shown in the UI failure detail as a short reference), and a
sanitized `detail`. Grep your host logs by `event` or `requestId`.

To verify a deployment end-to-end (real sign-up, session mint, Chat request,
streaming request and Agent request — the exact browser flow):

```bash
node scripts/probe-ai.mjs https://your-deployment.example.com
```

The probe prints each HTTP status and QORVYNA's own response JSON, including
the specific error codes the UI maps to user-visible copy. Error-code → UI-copy
map lives in `src/lib/api-errors.ts`; storage failures are reported honestly as
`CHAT_STORAGE_UNAVAILABLE` ("Chat storage unavailable") and never as a fake
"could not connect to the AI service".

## SEO & Google Search Console

- `/sitemap.xml` and `/robots.txt` are generated by `src/app/sitemap.ts` /
  `src/app/robots.ts` from `NEXT_PUBLIC_APP_URL` (`src/lib/seo.ts`).
- **Search Console verification works two ways, both shipped:**
  - the `google-site-verification` **meta tag** in `src/app/layout.tsx`, and
  - the **HTML file** `public/google2c32b414ac39f412.html` (Next.js only
    serves static files from `public/` — keep it there, not the repo root).
- The middleware matcher excludes `.html` (alongside images/fonts/manifest) so
  Googlebot's logged-out fetch of the verification file is never 307'd to
  `/login` — a redirect there fails HTML-file verification.

## Troubleshooting deployments

**Every app page (`/chat`, `/dashboard`, …) returns 500 right after a
successful login.** Symptom in the browser console: *"An error occurred in the
Server Components render"* and the host logs show a Firestore error such as
`9 FAILED_PRECONDITION: The query requires an index` or `7 PERMISSION_DENIED`
/`5 NOT_FOUND`.

- **Cause:** server-rendered pages failed while loading sidebar/dashboard data
  from Firestore. Queries that mixed filters with `orderBy` required Firestore
  **composite indexes**, which don't exist until somebody runs
  `firebase deploy --only firestore:indexes` for the project — a fresh project
  therefore crashed every page after sign-in (sign-in itself was unaffected
  because it absorbs Firestore provisioning failures).
- **Fix (shipped):** all reads now use equality-only Firestore filters (which
  never need composite indexes) and order/filter/limit in memory; the app
  layout additionally falls back to an empty sidebar — with the full error in
  the server logs — instead of 500-ing every page. The real fix is observable
  in your host logs as `[QORVYNA] Sidebar data failed to load …`.
- **Still recommended:** deploy the security rules once
  (`npm run deploy`). Composite indexes from `firestore.indexes.json` remain
  available as an optional performance optimization for large datasets
  (`firebase deploy --only firestore:indexes`), but nothing breaks without
  them.

**`/api/health` shows `firebase: "unreachable"`.** The service account can mint
sessions but cannot reach Firestore: create the database (Firestore → Create
database → Production mode) and keep `FIREBASE_PRIVATE_KEY` pasted with `\\n`
escapes exactly as shown in `.env.example`.


**Every *guarded* page (`/chat`, `/dashboard`, …) returns 500 for logged-OUT
visitors, and the host logs show `TypeError: Invalid URL …
input: '/login?next=…'` from `middleware.js`.**

- **Cause:** the middleware used to emit a hand-built 307 whose `Location`
  was a bare relative path. Next 15.5's middleware adapter parses that header
  as a URL and throws on relative input, turning every redirect-to-login into
  a 500 under `npm start` (i.e. on Render).
- **Fix (shipped):** redirects are built with
  `NextResponse.redirect(new URL(path, request.nextUrl))` — resolved against
  the URL the visitor actually requested, so the host can never change, and
  Next relativizes the emitted header back to `Location: /login?next=…`.

**Custom subdomain (Cloudflare + Render) redirects to `https://thamjj13.top`
and the browser shows a plain-text `Not Found`.** This is **not** a missing
`/login` route and it is **not** an SPA catch-all problem.

- This app is Next.js App Router. `GET /login` is a real page
  (`src/app/(auth)/login/page.tsx`). The branded 404 (`src/app/not-found.tsx`)
  says **"Page not found"** in HTML. A bare `Not Found` body is Render's
  default response when the `Host` header is not attached to this service.
- `src/middleware.ts` used to 307 unauthenticated visitors from `/` (and
  every other non-public path) to `/login` with an **absolute**
  `Location` built from `request.url`. Behind Cloudflare / Render that URL
  can inherit a different host — typically the apex you set as
  `NEXT_PUBLIC_APP_URL` or as Render's *primary* custom domain. If
  `thamjj13.top` is not itself added to the Render service (only the
  subdomain is), the apex returns plain-text `Not Found`.
- **Fix in this repo:** `/` is now public (the homepage already renders the
  login screen) and middleware redirects are **relative** (`Location: /login?next=…`)
  so they cannot change host.
- **Fix on the host:**
  1. Render → your service → Custom Domains: add **exactly** the hostname
     you visit (the subdomain). Do not mark an unbound apex as the
     primary domain / "redirect to".
  2. Cloudflare: DNS CNAME for the subdomain → `*.onrender.com`, proxy
     orange-cloud is fine. SSL/TLS mode **Full (strict)**. Remove any
     Redirect / Page Rule that sends `*.thamjj13.top` to the apex unless
     the apex is also attached to this same Render service.
  3. Set `NEXT_PUBLIC_APP_URL` to the hostname that actually reaches
     Render (e.g. `https://app.thamjj13.top`), then redeploy so the
     value is baked into the client bundle.
  4. Firebase Auth → Settings → Authorized domains: add that same host.
  5. Confirm `GET https://<your-subdomain>/api/health` and
     `GET https://<your-subdomain>/login` both hit this app.

**Do not add an Express-style `app.get('*')` / Next rewrite to `/`.** This
is not a static SPA. A catch-all rewrite would shadow `/login`, `/chat`,
and every API route. Unknown paths already fall through to
`src/app/not-found.tsx`.

## Internationalization

English + Bangla dictionaries (`src/lib/i18n`) ship today; the architecture is
ready for more locales. The AI answers in the user's language.

## Migration notes (Supabase → Firebase)

| Supabase | Firebase |
|---|---|
| Auth (email/password, OAuth, MFA, reset emails) | Firebase Auth + TOTP MFA + session cookies |
| Postgres RLS (67 policies) | `firestore.rules` (client reads only) + server-side ownership checks |
| `SECURITY DEFINER` RPCs (complete_profile, submit_quiz_attempt, issue_certificate, security_score, rag_search, admin_*…) | `src/lib/server/rpc.ts`, invoked via `/api/rpc` |
| Edge functions (`ai-gateway`, `export-data`, `delete-account`, `auth-events`) | `/api/ai`, `/api/account/export`, `/api/account/delete`, provisioning inside `/api/auth/session` |
| Storage buckets (`security-screenshots`, `identity-documents`) | Cloudinary folders under the same names + signed uploads of private assets |
| `quiz_options_public` view | options embedded on `quiz_questions` without the correct flag; answers in server-only `quiz_answers` |
| `promote-admin.sql` | `npm run set-admin` |
| `db reset / db push` | `npm run seed` (idempotent merge) |

**Seed fix included:** the original SQL join silently dropped 41 of 42 lessons
(the lesson title sat in the module-title column). The Firestore seed rebuilds
the intended mapping — every module gets its 2 lessons (title + summary now both
preserved), so courses contain their full 6 lessons each.

**Migrating existing data:** Supabase data can be exported table-by-table to
JSON and imported into the collections above (IDs may be kept as-is; point the
owner fields at Firebase Auth uids — see `scripts/seed.mjs` for the write pattern).

## Spec-Driven Development with GitHub Spec-Kit

QORVYNA AI uses the [official GitHub Spec-Kit](https://github.com/github/spec-kit)
(Specify) toolkit for **development methodology only**. It does not replace or
route the application's own AI orchestration, tool gateway, or Agent runtime
under `src/lib/ai/` and `src/lib/server/`.

### What it does here

- `.specify/` holds the project constitution, official templates, helper
  scripts, workflow definition, and integration metadata.
- `.specify/memory/constitution.md` is the governance document for every new
  feature. Plans and tasks must pass its checks.
- `docs/specs/baseline/` records the **as-built** behavior of the existing
  system with explicit implemented / partial / planned / deprecated labels.
  New features get their own artifacts under `specs/` when `/speckit.specify`
  runs.
- `AGENTS.md` is the single central coding-agent instruction file. Its managed
  Spec Kit section is maintained by the official, opt-in `agent-context`
  extension; no separate QORVYNA rule copies exist.
- Spec Kit command files are generated by the CLI in `.github/prompts/` and
  `.github/agents/` (GitHub Copilot commands layout). Do not hand-edit them;
  upgrade with the CLI.
- [docs/SPEC_KIT_INTEGRATION_REPORT.md](docs/SPEC_KIT_INTEGRATION_REPORT.md)
  records the installed version, verified commands, validation results, and
  remaining manual setup.

### Why specification-driven development

QORVYNA spans web, Windows desktop, Android, authentication, multiple model
providers, tool permissions, and a project-building Agent. Writing the
expected behavior and compatibility boundaries first keeps those surfaces
consistent, makes "implemented" distinguishable from "verified", and gives
reviewers a concrete document to check before code is written. The
constitution prevents a change in one platform from quietly weakening privacy,
approval, or fallback guarantees in another.

### Installation and setup

The repository is already initialized with **Spec Kit CLI 1.4.2** (official
PyPI `specify-cli` package), integration `copilot` in commands mode, and the
bundled `agent-context` extension. `init-options.json` and `integration.json`
under `.specify/` record that setup. Contributors who want the CLI locally
need Python 3.11+ and their preferred official installer:

```bash
# Choose one official installer (see the Spec Kit installation guide)
uv tool install specify-cli
# or: pipx install specify-cli
# or: python3 -m pip install --user specify-cli

specify version
specify check
specify integration status
```

The optional `agent-context` hook needs PyYAML available to the `python3` on
your PATH; the Spec Kit documentation describes that setup. Spec Kit itself
adds **no npm dependency** to QORVYNA. To re-initialize in a fresh clone,
follow
[Adopting Spec Kit in an existing project](https://github.github.io/spec-kit/how-to/existing-projects.html)
and review every generated file before committing.

### Supported commands

Installed by CLI 1.4.2 for the GitHub Copilot commands integration. Invoke them
one at a time in your coding agent's chat; they are agent commands, not shell
commands. The canonical `/speckit.<name>` IDs used by Spec Kit are exposed with
the dot separator configured in `.specify/integration.json`.

| Command | Purpose | When |
|---|---|---|
| `/speckit.constitution` | Establish or amend project principles | Once, then when governance changes |
| `/speckit.specify` | Define the feature and expected behavior | Start of every feature |
| `/speckit.clarify` | Resolve ambiguities in the spec | Before planning |
| `/speckit.plan` | Technical plan with a constitution check | After the spec is clear |
| `/speckit.checklist` | Reviewer-owned requirements-quality checklist | After planning |
| `/speckit.tasks` | Dependency-ordered, actionable tasks | After the plan |
| `/speckit.analyze` | Read-only consistency report across artifacts | After tasks, before implementation |
| `/speckit.implement` | Execute approved tasks in order | After gates pass |
| `/speckit.converge` | Find remaining gaps and append follow-up tasks | After implementation |
| `/speckit.agent-context.update` | Refresh the managed block in `AGENTS.md` | After specify/plan, or on demand |

### Example: adding a QORVYNA feature

1. Run `/speckit.constitution` only if the new work requires a new rule; the
   current constitution is the default.
2. Read the relevant `docs/specs/baseline/` document so the new spec states
   only the change and its compatibility boundaries.
3. Run `/speckit.specify` with the feature, users, and preserved behavior —
   for example: "Add exportable conversation transcripts to the authenticated
   chat page. Preserve current message history, ownership checks, and the
   `{success,data,error}` RPC envelope."
4. Run `/speckit.clarify`, then `/speckit.plan` (name the existing Next.js,
   Firebase, and test conventions). Fix any constitution-check failure.
5. Run `/speckit.checklist`, `/speckit.tasks`, then `/speckit.analyze`; resolve
   reported gaps at the source and re-run before coding.
6. Run `/speckit.implement`, then `/speckit.converge`. Validate with
   `npm run typecheck`, `npm test`, and `npm run build`; add native checks when
   a platform adapter changed.
7. Review all artifacts together, note anything still unverified, and open a
   pull request.

Full details, templates, and command reference live in the
[official GitHub Spec-Kit documentation](https://github.com/github/spec-kit).
