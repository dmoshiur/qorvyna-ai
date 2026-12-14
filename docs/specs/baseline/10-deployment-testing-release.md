# Baseline 10 — Deployment, testing, and release management

**Status:** Partial — local production release and public HTTP health were
verified on 14 Dec 2026. The complete Vitest suite is not green; see
`docs/KNOWN_LIMITATIONS.md` for current counts and remaining acceptance gaps.

**Evidence:** `package.json`, `vitest.config.ts`, `firebase.json`,
`apphosting.yaml`, `render.yaml`, `DEPLOYMENT_GUIDE.md`,
`docs/ci/{web-verification.yml,android.yml}`, `scripts/`, `tests/`,
`FEATURE_IMPLEMENTATION_STATUS.md`, `IMPLEMENTATION_ROADMAP.md`.

## Implemented behavior

- `package.json` defines `dev`, `build`, `start`, `typecheck`, `test`,
  `test:watch`, `test:browser`, emulators, seed/admin/role scripts, Tauri
  commands, native frontend build/check, and Android init/build scripts.
- The QORVYNA web release is self-hosted on the Windows server and exposed at
  `https://qorvyna.online`. `scripts/start-qorvyna.ps1` starts the configured
  local Next.js production artifact. Vercel/GitHub adapters deploy user
  projects; they are separate from deploying QORVYNA itself.
- Supabase Auth/Postgres are external self-hosted services. Runtime server
  credentials are supplied through private environment configuration; do not
  use Firebase deployment commands for this architecture.
- TypeScript strict mode, Vitest, and a production Next.js build are the
  documented local gates. Native frontend changes have `npm run native:check`.
  `docs/ci/web-verification.yml` and `docs/ci/android.yml` are reference CI
  workflows but are not active in `.github/workflows/`.
- Release documentation separates source-level implementation from verified
  live behavior: provider accounts, email/OAuth apps, push keys, devices,
  hardware, and staging deployment remain operator prerequisites.

## Boundaries and non-goals

- A passing unit suite does not prove third-party credentials, production
  hosting, device behavior, or hardware.
- Full Windows/Android release builds are not run for documentation-only
  changes.
- Rollback and recovery drills are release-gate documentation, not automated
  tests.

## Partial / planned / deprecated

- **Partial:** no generated OpenAPI contract, no active CI workflow in this
  repository, and the full suite remains failing. The deployed smoke checks do
  not replace authenticated Agent Builder, voice, restore, and device acceptance.
- **Planned:** documented release gates for staging verification, backup
  restore, penetration review, and device matrix are outstanding.
