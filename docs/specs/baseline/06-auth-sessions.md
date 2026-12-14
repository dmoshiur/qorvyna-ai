# Baseline 06 — Authentication and session management

**Status:** Implemented (source) for Supabase email/password, OAuth UI and
session exchange, server verification, and RBAC primitives. Provider setup and
live email delivery still depend on the self-hosted Supabase configuration.

**Evidence:** `src/lib/auth/supabase-client.ts`, `src/lib/server/supabase-auth.ts`,
`src/lib/server/supabase-private.ts`, `src/lib/firebase/{client.ts,admin.ts,session.ts,session-shared.ts,device-session.ts,web-config.ts,auth-errors.ts}`,
`src/lib/{auth/oauth.ts,auth/lifecycle.ts,auth/diagnostics.ts,admin-rbac.ts,roles.ts}`,
`src/app/api/auth/session/route.ts`,
`src/app/api/auth/firebase-handler/[[...path]]/route.ts`,
`src/app/api/auth/clear-session/route.ts`,
`src/lib/server/request-security.ts`, `src/middleware.ts`, `firestore.rules`,
`tests/{auth-session-origin.test.ts,auth-lifecycle.test.ts,auth-errors.test.ts,admin-permissions.test.ts}`.

## Implemented behavior

- Self-hosted Supabase Auth is the identity provider; the Supabase user ID is canonical.
  Email display strings are labels, not authorization keys.
- `POST /api/auth/session` verifies the Supabase access token with the
  self-hosted Auth service, creates a signed httpOnly session cookie, and
  idempotently provisions profile/settings documents. `DELETE` clears the
  cookie. Responses are no-store. Historical Firebase handler paths are not
  the active identity provider.
- Server components and route handlers call `getSessionUser` /
  `getApiSessionUser`; each privileged API independently verifies the cookie
  or bearer token. Native clients use the device-session path with scoped
  credentials and revocation checks; they remain subject to route-level
  authorization.
- `POST`, `PUT`, and `PATCH` requests from browsers go through the shared
  Origin/Fetch-Metadata guard (`mutationCsrfResponse`) with a narrow exemption
  for native bearer clients.
- Admin RBAC: `admin-rbac.ts` and `roles.ts` define role checks; the admin
  layout and admin RPC methods verify server-side. Family roles are a separate
  concept from administrative RBAC.
- Private application writes use the server-only Supabase service connection
  after ownership/family/RBAC checks. The service-role key is never sent to the
  browser.
- Account/device pairing creates expiring QR/typed-code challenges, same-account
  checks, and hashed, revocable scoped credentials (`src/lib/server/pairing.ts`,
  `src/lib/firebase/device-session.ts`).

## Boundaries and non-goals

- Middleware is routing UX only; it is never the API authorization boundary.
- Session cookies are not sent to third parties; auth domains are configured
  from validated public environment values.
- Pairing a phone never grants physical-device or actuator control.

## Partial / planned / deprecated

- **Partial:** provider OAuth, password reset, and email delivery depend on the
  live Supabase Auth/provider configuration and must be verified with a real
  signed-in workflow for a release claim.
- **Partial:** device-bound revocation enforcement is implemented for the
  documented paths, but a full multi-account staging pass remains outstanding.
- **Planned:** WebAuthn/passkey sign-in is not implemented.
