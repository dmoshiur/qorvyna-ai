# Changelog

Notable changes to QORVYNA. Newest first.

## Custom local model gateways: "Make main" fixed, and a self-hosted model now works on its own

- **Make main failed** on a Custom OpenAI-compatible (or OpenAI) account with "The model ID must be between 1 and 220 characters…", because promoting the account required a chat model saved on the account itself — even when models had been added under it in the Models section. **Make main** now selects a model automatically: the account's stored chat model first, then its first enabled registered model. It still fails with a clear message when the account has no model at all.
- **A configured custom model was never used.** Availability required the endpoint's `GET /models` catalog to list the exact model ID, so a local server without a catalog endpoint (or one that lists the model under a variant ID, like LM Studio's GGUF names) was marked unverifiable and dropped from routing — with every other provider disabled, chat answered 503 `AI_GATEWAY_NOT_CONFIGURED`. Custom OpenAI-compatible endpoints are now verified with a small direct inference request to the configured model ID when the catalog cannot confirm it (cached for two minutes; "Refresh status" re-probes). A model the endpoint genuinely rejects is still reported unavailable, with the endpoint's own reason now shown in auto-routing steps.
- The admin **Test** action follows the same rule: a working local server with no `/models` endpoint is verified with a direct request to the configured model instead of failing on the missing catalog, and a catalog that lists only variant IDs no longer fails an otherwise-working model.
- Pasting a `…/chat/completions` URL as the base URL of a custom endpoint is now normalized to the API root (catalog calls no longer hit `…/chat/completions/models`).
- The admin panel shows the server's specific error (e.g. "Add a model for this provider account first…") instead of a generic mapping.
- When the main gateway exists but cannot serve, automatic routing reports the reason ("… is not available") instead of failing silently.
- Removing or disabling the registered model an account was promoted with now moves the main gateway to the account's next enabled model — or clears the promotion when none is left — so Chat, Agent/build routing, health endpoints and the admin panel agree.
- Tests: `tests/custom-model-gateway.test.ts` (Make-main promotion, catalog-less and variant-ID endpoints, streaming, chat end-to-end, model APIs, fallback ordering, main-selection coherence).

## Arena AI: fix "Invalid request (HTTP 400)" when testing an account

