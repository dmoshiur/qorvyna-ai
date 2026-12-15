// Resolve each published QORVYNA hostname to its current live project. The
// Cloudflare wildcard points here, so every generated subdomain gets the
// container (or stored-file route) recorded for that exact host.
const http = require("node:http");
const path = require("node:path");
const { loadEnvConfig } = require("@next/env");

const repoRoot = path.resolve(__dirname, "..");
loadEnvConfig(repoRoot);

const listenPort = Number(process.env.QORVYNA_PROJECT_PROXY_PORT || 62747);
const appPort = Number(process.env.QORVYNA_PORT || 3003);
const domain = (process.env.QORVYNA_PROJECTS_DOMAIN || "thamjj13.top").trim().toLowerCase().replace(/\.$/, "");
const cache = new Map();
const CACHE_MS = 4_000;

function response(res, status, message) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(message);
}

async function readDoc(collection, id) {
  const base = process.env.QORVYNA_SUPABASE_REST_URL?.trim().replace(/\/+$/, "");
  const key = process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base || !key) throw new Error("HOSTING_STORE_UNAVAILABLE");
  const result = await fetch(`${base}/rpc/qorvyna_docs_get`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ p_collection_path: collection, p_document_id: id }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!result.ok) throw new Error("HOSTING_STORE_UNAVAILABLE");
  return result.json();
}

async function lookup(host) {
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug)) return null;
  const cached = cache.get(slug);
  if (cached && cached.expires > Date.now()) return cached.value;
  const work = (async () => {
    let row = await readDoc("published_sites", slug);
    let data = row?.data;
    if (!row || !data || data.status !== "live") return null;
    const targetSlug = typeof data.alias_of === "string" && data.alias_of ? data.alias_of : slug;
    if (targetSlug !== slug) {
      row = await readDoc("published_sites", targetSlug);
      data = row?.data;
      if (!row || !data || data.status !== "live") return null;
    }
    const runtime = data.local_runtime && typeof data.local_runtime === "object" ? data.local_runtime : null;
    const port = Number(runtime?.port);
    const container = typeof runtime?.container === "string" && /^qorvyna-project-[a-f0-9]{24}-[a-f0-9]{12}$/.test(runtime.container) ? runtime.container : "";
    if (runtime && (!Number.isSafeInteger(port) || port < 1 || port > 65535 || !container)) return null;
    return { slug, targetSlug, port: runtime ? port : null };
  })();
  cache.set(slug, { value: work, expires: Date.now() + CACHE_MS });
  try { return await work; }
  catch (error) { cache.delete(slug); throw error; }
}

function forward(req, res, targetPort, targetPath, targetHost) {
  const headers = { ...req.headers, host: targetHost };
  for (const header of ["connection", "content-length", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]) delete headers[header];
  const upstream = http.request({ hostname: "127.0.0.1", port: targetPort, method: req.method, path: targetPath, headers }, (reply) => {
    const responseHeaders = { ...reply.headers, "cache-control": "no-store", "x-content-type-options": "nosniff" };
    for (const header of ["connection", "keep-alive", "transfer-encoding", "upgrade"]) delete responseHeaders[header];
    res.writeHead(reply.statusCode || 502, responseHeaders);
    reply.pipe(res);
  });
  upstream.setTimeout(15_000, () => upstream.destroy(new Error("UPSTREAM_TIMEOUT")));
  upstream.on("error", () => { if (!res.headersSent) response(res, 503, "The published QORVYNA project is temporarily unavailable."); else res.end(); });
  req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url || "/", "http://qorvyna-project-proxy"); }
  catch { response(res, 400, "Invalid request URL."); return; }
  const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  let site;
  try { site = await lookup(host); }
  catch { response(res, 503, "Project hosting lookup is temporarily unavailable."); return; }
  if (!site) { response(res, 404, "No live QORVYNA project is registered for this hostname."); return; }
  let targetPath = `${url.pathname}${url.search}`;
  if (url.pathname === "/") targetPath = `/index.html${url.search}`;
  // Local-runtime projects are served from their current Docker-published
  // port. File-backed projects go through QORVYNA's safe published-file route.
  if (site.port) forward(req, res, site.port, targetPath, host);
  else forward(req, res, appPort, `/s/${encodeURIComponent(site.slug)}${targetPath}`, host);
});

server.listen(listenPort, "127.0.0.1");
