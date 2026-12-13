import "server-only";
import { NextRequest, NextResponse } from "next/server";
import type { Db } from "@/lib/firebase/admin";
import { projectPublicUrl } from "@/lib/server/local-hosting";

export type HostedRuntime = { port: number; container: string };

export async function getHostedRuntime(d: Db, slug: string): Promise<HostedRuntime | null> {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/.test(slug)) return null;
  const site = await d.collection("published_sites").doc(slug).get();
  const data = site.data();
  if (!site.exists || !data || !["live", "preview"].includes(String(data.status))) return null;
  const targetSlug = typeof data.alias_of === "string" && data.alias_of ? data.alias_of : slug;
  const target = targetSlug === slug ? site : await d.collection("published_sites").doc(targetSlug).get();
  const runtime = target.data()?.local_runtime as { port?: unknown; container?: unknown } | undefined;
  const port = Number(runtime?.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || typeof runtime?.container !== "string" || !/^qorvyna-project-[a-f0-9]{24}-[a-f0-9]{12}$/.test(runtime.container)) return null;
  return { port, container: runtime.container };
}

function safeRequestPath(segments: string[] = []): string {
  if (segments.some((part) => part === "." || part === ".." || part.includes("\\") || part.includes("\0"))) return "/__qorvyna_invalid_path__";
  return `/${segments.map((part) => encodeURIComponent(part)).join("/")}`;
}

export async function redirectToProjectHost(req: NextRequest, slug: string, segments: string[] = []): Promise<NextResponse> {
  const pathname = safeRequestPath(segments);
  const destination = new URL(`${projectPublicUrl(slug)}${pathname === "/" ? "/" : pathname}${req.nextUrl.search}`);
  return NextResponse.redirect(destination, 307);
}

export async function proxyHostedRuntime(req: NextRequest, runtime: HostedRuntime, segments: string[] = []): Promise<NextResponse> {
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0].trim();
  const proto = (req.headers.get("x-forwarded-proto") || "https").split(",")[0].trim();
  const target = new URL(`http://127.0.0.1:${runtime.port}${safeRequestPath(segments)}${req.nextUrl.search}`);
  const headers = new Headers(req.headers);
  for (const name of ["connection", "content-length", "host", "transfer-encoding", "x-forwarded-host", "x-forwarded-proto"]) headers.delete(name);
  const cookie = req.headers.get("cookie");
  if (cookie) {
    const filtered = cookie.split(";").map((part) => part.trim()).filter((part) => part && part.split("=", 1)[0] !== "__session");
    if (filtered.length) headers.set("cookie", filtered.join("; ")); else headers.delete("cookie");
  }
  if (host) headers.set("x-forwarded-host", host);
  headers.set("x-forwarded-proto", proto);
  headers.set("host", host || target.host);
  const method = req.method.toUpperCase();
  const hasBody = !["GET", "HEAD"].includes(method);
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
    ...(hasBody ? { body: req.body, duplex: "half" } : {}),
  };
  try {
    const upstream = await fetch(target, init);
    const responseHeaders = new Headers(upstream.headers);
    for (const name of ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]) responseHeaders.delete(name);
    const location = responseHeaders.get("location");
    if (location) {
      try {
        const parsed = new URL(location, target);
        if (["127.0.0.1", "localhost"].includes(parsed.hostname)) responseHeaders.set("location", `${proto}://${host}${parsed.pathname}${parsed.search}${parsed.hash}`);
      } catch { /* preserve a relative Location */ }
    }
    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    return new NextResponse(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
  } catch (error) {
    console.error("[QORVYNA] Local project proxy failed", error instanceof Error ? error.message : "unknown error");
    return new NextResponse("This website is temporarily unavailable because its local host is offline.", { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
}