- An Arena account saved with `https://api.arena.ai` (Arena's Anthropic-format root) sent requests to `/models` and `/chat/completions`, which don't exist there, so Arena answered HTTP 400. Arena hosts are now always mapped to the OpenAI-compatible `https://api.arena.ai/v1`. Accounts that were already saved are corrected when they load, so the key doesn't need to be re-added.
- **Test** on an Arena account now also sends a real chat request with the saved chat model and shows Arena's own error text. If the key can't use that model, the test says so.

## Arena AI API as a selectable main AI gateway

- New **Arena AI** provider type in Admin → AI → Provider accounts. It uses `https://api.arena.ai/v1` (OpenAI-compatible, Bearer key), and the key is entered in the admin panel and stored encrypted. No `.env` change is needed.
- **Make main** sends every AI request through that Arena account first. Cloudflare and Groq / GPT OSS stay as automatic fallback. "Use default routing" switches it back. Only one account can be main.
- Each Arena account has an editable chat model, defaulting to `coding-router-preview` (Arena Router).
- New RPC `admin_provider_account_set_main`. `admin_provider_account_add` / `_update` now accept `model`. Tests: `tests/arena-gateway.test.ts`.

## Android app: fix "QORVYNA hit a problem — Cannot read properties of undefined (reading 'map')"

- After signing in, the app showed this error on every launch, and reloading didn't help. `/api/rpc` answers `ok(result ?? true)`, so `inspection_active` with no session (the normal case) returns `true` rather than `null`. The on-device inspection indicator treated `true` as an inspection, and building its notice read `true.scopes.map`. This only happens in the app: the website has no device fingerprint and never makes this call. It surfaced once the app's API calls started reaching the server.
- The indicator now shows only a real inspection record (`isInspectionRequest`), and `inspectionNotice()` tolerates a record without scopes. Server behaviour is unchanged.

## Android app: native Google sign-in, and no blank screen after signing in

- Blank screen after signing in. The app is served from `http://tauri.localhost`, so the shared frontend's relative `/api/*` calls never reached the backend: Tauri answered them with the bundled `index.html`. The family mirror banner then read a field of that reply, threw, and with no error boundary the whole screen unmounted. Backend calls now go through Tauri's HTTP plugin (`src/native/api-transport.ts`, scoped to the backend origin in `src-tauri/capabilities/default.json`). Like the server's other native clients, these requests carry no `Origin` and send the signed-in user's Firebase ID token as a Bearer token. The website is unchanged.
- The mirror banner ignores malformed replies. The app shell has error boundaries around the whole workspace and around each screen, so one failing component shows a "Try again / Reload app" card instead of a blank screen.
- "Continue with Google" in the Android app now opens the phone's own Google account sheet (Android Credential Manager, `QorvynaGoogleSignIn.kt`) instead of a detached browser window that couldn't see the device's accounts. The returned Google ID token signs in to the same Firebase user (`signInWithCredential`); account linking uses the same sheet. The bundle gets the project's Web OAuth client ID from `google-services.json` (or `NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID`), and the Android build adds the Credential Manager libraries and R8 keep rules.
- One-time setup step: Google only issues the token to an app whose signing SHA-1 is registered in Firebase. Add the release key's SHA-1 and SHA-256 (see `signing/README.md`) to the `ai.matrix.desktop` Android app in the Firebase console. Until then, the app explains why Google sign-in is unavailable, and email/password sign-in keeps working.

## Android app: fix the blank white screen on launch

- Root cause 1: the app bundle compiled `next/navigation`, `next/link` and `next/image` as Next.js's real runtime. That code reads `process.env.__NEXT_*`, which doesn't exist in a WebView, so the bundle threw `process is not defined` on boot and rendered nothing. The bundler now aliases those imports to the native shell's own replacements (`src/native/router.tsx`, `src/native/next-image.tsx`).
- Root cause 2: esbuild wrote the component CSS (KaTeX) to `app.css`, overwriting the Tailwind design system, so the app was unstyled. Tailwind now builds to a temporary file and both are merged into `app.css`.
- The window loads `index.html`, so the router started on `/index.html` and would have shown "This screen is not in the app" after sign-in. That path now opens `/chat`.
- New `npm run native:smoke` boots the bundle in headless Chrome with the app's CSP. CI runs it and won't publish an APK that throws on boot, renders blank or loses its stylesheet.

## Android APK: fix "package conflicts with an existing package"

- Root cause: the Tauri-generated Gradle build had no signing for debug builds, so each debug APK (the earlier CI builds and `npm run android:apk`) was signed with whatever random `debug.keystore` that machine or CI runner had generated. The signed release APK uses the QORVYNA key, and Android refuses to replace an installed app with one signed by a different certificate.
- `patch-android-manifest.mjs` now signs **both** debug and release builds with one key: `keystore.properties` when present (CI / repository secrets), otherwise the committed `signing/qorvyna-upload.jks`. Projects patched by the old release-only block are upgraded in place. Every build path (npm scripts, PowerShell scripts, CI) gets this, so new APKs install as in-place updates.
- CI now refuses to publish an APK whose signer is not the configured key.
- One-time step: a phone that still has an older debug-signed copy must uninstall it once. Android has no way to update across different signing certificates. After that, updates install in place.

## Admin provider accounts and custom models

- The admin AI configuration "Providers & models" panel now manages credentials for multiple providers. Multiple Groq keys keep their live rate-limit rotation display, and OpenAI (ChatGPT), Anthropic (Claude), Google (Gemini) and any OpenAI-compatible endpoint can be connected from the same panel.
- Keys are validated against the selected provider's key shape, encrypted before storage with the deployment's existing secret, and never returned after saving. Each account can be tested against the provider's live model catalog; the test reports the models the key can actually use.
- Models can be attached to any connected provider account (model ID, label, optional context window) and enabled/disabled or removed. Model IDs are stored exactly as entered and are not invented.
- Groq rotation stays isolated to Groq accounts: non-Groq credentials are never sent to the Groq API and never inherit its shared window state. Unit and route tests use a mocked catalog; no live provider call was made in this checkout.

## AI routing and pooled Groq coordination

- Provider timeout boundaries now return even when an adapter ignores cancellation. The underlying non-cooperating operation can still run and consume resources.
- Pooled Groq chat uses a Firestore transaction to share conservative header-derived model windows across workers, with atomic reservations and a single unknown-quota bootstrap lease. It does not infer organization identity or provider quotas, and direct non-pooled calls do not use the ledger. Mock-tested only.

## Explicit GitHub PR merge

- The project GitHub panel can separately review and explicitly confirm merging eligible same-repository PRs; there is no automatic merge. One-use signed reviews bind user, PR and both SHAs; GitHub checks the expected head SHA and enforces protections.
- GitHub's merge API cannot atomically check the base SHA, and GitHub-provided patches may omit detail; users are warned to review the actual PR. Uncertain merge outcomes are never retried automatically. Mock-tested only; no live PR merge performed.

## Read-only GitHub pull request inspection

- The project GitHub panel can list and inspect pull requests with bounded pagination, using the existing user connection. PR text and file patches are rendered as untrusted text, not sent to AI.
- Each file page is bracketed by PR metadata checks to detect concurrent updates, but inspection is not a frozen or necessarily complete review. Browsing itself does not merge. Tested with mocked GitHub only.

## Reviewed GitHub pull request creation

- The project GitHub panel supports reviewed same-repository pull request creation with a separate explicit confirmation. It never merges automatically.
- A short-lived, one-use signed review binds both branch SHAs, user and PR details. Branches are rechecked before creation, but GitHub creates PRs from live branch names, so the check and creation cannot be atomic; inspect the actual PR before merging. GitHub patches may omit details.
- Tested with mocked GitHub only. Configure Firestore TTL on `github_pr_reviews.expire_at` separately. PR listing, reviews and merge remain unsupported.

## Limited GitHub snapshot import

- The project workspace can separately approve and import selected changed remote text files from a displayed immutable commit. It cannot import remote-only paths or deletions and does not merge or synchronize branches.
- Project revision is checked transactionally, and a pre-import project snapshot is saved in the same transaction; unsaved browser edits block import. No code executes as part of import, but later project preview may execute imported code.
- This functionality is mock-tested and requires a writable repository in this stage; a full pull, repository browser and PR workflow remain outstanding.

## GitHub review-time synchronization guard

- OAuth states are now hashed in Firestore, expire server-side, and are transactionally consumed once before token exchange. Firestore TTL cleanup is an operator configuration.
- Project GitHub push now presents selected staged text files alongside their remote versions at a fixed HEAD. Users explicitly approve and confirm; binary and unsupported remote modes fail closed.
- A signed, owner-and-content-bound ten-minute review is stored server-side and consumed once. GitHub `createCommitOnBranch` uses `expectedHeadOid` to prevent stale reviews from silently overwriting a newer branch. Uncertain network outcomes are not claimed as failure or success.
- Added bounded request/upstream reads, per-process per-user limits and metadata-only audit events. Configure Firestore TTL for `github_push_reviews.expire_at` separately. Mock-tested only; pull/PR workflows remain unimplemented.

## Final-round reliability and public attribution

- Automatic artifact pools prefer GPT OSS 120B; Cloudflare remains an optional alternative. Configurable provider first-output budgets and idle watchdogs abort slow calls; no fallback occurs after visible stream output.
- Groq keys of unknown organization share rate-limit state within each process. Provider Retry-After is respected by the scheduler; local estimates are not provider quotas.
- GitHub pushes require an explicit positive push permission and reject duplicate paths, environment files and obvious private-key files. Existing user review and non-force ref updates remain; this is not a comprehensive secret scanner.
- Public organization attribution is OKGS. Existing production domains, native IDs and issued certificate/legal references remain unchanged pending migration/review.
- Live OAuth, production performance and backup recovery are not verified. Pull/PR workflow, MCP and personal connectors remain future work; see `docs/KNOWN_LIMITATIONS.md`.

## Google sign-in: domain migration fix + full-page redirect

Google Sign-In was failing on `qorvyna.thamjj13.top` with "We couldn't finish
Google sign-in", even though the domain was listed in Firebase Authorized
domains. Two defects caused it, and both are fixed. See
[docs/AUTH_DOMAIN_MIGRATION.md](docs/AUTH_DOMAIN_MIGRATION.md).

### Authentication

- **Popup replaced by full-page redirect.** `signInWithPopup` /
  `linkWithPopup` are gone from the active flow: sign-in uses
  `signInWithRedirect` + `getRedirectResult`, linking uses `linkWithRedirect`.
  This is what Firebase recommends for environments where popups fail (mobile
  Chrome, iOS, in-app browsers, COOP/partitioned storage).
- **Redirect results are consumed exactly once per page load** (memoised), so a
  returning redirect can never mint two sessions or navigate twice. A new
  "Finishing sign-in…" state covers the return trip and a "Redirecting to
  Google…" state covers the departure; stale attempts expire after 10 minutes
  so a spinner can never hang.
- **The intended destination survives the round trip** (`?next=` plus a
  sessionStorage hint across reloads), and post-login navigation uses
  `location.replace()` so the redirect URL cannot stay in history.
- **Session failures are no longer reported as Google failures.** A 403 from
  the session endpoint (rejected Origin) used to surface as the generic
  "couldn't finish Google sign-in" message; it now says the domain is not
  allowed to create the session and names the setting to fix.
- **`authDomain` is resolved by one shared, unit-tested module**
  (`src/lib/firebase/web-config.ts`) instead of a silent rewrite duplicated in
  the client and the server. Default stays `<projectId>.firebaseapp.com`; a
  custom hostname is honoured and activates a new `/__/auth/*` reverse proxy to
  the project's real Firebase auth handler. `src/lib/env.ts` and
  `src/lib/env-public.ts` now share that resolver.
- **New `QORVYNA_ALLOWED_ORIGINS`** (comma-separated exact origins) lets a
  deployment keep the previous domain or a `www` host inside the session
  allowlist during a migration. The 403 body now lists the allowed origins.
- **Safe diagnostics.** `[QORVYNA auth]` logs the stage, provider, Firebase
  error code, message and Identity Toolkit detail together with the hostname and
  the resolved `authDomain`. Errors are read through a field allowlist, so
  credentials, ID tokens and passwords cannot reach the log.
- No user ids, profiles, account links or email/password flows were changed.

### Domain

- Production defaults moved from `matrix.thamjj13.top` to
  `qorvyna.thamjj13.top` in `src/lib/seo.ts`, `render.yaml`,
  `apphosting.yaml`, `.env.example`, the Tauri config and the Android app
  config.

## QORVYNA — 2026-11-16

The product is renamed from MATRIX to **QORVYNA**, the assistant tells the
truth about itself, and requests for real work are executed instead of
described. No data migration is needed; existing deployments, accounts,
installed apps and published sites keep working. See
[docs/REBRAND_MIGRATION.md](docs/REBRAND_MIGRATION.md).

### Brand

- New name, tagline ("ONE INTELLIGENCE. INFINITE POSSIBILITIES.") and logo on
  the web app, the Android and Wear OS apps and the desktop app: titles,
  metadata, web manifest, favicons, app icons, splash colours, link preview,
  e-mail templates, PDF exports and interface copy in English and Bangla.
- One source for the brand (`src/lib/brand.ts`) and one generator for all
  artwork (`npm run brand:assets`, from `scripts/brand/geometry.mjs`).
- New palette taken from the logo: navy ground, blue primary, cyan-to-violet
  gradient. The animated "rain" background is replaced by a static glow whose
  strength is a setting.
- Accent and danger colours are split into a text colour and a fill colour, so
  filled buttons meet contrast in both themes (they did not in the dark theme).

### Assistant identity

- The assistant identifies as **QORVYNA AI** in every mode and language.
- Asked which model or provider powers it, it answers from the routing the
  request really used — no hard-coded or invented value — and says QORVYNA did
  not create the underlying model.
- Standalone identity questions are answered by the gateway itself, without a
  model call. The identity is also part of every system prompt.

### Execution

- "Update my project", "Change the design", "Add this feature", "Remove this
  component", "Modify the backend", "Improve the application", "Rebrand the
  platform" and "Deploy it" are recognised as work on a project, in English,
  Bangla and Banglish.
- In Agent mode they run through the build pipeline. In a chat mode nothing is
  sent to the model: the request waits on an **Awaiting approval** card with
  *Run with Agent* and *Answer in chat instead*.
- The gateway's `AGENT_RUNTIME_REQUIRED` answer now starts the pipeline in the
  browser instead of ending as an error.
- Every task ends in a stated outcome derived from the run record: Completed,
  Failed, Blocked or Awaiting approval. A blocked task names the obstacle and
  the next step and offers no pointless retry.
- A chat reply that claims project work with no run behind it is labelled
  "Text only" with a button to run the request for real.

### Design

- Fixed the cascade between the hand-written styles and Tailwind. Element
  resets and the defaults of shared primitives (card, field, button, chip,
  eyebrow) now sit in Tailwind's `base` / `components` layers, so utilities
  written in the markup take effect. Previously they were silently overridden:
  paragraph margins, heading sizes and colours, link colours and underlines,
  state colours on chips and cards, and padding on fields and cards.
- Consistent type scale (page title 28 px, section or card title 17 px,
  sub-heading 15 px).
- The chat welcome screen fits the space it has on any screen instead of
  opening scrolled past its own logo on phones and short windows.
- A finished Agent run is shown once: reply, run card, one line of facts. The
  same message is no longer repeated in three places.
- Browser `confirm()` / `prompt()` dialogs are replaced by accessible in-app
  dialogs everywhere, including the password prompt for account deletion.
- Smaller fixes: sign-up page had two headings saying the same thing; buttons
  nested inside links; buttons missing their base class; a search field whose
  icon overlapped its text; the top bar's mixed icon-button styles; the status
  label cut mid-letter on narrow phones.

### Compatibility

- Settings that carried the old name are read under both names
  (`QORVYNA_<NAME>`, then `MATRIX_<NAME>`).
- Agent file blocks are parsed in both the new and the old form.
- Published sites get `window.MATRIX_ENV` as an alias of `window.QORVYNA_ENV`.
- Identifiers whose change would break data or installs are kept: hosts,
  application IDs, browser storage keys, wire formats, certificate IDs.

### Developer tooling

- `/dev-preview/app`: the real application frame and security overview with
  sample data, plus the shared interface primitives in one place.
- `/dev-preview/chat`: new scenarios for identity questions, the approval card
  and runs that end completed, failed and blocked.
- New test suites: `tests/ai-identity.test.ts`,
  `tests/execution-routing.test.ts`, `tests/rebrand-compat.test.ts`.

### Android and Wear OS

- Launcher icons, app labels, splash colour and in-app colours follow the new
  brand. The Wear OS project gains the launcher icons and theme resources its
  manifest already referenced.
- Build settings are read as `QORVYNA_API_BASE`, `QORVYNA_APP_VERSION` and
  `QORVYNA_APP_BUILD`, with the `MATRIX_` names as fallback.
