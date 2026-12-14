// Shared path matching for the edge middleware and tests.
// Keep this free of Node-only / Admin SDK imports — it is bundled for Edge.

/** Routes anyone may hit without a session cookie. `/` is exact-only. */
export const PUBLIC_PATHS = [
  "/",
  // The Tauri shell mount point. It is a client-rendered application that
  // performs its own authentication gate (src/native/native-app.tsx) — the
  // server never renders account data here, so it can be served without a
  // session and the app can show its own login screen.
  "/native-app",
  "/login",
  "/register",
  // Supabase returns OAuth users here with a short-lived PKCE code. The
  // callback must stay public until the browser exchanges that code and mints
  // the QORVYNA session cookie.
  "/auth/callback",
  "/forgot-password",
  "/reset-password",
  "/verify",
  "/docs",
  "/privacy",
  "/terms",
  "/support",
  "/emergency",
  // Certificate verification, the print view and the PDF all expose exactly
  // the same public-safe fields (name, course, score, date, ID) — no email,
  // phone, DOB or address — so all three are reachable without a session.
  "/certificate/verify",
  "/certificate/print",
  "/api/certificate",
  "/scams",
  "/offline",
  "/api/health",
  "/api/ping",
  // Session minting is the bridge between Firebase's client sign-in and our
  // server session cookie. It authenticates the supplied Firebase ID token
  // itself and enforces same-origin CSRF checks; middleware must not redirect
  // this JSON request to the login page before the route can validate it.
  "/api/auth/session",
  // The recovery endpoint only clears invalid cookies and preserves valid
  // sessions. It must stay reachable when middleware considers a cookie stale.
  "/api/auth/clear-session",
  "/api/ai",
  "/s",
  // Firebase's auth helper. Public by design: it is the page Google sends the
  // browser to before any session exists. Served by the reverse proxy in
  // src/app/__/auth (only when authDomain is a custom hostname).
  "/__/auth",
] as const;

/** Auth screens — signed-in visitors are bounced to /chat. */
export const AUTH_PATHS = ["/login", "/register", "/forgot-password", "/reset-password"] as const;

/**
 * Prefix match that treats `/` as exact and every other entry as
 * `path === entry || path.startsWith(entry + "/")`.
 *
 * Never use `path.startsWith("/")` — that would mark every URL public.
 */
export function pathMatches(path: string, entry: string): boolean {
  const clean = path.split("?")[0] || "/";
  if (entry === "/") return clean === "/";
  return clean === entry || clean.startsWith(`${entry}/`);
}

const PUBLIC_ASSET_EXTENSION = /\.(?:avif|bmp|css|csv|eot|gif|htm|html|ico|jpe?g|js|json|map|m4a|mp3|mp4|otf|pdf|png|svg|ttf|txt|wasm|wav|webm|webmanifest|webp|woff2?|xml)$/i;

/** Static files contain no session data and must not be replaced by a login page. */
export function isStaticAssetPath(path: string): boolean {
  const pathname = String(path ?? "").split(/[?#]/, 1)[0] || "/";
  return pathname.startsWith("/_next/") || PUBLIC_ASSET_EXTENSION.test(pathname);
}

export function isPublic(path: string): boolean {
  return PUBLIC_PATHS.some((p) => pathMatches(path, p));
}

export function isAuthPage(path: string): boolean {
  return AUTH_PATHS.some((p) => pathMatches(path, p));
}

/**
 * Build a same-origin Location value (path + query only).
 * Relative Locations keep the browser on the host it already requested —
 * critical behind Cloudflare / Render, where an absolute `new URL(..., request.url)`
 * can pick up a different Host (e.g. an unbound apex) and 404 there.
 */
/**
 * Where to send a user after a successful sign-in.
 * Profile details are edited in Settings — never forced as a first-login wizard.
 */
export function postAuthDestination(next?: string | null): string {
  if (
    typeof next === "string" &&
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.startsWith("/login") &&
    !next.startsWith("/register") &&
    next !== "/onboarding" &&
    !next.startsWith("/onboarding/")
  ) {
    return next;
  }
  return "/chat";
}

export function internalLocation(pathname: string, search?: Record<string, string>): string {
  // Collapse any leading slashes so "//evil.example/login" cannot become a
  // protocol-relative Location (which the browser would treat as another host).
  const path = `/${(pathname.split("?")[0] || "/").replace(/^\/+/, "")}`;
  const params = new URLSearchParams(search);
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}
