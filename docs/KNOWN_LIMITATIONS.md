# QORVYNA — verified status and limitations

Core live release checks: 14 Dec 2026; v9 AgentOps docs/UI update, v10 voice
routing fix, v11 explicit-publish guard, v12 public-doc update/health check,
v13 server confirmation check, and v14 middleware redirect-loop fix: 15 Dec
2026. This file distinguishes live checks from source-level capabilities. A health response or
a passing mock test is not end-to-end proof.

## Verified in the current release

- `https://qorvyna.online` served the application. Public health reported the
  database and auth reachable, and AI, coding AI, image AI and Agent routes
  online; Agent routed through Arena AI `glm-5p3`.
- The Chromium browser smoke passed on desktop and mobile. It checked login and
  registration navigation, responsive width, offline recovery, session/API
  guards, CSRF rejection, the service worker and the live-capture worklet.
- Public `/docs/voice`, `/docs/app-connections`, and `/docs/agentops` were
  checked after release; the AgentOps page explains run evidence, estimated
  cost, persistence, and the optional n8n hook.
- On v10, `/api/ping`, `/api/health`, and the public AgentOps docs returned
  HTTP 200. Local Whisper health returned HTTP 200. Voice routing tests passed
  36 checks, and the desktop/mobile browser smoke passed.
- On v11, a regression check confirms local website detection cannot itself
  publish: only `input.actions.publish` takes the local publication branch.
  Build/publish policy, intent and deployment-run checks passed (66 tests), as
  did typecheck, production build, and desktop/mobile browser smoke.
- On v12, `/docs/projects` publicly explains that a website request does not
  publish on its own and that an explicit publish request is required. The
  live page was checked for the text; production build and browser smoke passed.
- On 15 Dec, `paper.thamjj13.top` and its HTML, actual CSS, JavaScript and hero
  image returned HTTP 200. This verifies the existing site, not a new signed-in
  Agent Builder run.
- On v14, confirmed Supabase email sessions without a Firebase-only
  `email_verified` JWT claim pass middleware routing, while expired cookies are
  still redirected. The server session adapter remains the authority for email
  confirmation. Focused middleware and session checks passed 11/11; v14 built
  successfully in an isolated release directory. The v14 build ID was verified
  on both the local server and public login page. Public `/api/ping` and
  `/api/health` returned HTTP 200, and logged-out `/chat` still redirects to
  `/login`.
- Local Whisper, Piper and Ollama health endpoints returned HTTP 200.
- TypeScript, the isolated Next.js production build and 38 focused tests passed
  in the release check. In the 15 Dec follow-up, 132 focused auth/session,
  message-action, mirror, provider-routing, sandbox, role and live-voice UI
  checks passed;
  TypeScript also passed after the routing and sandbox fallback fixes.

## Release blockers and partial areas

- The full test suite is not green: 56 failures across 17 test files, with 1,849
  passing tests out of 1,905 (v14 follow-up, 15 Dec 2026). The v14 middleware
  routing fix has focused coverage. The admin-role test
  adapters were updated after the first full run; the focused role suites now
  pass 30/30, the Gemini Live UI lifecycle checks pass 4/4, and the confirmed-
  email session checks pass 6/6. Remaining
  failures include auth/role and UI cases, historical model-routing
  expectations, old domain assumptions, and email/deployment behavior still needing independent
  triage. The Windows sandbox fixture and its allowlisted fallback now pass.
  Do not report the full suite as passing.
- No signed-in Agent Builder run was completed end-to-end in this verification.
  Do not claim a successful generated site, publish, or deployment from this
  evidence. A judge demo should use a fresh build and independently open its
  preview before showing it as successful.
- A real microphone conversation was not exercised end-to-end here. Local
  speech-service health does not prove Bengali recognition, reply language,
  spoken playback, or latency for a particular recording.
- The direct-footage submission preview is not a final 3-minute narrated demo
  and has no verified successful Builder scene. Keep success claims out until
  the run and preview are independently checked; the user's existing video
  remains unchanged.
- Current native RAG is lexical retrieval with explicit metadata expansion and
  bounded agentic retrieval. It is not vector/embedding search or full
  multi-hop GraphRAG. No retrieval-accuracy uplift is measured.
- The evaluation comparator is a baseline, not an independent calibrated AI
  judge. Token estimates are not provider billing counts, and no measured
  token-savings percentage, ROI, uptime SLA, or success-rate benchmark is
  established.
- App catalog entries are not the same as authorized user connections. The
  Activepieces catalog depends on the deployed instance and installed pieces;
  each user's provider authorization and action still need to be completed.
- The custom tool gateway and registered connectors should not be described as
  a complete general-purpose MCP ecosystem. Show external actions only after
  that exact action succeeds in the current account.
- No complete backup/restore drill, independent security audit, or native
  device acceptance run is established by these checks.

## Safe demo claims

Show the real public chat, actual response, observable AgentOps trace, and
available local voice controls. Label estimated cost/token figures as estimates.
Show an integration as connected only when the current account visibly reports
it connected, and show a build or deployment as successful only after its
preview/public URL opens independently. Do not invent impact figures or call
the product bug-free.

## Evidence

- [AgentOps submission guide](AGENTOPS_SUBMISSION_GUIDE.md)
- [Congress video pitch and recording gate](CONGRESS_VIDEO_PITCH.md)
- [CloudCamp submission policy](https://cloudcampbd.com/events/ai-builders-congress/policies/submission)
- [CloudCamp AI usage policy](https://cloudcampbd.com/events/ai-builders-congress/policies/ai-usage)
