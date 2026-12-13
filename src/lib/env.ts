// Centralised env access. Server-only secrets are never exposed to the client.
import { PRODUCTION_ORIGIN } from "@/lib/seo";
// Real services only: there is intentionally no demo mode. If the Supabase
// config is missing/invalid the app renders honest configuration errors
// instead of pretending to work.
//
// Supabase split:
//   NEXT_PUBLIC_SUPABASE_* → browser client config (public by design)
//   QORVYNA_SUPABASE_SERVICE_ROLE_KEY → server-only operations
// Images live on Cloudinary:
//   CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET —
//   uploads are server-signed and stored as private (authenticated) assets.

// Values that ship in .env.example and mean "not really configured yet".
const PLACEHOLDERS = ["YOUR-", "your-project", "your-api-key", "your-project-id", "example.com", "replace-with", "..."];

function clean(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "");
}

const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim());
export const env = {
  // Empty aliases retained for one migration cycle; Auth no longer reads or
  // contacts Firebase, and runtime credentials live in the private Supabase
  // settings below.
  firebasePublic: { apiKey: "", authDomain: "", projectId: "", messagingSenderId: "", appId: "" },
  serviceEmail: "",
  // Links / emails only. Middleware never redirects here — pointing this at an
  // unbound apex (e.g. https://thamjj13.top) must not bounce the custom domain.
  // NOTE: deploy.ts, sitemap.ts and robots.ts now use siteOrigin() from seo.ts
  // as the single source of truth for public URL generation. This field is
  // retained for backwards compatibility but should not be used for new code.
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? PRODUCTION_ORIGIN,
  cloudinary: {
    get cloudName() { return clean(process.env.CLOUDINARY_CLOUD_NAME ?? ""); },
    get apiKey() { return clean(process.env.CLOUDINARY_API_KEY ?? ""); },
    get apiSecret() { return clean(process.env.CLOUDINARY_API_SECRET ?? ""); },
  },
  groqApiKey: process.env.GROQ_API_KEY ?? "",
  togetherApiKey: process.env.TOGETHER_API_KEY ?? "",
  identityPepper: clean(process.env.IDENTITY_PEPPER ?? ""),
  adminBootstrapKey: clean(process.env.ADMIN_BOOTSTRAP_KEY ?? ""),
  github: {
    get clientId() { return clean(process.env.GITHUB_CLIENT_ID ?? ""); },
    get clientSecret() { return clean(process.env.GITHUB_CLIENT_SECRET ?? ""); },
    get tokenEncryptionKey() {
      return clean(
        process.env.GITHUB_TOKEN_ENCRYPTION_KEY ||
          process.env.PROVIDER_SECRET_KEY ||
          "",
      );
    },
    get callbackUrl() { return clean(process.env.GITHUB_OAUTH_CALLBACK_URL ?? ""); },
  },
} as const;

// Daytona Cloud Sandbox config is read LIVE so runtime env changes and tests
// are honored; API keys stay server-side only.
export function daytonaConfig(): { apiKey: string; target: string } {
  return {
    apiKey: clean(process.env.DAYTONA_API_KEY ?? ""),
    target: clean(process.env.DAYTONA_TARGET ?? ""),
  };
}

// Vercel config is read LIVE (not snapshotted) so tests and runtime env changes
// are honored; the token stays server-side only.
export function vercelConfig(): { token: string; teamId: string; appsDomain: string } {
  return {
    token: clean(process.env.VERCEL_TOKEN ?? ""),
    teamId: clean(process.env.VERCEL_TEAM_ID ?? ""),
    // Approved parent domain for deployed app aliases (e.g. *.apps.thamjj13.top).
    appsDomain: clean(process.env.VERCEL_APPS_DOMAIN ?? "apps.thamjj13.top"),
  };
}

export function isConfigured(): boolean {
  return configured;
}

/** True when the server can reach self-hosted Supabase Auth and Postgres. */
export function isServerConfigured(): boolean {
  return isConfigured() && Boolean(process.env.QORVYNA_SUPABASE_AUTH_URL?.trim() && process.env.QORVYNA_SUPABASE_REST_URL?.trim() && process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY?.trim());
}

/** True when general chat has a real Groq key. */
export function isAiConfigured(): boolean {
  return Boolean(env.groqApiKey) && !PLACEHOLDERS.some((p) => env.groqApiKey.includes(p));
}

/** Agent/coding uses the same model and key as chat. */
export function isCodingAiConfigured(): boolean {
  return isAiConfigured();
}

/** True when the secure GitHub OAuth connection can be used. */
export function isGithubConfigured(): boolean {
  const github = env.github;
  return Boolean(github.clientId && github.clientSecret && github.tokenEncryptionKey.length >= 32) &&
    !PLACEHOLDERS.some((p) => github.clientId.includes(p) || github.clientSecret.includes(p));
}

/** True when GitHub tokens can be encrypted at rest (OAuth or saved PAT). */
export function isGithubTokenStorageConfigured(): boolean {
  return env.github.tokenEncryptionKey.length >= 32 &&
    !PLACEHOLDERS.some((p) => env.github.tokenEncryptionKey.includes(p));
}

/** True when Daytona Cloud Sandbox has a server-side API key in env. */
export function isDaytonaConfigured(): boolean {
  const d = daytonaConfig();
  return d.apiKey.length >= 16 && !PLACEHOLDERS.some((p) => d.apiKey.includes(p));
}

/** True when birth-certificate numbers can be hashed (never stored plaintext). */
export function isIdentityPepperConfigured(): boolean {
  return env.identityPepper.length >= 32 && !PLACEHOLDERS.some((p) => env.identityPepper.includes(p));
}

/** True when the one-time in-app first-admin bootstrap can run. */
export function isAdminBootstrapConfigured(): boolean {
  return env.adminBootstrapKey.length >= 16 && !PLACEHOLDERS.some((p) => env.adminBootstrapKey.includes(p));
}

/** True when image uploads (Cloudinary) are configured. */
export function isCloudinaryConfigured(): boolean {
  const c = env.cloudinary;
  return Boolean(c.cloudName && c.apiKey && c.apiSecret) && !PLACEHOLDERS.some((p) => c.cloudName.includes(p) || c.apiSecret.includes(p));
}

/** True when the server-side Vercel deployment engine has a real API token. */
export function isVercelConfigured(): boolean {
  const v = vercelConfig();
  return Boolean(v.token) && !PLACEHOLDERS.some((p) => v.token.includes(p));
}

// Log exactly once per process/bundle when Supabase config is missing,
// pointing operators at the fix. Uses a global flag because per-module state
// is duplicated across Next.js bundles (middleware, server renderer, ...).
const WARN_FLAG = "__qorvynaMissingSupabaseConfigWarned";

export function logMissingFirebaseConfig(): void {
  if (configured) return;
  const g = globalThis as Record<string, unknown>;
  if (g[WARN_FLAG]) return;
  g[WARN_FLAG] = true;
  console.error(
    "[QORVYNA] Supabase Auth/Postgres is not configured. Set the public URL and anon key plus the server service-role key.",
  );
}
