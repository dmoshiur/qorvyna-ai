# QORVYNA deployment and release guide

QORVYNA is self-hosted on the Windows application server and exposed at
`https://qorvyna.online`. Supabase Auth and PostgreSQL are separate services.
Project-site domains are routed through the QORVYNA host. Cloudflare Tunnel,
Supabase, and user project containers are separate processes; restarting the
QORVYNA web task must not stop those services.

## Runtime configuration

Start from `.env.example`, then configure `.env.local` or the Windows service's
private environment. The core requirements are:

- `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` for the
  browser client.
- `QORVYNA_SUPABASE_AUTH_URL`, `QORVYNA_SUPABASE_REST_URL`, and
  `QORVYNA_SUPABASE_SERVICE_ROLE_KEY` for server-side Auth and private records.
- `NEXT_PUBLIC_APP_URL=https://qorvyna.online` and
  `QORVYNA_PROJECTS_DOMAIN=qorvyna.online` for canonical and published-site
  routing.
- A configured AI provider and the provider secrets required by enabled
  optional services.

Keep service-role, AI provider, OAuth, GitHub, mail, and storage keys server
side. Never use `NEXT_PUBLIC_` for a secret. Do not copy real values into
screenshots, logs, commits, issue reports, or demo narration.

**Database provisioning limitation:** this repository does not currently
contain the SQL migrations for every QORVYNA document-store RPC/table. A fresh
Supabase project cannot be provisioned from this repository alone. Use the
existing managed server database setup; do not claim a clean-room install is
reproducible until its schema and restore procedure are checked into source
control and tested.

## Validate a release

Run from the repository root:

```powershell
npm ci
npm run typecheck
npm test
$env:BROWSER_BASE_URL = 'http://127.0.0.1:3003'
$env:NEXT_PUBLIC_APP_URL = 'https://qorvyna.online'
npm run test:browser
npm run build
```

The browser smoke requires an already-running production server and installed
Chrome or Edge on Windows. It checks public/auth boundary behavior and
responsive pages; it does not log in or test a complete Agent build, provider
OAuth, microphone conversation, or third-party connector action.

As of v11 on 15 Dec 2026, the full suite has 129 failures in 27 files (1,772
passing of 1,901 tests). Do not treat the test gate as passed; see
[`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md). The focused tests,
typecheck, browser smoke and isolated production build passed for the current
release.

## Windows production rollout

The scheduled task **QORVYNA Web App** runs `scripts/start-qorvyna.ps1` on port
3003. That script points to a versioned Next.js build directory.

1. Build into a new versioned directory while the current task remains online.
2. Confirm its `BUILD_ID`, typecheck, focused tests, and browser smoke.
3. Update the release directory in `scripts/start-qorvyna.ps1` and the matching
   generated-types include in `tsconfig.json`.
4. Restart only **QORVYNA Web App**. Do not stop a process by port alone; verify
   that the listener is the QORVYNA Node process first.
5. Confirm `http://127.0.0.1:3003/api/ping`, `/api/health`, and
   `https://qorvyna.online/api/health` before declaring the rollout complete.
6. Check any public project hostname and its actual CSS/JavaScript assets. A
   healthy QORVYNA API alone does not prove every project route works.

Keep the previous build directory until the new release passes. Cloudflare
Tunnel and the stable project-port relay have their own processes/tasks and
should remain independent of the QORVYNA web task.

## Health and failure handling

- `/api/health` reports database/auth reachability and configured AI route
  health; it does not prove every user-specific provider, image upload, voice
  conversation or Agent build works.
- `/api/ping` is a lightweight process check. It is not a database or provider
  acceptance test.
- A site URL returning 502 is a project origin/container/tunnel problem until
  verified; do not replace or republish another user's project as a shortcut.
- Keep the actual failed run and its logs for diagnosis. Do not label partial
  output as a successful build or deployment.

## Current release evidence and gaps

The base release was checked on 14 Dec 2026 on local port 3003 and the public
origin. Release v9 on 15 Dec added the AgentOps guide and corrected the storage
warning. Release v10 corrected local/hosted speech routing. Release v11 made
public project publishing require an explicit publish action; v12 publishes
this rule on `/docs/projects`. Local website detection alone no longer
publishes. The v12 build and browser smoke passed; public/local health,
`/docs/projects`, and `/docs/agentops` were rechecked. Paper Nest returned
HTTP 200 with its actual CSS, JS and hero image. A signed-in
Agent build and a real live voice conversation remain unverified. See
[`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) before a public demo.
