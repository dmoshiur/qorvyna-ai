import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/firebase/session-shared";
import { internalLocation, isAuthPage, isPublic, isStaticAssetPath } from "@/lib/routing";

// Edge-runtime routing guard.
//
// Firebase session cookies are JWTs, but the Admin SDK needed to verify
// their signature cannot run in Next.js middleware (edge runtime). So this
// middleware only performs an UNVERIFIED presence/expiry decode of the
// cookie payload for routing UX — every server component and API route
// re-verifies the signature with the Admin SDK before trusting anything.
//
// Redirects stay on the requester's own origin. `internalLocation()` yields a
// same-origin path (`/login?...`); it is resolved against the incoming
// request's URL only to satisfy Next's middleware adapter, which requires a
// parseable URL in `Location` (a bare relative path throws `Invalid URL` and
// turns every guarded page into a 500 for logged-out visitors under
// `next start`). Because the base is the URL the visitor actually requested,
// the redirect can never hop to a differently-configured host (Render primary
// domain, `NEXT_PUBLIC_APP_URL` apex, …) the way hardcoded absolute URLs did.

type JwtPayload = {
  exp?: number;
  role?: string;
  admin?: boolean;
  email_verified?: boolean;
  app_metadata?: { providers?: string[] };
};

/** Cheap UTF-8-safe base64url decode of the JWT payload — NO signature verification. */
function decodePayload(jwt: string): JwtPayload | null {
  try {
    const part = jwt.split(".")[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json) as JwtPayload;
  } catch {
    return null;
  }
}

/** 307 that keeps the visitor on the origin they requested. */
function bounce(request: NextRequest, pathname: string, search?: Record<string, string>): NextResponse {
  // The local tunnel can reach this app with a loopback Host header even when
  // the visitor used the public domain. Never leak localhost into public links.
  // internalLocation() collapses "//host/…" so the path part can never smuggle
  // in another origin; new URL(path, request.nextUrl) then pins the redirect
  // to the host/protocol the visitor is already on.
  const host = request.nextUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  let origin = request.nextUrl.origin;
  if (loopback && process.env.NODE_ENV === "production") {
    try {
      const configured = new URL(process.env.NEXT_PUBLIC_APP_URL ?? "");
      if ((configured.protocol === "https:" || configured.protocol === "http:") && !configured.username && !configured.password) origin = configured.origin;
    } catch { /* Keep the request origin if no valid canonical URL is configured. */ }
  }
  return NextResponse.redirect(new URL(internalLocation(pathname, search), origin), 307);
}

/** Resolve rewrites against Next's local origin. The browser-facing request can
 * be HTTPS while cloudflared connects to this PC over HTTP; reusing that public
 * scheme makes Next try to proxy HTTPS into its own plain-HTTP listener. */
