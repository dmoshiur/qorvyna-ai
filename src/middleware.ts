import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/firebase/session-shared";
import { internalLocation, isAuthPage, isPublic } from "@/lib/routing";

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
  firebase?: { sign_in_provider?: string };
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

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  const payload = cookie ? decodePayload(cookie) : null;
  const passwordEmailVerified =
    payload?.firebase?.sign_in_provider !== "password" || payload.email_verified === true;
  const valid = payload?.exp != null && payload.exp > Date.now() / 1000 && passwordEmailVerified;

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
    "/((?!api/|_next/static|_next/image|favicon.ico|sw\\.js|audio/live-capture\\.js$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest|json|txt|xml|html|woff2?)$).*)",
  ],
};
