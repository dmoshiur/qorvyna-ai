import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase/admin";
import { loadPublishedFile } from "@/lib/server/deploy";
import { contentTypeForPath } from "@/lib/projects/paths";
import { getSiteAvailability } from "@/lib/server/site-availability";
import { getHostedRuntime, proxyHostedRuntime, redirectToProjectHost, type HostedRuntime } from "@/lib/server/hosted-runtime-proxy";
import { projectPublicUrl } from "@/lib/server/local-hosting";
import { BRAND } from "@/lib/brand";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function headersFor(type: string) {
  // User-generated HTML must NEVER be able to make credentialed same-origin
  // API calls: the CSP `sandbox` directive forces an opaque origin for the
  // document, so with same-site=lax cookies its fetch() to /api/* carries no
  // session. Scripts, inline styles and external CDNs still run for the published site.
  const sandbox = /^text\/html/i.test(type)
    ? "; sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads"
    : "";
  return {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=60",
    "Content-Security-Policy": `default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' blob:; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data: blob:; media-src * data: blob:; connect-src * data: blob:; object-src 'none'; base-uri 'self' ; form-action *${sandbox}`,
    "X-Frame-Options": "SAMEORIGIN",
  };
}

async function handle(req: NextRequest, ctx: { params: Promise<{ slug: string; path?: string[] }> }) {
  const availability = await getSiteAvailability();
  if (!availability.enabled) {
    const message = availability.message || `${BRAND.name} is temporarily unavailable while maintenance is in progress.`;
    return new NextResponse(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(BRAND.name)} maintenance</title><body style="margin:0;background:#080b18;color:#eef2ff;font:16px system-ui;display:grid;min-height:100vh;place-items:center;text-align:center"><main style="max-width:36rem;padding:2rem"><p style="color:#70a5ff;letter-spacing:.16em;text-transform:uppercase">${escapeHtml(BRAND.name)} · Maintenance</p><h1>We’ll be back soon</h1><p>${escapeHtml(message)}</p></main></body></html>`, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const { slug, path = [] } = await ctx.params;
  let runtime: HostedRuntime | null = null;
  let controlPlaneUnavailable = false;
  try {
    runtime = await getHostedRuntime(adminDb(), slug);
  } catch {
    controlPlaneUnavailable = true;
  }
  // A single operator-configured local site may keep serving through a
  // temporary Firestore quota/outage. This fallback is deliberately disabled
  // whenever Firestore answers, so unpublishing the site still takes effect.
  if (!runtime && controlPlaneUnavailable && slug === process.env.QORVYNA_LOCAL_SITE_FALLBACK_SLUG) {
    const port = Number(process.env.QORVYNA_LOCAL_SITE_FALLBACK_PORT);
    const container = process.env.QORVYNA_LOCAL_SITE_FALLBACK_CONTAINER ?? "";
    if (Number.isSafeInteger(port) && port > 0 && port <= 65535 && /^qorvyna-project-[a-f0-9]{24}-[a-f0-9]{12}$/.test(container)) {
      runtime = { port, container };
    }
  }
  if (runtime) {
    const currentHost = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim().split(":")[0].toLowerCase();
    const projectHost = new URL(projectPublicUrl(slug)).hostname.toLowerCase();
    return currentHost === projectHost
      ? proxyHostedRuntime(req, runtime, path)
      : redirectToProjectHost(req, slug, path);
  }

  // Canonicalize trailing slash for root site URL: /s/my-slug -> /s/my-slug/
  if (path.length === 0 && !req.nextUrl.pathname.endsWith("/")) {
    // Never build Location from req.nextUrl: behind a proxy Next may see the
    // upstream http://localhost:10000 rather than the visitor's HTTPS host.
    // A relative Location is resolved by the browser on its current origin.
    return new NextResponse(null, { status: 308, headers: { Location: `/s/${encodeURIComponent(slug)}/${req.nextUrl.search}`, "Cache-Control": "no-store" } });
  }

  const wanted = path.join("/") || "index.html";
  try {
    const releaseId = req.nextUrl.searchParams.get("__matrix_verify");
    const token = req.headers.get("x-matrix-verification-token");
    const verification = releaseId && token ? { releaseId, token } : undefined;
    const file = await loadPublishedFile(adminDb(), slug, wanted, verification);
    if (!file) return new NextResponse("Page not found", { status: 404, headers: { ...headersFor("text/plain; charset=utf-8"), ...(releaseId ? { "Cache-Control": "private, no-store" } : {}) } });
    const responseHeaders = headersFor(file.content_type || contentTypeForPath(file.path));
    if (releaseId) responseHeaders["Cache-Control"] = "private, no-store";

    let content = file.content;
    const isHtml = /^text\/html/i.test(file.content_type || contentTypeForPath(file.path));

    if (isHtml && file.encoding !== "base64") {
      const currentHost = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim().split(":")[0].toLowerCase();
      const baseHref = currentHost === new URL(projectPublicUrl(slug)).hostname.toLowerCase() ? "/" : `/s/${slug}/`;
      // On a project subdomain the site owns its root path; path based hosting
      // keeps the /s/<slug>/ prefix so its relative files resolve correctly.
      if (!/<base\b/i.test(content)) {
        if (/<head\b[^>]*>/i.test(content)) {
          content = content.replace(/(<head\b[^>]*>)/i, `$1\n<base href="${baseHref}">`);
        } else if (/<html\b[^>]*>/i.test(content)) {
          content = content.replace(/(<html\b[^>]*>)/i, `$1\n<head><base href="${baseHref}"></head>`);
        } else {
          content = `<base href="${baseHref}">\n${content}`;
        }
      }
      return new NextResponse(content, { headers: responseHeaders });
    }

    if (file.encoding === "base64") {
      return new NextResponse(Buffer.from(file.content, "base64"), { headers: responseHeaders });
    }
    return new NextResponse(file.content, { headers: responseHeaders });
  } catch {
    return new NextResponse("Unavailable", { status: 503, headers: headersFor("text/plain; charset=utf-8") });
  }
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
