// Keep the public-site registry's stable loopback port fixed even when Docker
// assigns a different host port after the engine recreates a project runtime.
const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const container = process.env.QORVYNA_ROLEXY_CONTAINER || "qorvyna-project-56138381f6cff45d4ebf8719-6e453461b41c";
const listenPort = Number(process.env.QORVYNA_ROLEXY_PROXY_PORT || 62747);
let cachedPort = 0;
let cacheExpiresAt = 0;
let lookupInProgress = null;

async function runtimePort() {
  if (Date.now() < cacheExpiresAt) return cachedPort;
  if (lookupInProgress) return lookupInProgress;
  lookupInProgress = execFileAsync("docker", [
    "inspect", "--format",
    "{{if .State.Running}}{{(index (index .NetworkSettings.Ports \"3000/tcp\") 0).HostPort}}{{end}}",
    container,
  ], { windowsHide: true, timeout: 4000, maxBuffer: 32_000 })
    .then(({ stdout }) => {
      const port = Number(String(stdout).trim());
      cachedPort = Number.isSafeInteger(port) && port > 0 && port < 65536 ? port : 0;
      cacheExpiresAt = Date.now() + 1000;
      return cachedPort;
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
    response.end("The local Rolexy runtime is starting.");
    return;
  }

  const headers = { ...request.headers };
  for (const header of ["connection", "content-length", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]) delete headers[header];
  const upstream = http.request({ hostname: "127.0.0.1", port, method: request.method, path: request.url, headers }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end("The local Rolexy runtime is temporarily unavailable.");
    cacheExpiresAt = 0;
  });
  request.pipe(upstream);
});

server.listen(listenPort, "127.0.0.1");
