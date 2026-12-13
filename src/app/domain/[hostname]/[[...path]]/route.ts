import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase/admin";
import { contentTypeForPath } from "@/lib/projects/paths";
import { loadPublishedFile } from "@/lib/server/deploy";
import { getHostedRuntime, proxyHostedRuntime } from "@/lib/server/hosted-runtime-proxy";
import { resolveCustomHost } from "@/lib/server/local-hosting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function missing(status = 404) {
  return new NextResponse("This domain is not connected to a live QORVYNA website.", {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

async function handle(req: NextRequest, ctx: { params: Promise<{ hostname: string; path?: string[] }> }) {
  const { hostname: rawHostname, path = [] } = await ctx.params;
  const hostname = rawHostname.toLowerCase().replace(/\.$/, "");
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(hostname)) return missing();
  const d = adminDb();
  const mapping = await resolveCustomHost(d, hostname).catch(() => null);
  if (!mapping?.slug || !mapping.projectId || !mapping.ownerId) return missing();
  const project = await d.collection("projects").doc(mapping.projectId).get().catch(() => null);
  const projectData = project?.data();
  if (!project?.exists || projectData?.owner_id !== mapping.ownerId || projectData?.live_status !== "live" || projectData?.archived_at) return missing();

  const runtime = await getHostedRuntime(d, mapping.slug).catch(() => null);
  if (runtime) return proxyHostedRuntime(req, runtime, path);

  const wanted = path.join("/") || "index.html";
  const file = await loadPublishedFile(d, mapping.slug, wanted).catch(() => null);
  if (!file) return missing();
  const type = file.content_type || contentTypeForPath(file.path);
  const html = /^text\/html/i.test(type);
  const headers = new Headers({
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=60",
    "Content-Security-Policy": `default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' blob:; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data: blob:; media-src * data: blob:; connect-src * data: blob:; object-src 'none'; base-uri 'self'; form-action *${html ? "; sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads" : ""}`,
    "X-Frame-Options": "SAMEORIGIN",
  });
  if (file.encoding === "base64") return new NextResponse(Buffer.from(file.content, "base64"), { headers });
  let content = file.content;
  if (html && !/<base\b/i.test(content)) content = /<head\b[^>]*>/i.test(content)
    ? content.replace(/(<head\b[^>]*>)/i, "$1\n<base href=\"/\">")
    : `<base href="/">\n${content}`;
  return new NextResponse(content, { headers });
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