function localRewrite(request: NextRequest, pathname: string): NextResponse {
  const destination = new URL(`${pathname}${request.nextUrl.search}`, `http://${request.nextUrl.host}`);
  return NextResponse.rewrite(destination);
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  let decodedPathname = pathname;
  try { decodedPathname = decodeURIComponent(pathname); } catch { /* Keep the encoded path for normal routing. */ }
  if (decodedPathname === "/$") return bounce(request, "/");
  const projectDomain = (process.env.QORVYNA_PROJECTS_DOMAIN?.trim() || "thamjj13.top").toLowerCase();
  const normalizeHost = (value: string | null | undefined) =>
    (value ?? "").split(",")[0].trim().split(":")[0].toLowerCase().replace(/\.$/, "");
  const forwardedHost = normalizeHost(request.headers.get("x-forwarded-host"));
  const hostHeader = normalizeHost(request.headers.get("host"));
  const isLocalHost = (value: string) =>
    !value || value === "localhost" || value === "127.0.0.1" || value === "::1" || value.endsWith(".localhost");
  // Next's Node adapter can replace `Host` with its local listener address,
  // while a proxy may also supply the visitor host in x-forwarded-host. Prefer
  // whichever candidate is an actual public hostname, explicitly favoring our
  // wildcard project suffix so a proxy's platform host cannot swallow it.
  const host = [forwardedHost, hostHeader, normalizeHost(request.nextUrl.hostname)]
    .find((candidate) => candidate.endsWith(`.${projectDomain}`))
    ?? [forwardedHost, hostHeader, normalizeHost(request.nextUrl.hostname)].find((candidate) => !isLocalHost(candidate))
    ?? "localhost";
  // Record public document visits in the local, loopback-only desktop monitor.
  // It stores a salted daily hash, never the visitor's raw IP address.
  if (request.method === "GET" && !isLocalHost(host) && !pathname.startsWith("/api/") && pathname !== "/api" && !pathname.startsWith("/_next/") && !/\.[a-z0-9]{1,10}$/i.test(pathname)) {
    const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "";
    // Wait only for this loopback write so the Edge request is not discarded
    // when the middleware isolate returns; the local collector answers 204.
    try {
      await fetch("http://127.0.0.1:47841/visit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host, path: pathname, ip: ip.split(",")[0].trim() }),
        cache: "no-store",
      });
    } catch { /* Visitor counts are optional if the local monitor is restarting. */ }
  }
  const reservedProjectHosts = new Set(["www", "api", "admin", "mail", "llm", "stg", "status", "static", "assets", "docs"]);
  // Public project hostnames share the same Next.js/Cloudflare Tunnel origin.
  // Rewrite before app authentication so published sites stay public while the
  // QORVYNA dashboard itself continues to require a valid session.
  if (host.endsWith(`.${projectDomain}`)) {
    const label = host.slice(0, -(projectDomain.length + 1));
    if (/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/.test(label) && !reservedProjectHosts.has(label)) {
      if (pathname === `/s/${label}` || pathname.startsWith(`/s/${label}/`)) return NextResponse.next();
      return localRewrite(request, `/s/${label}${pathname === "/" ? "/" : pathname}`);
    }
  }
  const platformHosts = new Set<string>(["localhost", "127.0.0.1", projectDomain]);
  for (const label of ["www", "api", "admin", "mail", "llm", "stg", "status", "static", "assets", "docs"]) platformHosts.add(`${label}.${projectDomain}`);
  for (const value of [process.env.NEXT_PUBLIC_APP_URL, ...(process.env.QORVYNA_ALLOWED_ORIGINS ?? "").split(",")]) {
    if (!value) continue;
    try { platformHosts.add(new URL(value.trim()).hostname.toLowerCase()); } catch { /* ignore invalid host config */ }
  }
  if (platformHosts.has(host) && isStaticAssetPath(pathname)) {
    return NextResponse.next();
  }
  if (!platformHosts.has(host) && !host.endsWith(".localhost") && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const internalDomainPath = `/domain/${encodeURIComponent(host)}`;
    if (pathname === internalDomainPath || pathname.startsWith(`${internalDomainPath}/`)) return NextResponse.next();
    return localRewrite(request, `/domain/${encodeURIComponent(host)}${pathname === "/" ? "/" : pathname}`);
  }
  // API handlers own authentication and must return JSON 401/403 responses.
  // Sending unauthenticated API requests through the page guard redirects
  // fetch() to /login (often with HTTP 200), where callers then fail while
  // parsing HTML as JSON. Keep public project-host rewrites above this guard;
  // platform APIs now reach their route handlers and enforce verified sessions.
  if (platformHosts.has(host) && (pathname === "/api" || pathname.startsWith("/api/"))) {
    return NextResponse.next();
  }
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  const payload = cookie ? decodePayload(cookie) : null;
  // Supabase access tokens do not use Firebase's `email_verified` claim
  // consistently. Email confirmation is authoritatively checked by the server
  // session adapter against Supabase Auth before the cookie is minted and on
  // every protected server request. Middleware only provides a fast routing
  // hint; requiring this optional claim here causes confirmed users to loop
  // between /chat and /login.
  const valid = payload?.exp != null && payload.exp > Date.now() / 1000;

  // Signed in with a live session cookie → auth pages bounce to the app.
  if (valid && isAuthPage(pathname)) {
    return bounce(request, "/chat");
  }

  // Dev-only UI preview route (returns 404 in production builds).
  if (process.env.NODE_ENV !== "production" && pathname.startsWith("/dev-preview")) {
    const passthrough = NextResponse.next();
    passthrough.headers.set("x-matrix-pathname", pathname);
    return passthrough;
  }

  if (!valid && !isPublic(pathname)) {
    return bounce(request, "/login", { next: pathname });
  }

  // Do NOT bounce /admin from unverified JWT claims. Custom claims (`admin`,
  // `role`) lag behind Firestore `admin_role_assignments` until the next
  // sign-in, so this check used to send real admins back to /chat and made
  // the panel look broken. Authoritative RBAC lives in the admin layout.

  const res = NextResponse.next();
  res.headers.set("x-matrix-pathname", pathname);
  return res;
}

export const config = {
  // API routes handle their own authentication (JSON 401s) — the middleware
  // only guards page routing. Static assets in public/ must be excluded or
  // the browser gets a login-page redirect instead of the file: the manifest
  // fetch follows redirects, so /site.webmanifest → /login produced
  // "Manifest: Line 1, column 1, Syntax error" on logged-out sessions.
  // `.html` is excluded too: Google Search Console fetches its verification
  // file (public/google….html) logged out — a 307 to /login fails the check.
  matcher: [
    "/:path*",
  ],
};
