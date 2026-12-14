// Route the Paper Nest public hostname through a stable loopback port to its
// currently published QORVYNA project runtime, even when Docker reassigns ports.
const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const projectKey = process.env.QORVYNA_ROLEXY_PROJECT || "425af9cd40719f00c89209ad";
const listenPort = Number(process.env.QORVYNA_ROLEXY_PROXY_PORT || 62747);
let cachedPort = 0;
let cacheExpiresAt = 0;
let lookupInProgress = null;

async function runtimePort() {
  if (Date.now() < cacheExpiresAt) return cachedPort;
  if (lookupInProgress) return lookupInProgress;
  lookupInProgress = execFileAsync("docker", [
    "ps", "--filter", `label=qorvyna.project=${projectKey}`,
    "--filter", "label=qorvyna.managed=project-runtime", "--format", "{{.Names}}",
  ], { windowsHide: true, timeout: 5000, maxBuffer: 32_000 })
    .then(async ({ stdout }) => {
      const container = String(stdout).split(/\r?\n/).map((v) => v.trim()).find(Boolean);
      if (!container) return 0;
      const result = await execFileAsync("docker", [
        "inspect", "--format",
        "{{if .State.Running}}{{(index (index .NetworkSettings.Ports \"3000/tcp\") 0).HostPort}}{{end}}",
        container,
      ], { windowsHide: true, timeout: 4000, maxBuffer: 32_000 });
      const port = Number(String(result.stdout).trim());
      return Number.isSafeInteger(port) && port > 0 && port < 65536 ? port : 0;
    })
    .then((port) => {
      cachedPort = port;
      cacheExpiresAt = Date.now() + 1000;
      return port;
    })
    .catch(() => {
      cachedPort = 0;
      cacheExpiresAt = Date.now() + 1000;
      return 0;
    })
    .finally(() => { lookupInProgress = null; });
  return lookupInProgress;
}

const server = http.createServer(async (request, response) => {
  const port = await runtimePort();
  if (!port) {
    response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("The published project runtime is starting.");
    return;
  }
  const headers = { ...request.headers };
  for (const header of ["connection", "content-length", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]) delete headers[header];
  let pathname = request.url || "/";
  if (pathname === "/" || pathname.startsWith("/?")) pathname = `/index.html${pathname.slice(1)}`;
  const upstream = http.request({ hostname: "127.0.0.1", port, method: request.method, path: pathname, headers }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("The published project runtime is temporarily unavailable.");
    cacheExpiresAt = 0;
  });
  request.pipe(upstream);
});

server.listen(listenPort, "127.0.0.1");