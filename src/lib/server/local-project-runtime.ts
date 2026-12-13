import "server-only";

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertSafeProjectPath, withLanguage, type ProjectFile } from "@/lib/projects/paths";

const execFileAsync = promisify(execFile);
const IMAGE = process.env.QORVYNA_PROJECT_NODE_IMAGE?.trim() || "node:22-alpine";
const MAX_ARTIFACT_FILES = 60;
const MAX_ARTIFACT_BYTES = 3_000_000;
// Keep every user's project in a durable, inspectable directory on the QORVYNA
// host. The default is ~/QORVYNA/hosted-sites; operators can move it to another
// disk with QORVYNA_SITES_ROOT without changing the published URL. Keep this
// outside the Next.js source tree so builds never traverse user project files.
// Keep the configured path explicit so Next's file tracer resolves it to this
// external data directory instead of globbing the whole source tree for any
// directory named "users".
const configuredSitesRoot = process.env.QORVYNA_SITES_ROOT?.trim();
const sitesRoot = path.resolve(configuredSitesRoot || path.join(os.homedir(), "QORVYNA", "hosted-sites"));
const runtimeRoot = path.join(sitesRoot, "users");

export class LocalProjectRuntimeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "LocalProjectRuntimeError";
  }
}

export type LocalProjectRuntime = { url: string; container: string; port: number; directory: string; detail: string };

function projectKey(ownerId: string, projectId: string): string {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(ownerId)) throw new LocalProjectRuntimeError("OWNER_ID_INVALID", "The project owner ID is invalid.");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) throw new LocalProjectRuntimeError("PROJECT_ID_INVALID", "The project ID is invalid.");
  return createHash("sha256").update(`${ownerId}:${projectId}`).digest("hex").slice(0, 24);
}

function releaseKey(files: ProjectFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) hash.update(file.path).update("\0").update(file.encoding === "base64" ? file.content : Buffer.from(file.content, "utf8")).update("\0");
  return hash.digest("hex").slice(0, 12);
}

function workspaceFor(ownerId: string, projectId: string, files: ProjectFile[]): { key: string; release: string; path: string; container: string; image: string } {
  const key = projectKey(ownerId, projectId);
  const release = releaseKey(files);
  return {
    key,
    release,
    path: path.join(runtimeRoot, createHash("sha256").update(ownerId).digest("hex").slice(0, 16), "projects", key, "releases", release),
    container: `qorvyna-project-${key}-${release}`,
    image: `qorvyna-project:${key}-${release}`,
  };
}

async function docker(args: string[], timeout = 120_000): Promise<string> {
  try {
    const result = await execFileAsync("docker", args, { timeout, windowsHide: true, maxBuffer: 2_000_000 });
    return String(result.stdout ?? "").trim();
  } catch (error) {
    const item = error as Error & { stdout?: string; stderr?: string; code?: string | number };
    const output = `${item.stderr ?? ""}\n${item.stdout ?? ""}`.trim().slice(-2_000);
    if (item.code === "ENOENT") throw new LocalProjectRuntimeError("DOCKER_NOT_INSTALLED", "Docker Desktop is not installed on this PC.");
    if (/cannot connect|is the docker daemon running|docker daemon/i.test(output)) throw new LocalProjectRuntimeError("DOCKER_NOT_RUNNING", "Docker Desktop is installed but its engine is not running.");
    const detail = output || item.message || "Docker could not complete the project command.";
    throw new LocalProjectRuntimeError("PROJECT_RUNTIME_FAILED", detail);
  }
}

async function ensureNodeImage(): Promise<void> {
  try { await docker(["image", "inspect", IMAGE], 20_000); }
  catch { await docker(["pull", IMAGE], 600_000); }
}

async function writeWorkspace(ownerId: string, projectId: string, files: ProjectFile[]): Promise<{ key: string; path: string; container: string; image: string }> {
  const workspace = workspaceFor(ownerId, projectId, files);
  const resolvedRoot = path.resolve(runtimeRoot);
  const resolvedWorkspace = path.resolve(workspace.path);
  if (!resolvedWorkspace.startsWith(`${resolvedRoot}${path.sep}`)) throw new LocalProjectRuntimeError("PROJECT_PATH_INVALID", "The project workspace path is invalid.");
  await rm(resolvedWorkspace, { recursive: true, force: true });
  await mkdir(resolvedWorkspace, { recursive: true });
  let bytes = 0;
  for (const file of files) {
    const safe = assertSafeProjectPath(file.path);
    const destination = path.resolve(resolvedWorkspace, ...safe.split("/"));
    if (!destination.startsWith(`${resolvedWorkspace}${path.sep}`)) throw new LocalProjectRuntimeError("PROJECT_PATH_INVALID", "A project file path escaped its workspace.");
    const contents = file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content, "utf8");
    bytes += contents.byteLength;
    if (bytes > 20_000_000) throw new LocalProjectRuntimeError("PROJECT_TOO_LARGE", "The project is too large to build on this PC (20 MB source limit).");
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, contents);
  }
  if (!files.length) throw new LocalProjectRuntimeError("NO_FILES", "The project has no source files to run.");
  return workspace;
}

function packageInfo(files: ProjectFile[]): { scripts: Record<string, string>; hasLock: boolean } | null {
  const manifest = files.find((file) => file.path.toLowerCase() === "package.json" && file.encoding !== "base64");
  if (!manifest) return null;
  try {
    const parsed = JSON.parse(manifest.content) as { scripts?: Record<string, unknown> };
    const scripts = Object.fromEntries(Object.entries(parsed.scripts ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    return { scripts, hasLock: files.some((file) => /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json)$/i.test(file.path)) };
  } catch {
    throw new LocalProjectRuntimeError("PACKAGE_JSON_INVALID", "package.json is not valid JSON.");
  }
}

function mountPath(workspace: string): string {
  return `${path.resolve(workspace).replace(/\\/g, "/") }:/workspace`;
}

async function writeProjectFiles(ownerId: string, projectId: string, files: ProjectFile[]): Promise<string> {
  const workspace = await writeWorkspace(ownerId, projectId, files);
  const hasDockerfile = files.some((file) => file.path.toLowerCase() === "dockerfile");
  const hasStaticEntry = files.some((file) => /^(?:\.\/)?index\.html?$/i.test(file.path));
  if (hasDockerfile) {
    await docker(["build", "--tag", workspace.image, "--file", "Dockerfile", workspace.path], 600_000);
  } else if (packageInfo(files) || hasStaticEntry) await ensureNodeImage();
  return workspace.path;
}

export async function buildNodeStaticProject(ownerId: string, projectId: string, files: ProjectFile[]): Promise<ProjectFile[]> {
  const manifest = packageInfo(files);
  if (!manifest?.scripts.build) throw new LocalProjectRuntimeError("PROJECT_BUILD_SCRIPT_MISSING", "This framework project needs a package.json build script before it can be published as a static site.");
  const workspace = workspaceFor(ownerId, projectId, files);
  await rm(workspace.path, { recursive: true, force: true });
  const root = await writeProjectFiles(ownerId, projectId, files);
  const install = manifest.hasLock ? "npm ci --no-audit --no-fund" : "npm install --no-audit --no-fund";
  await docker([
    "run", "--rm", "--cpus=6", "--memory=6g", "--pids-limit=512", "--network=bridge",
    "--volume", mountPath(root), "--workdir", "/workspace", "--env", "CI=1", "--env", "HOME=/tmp",
    IMAGE, "sh", "-lc", `${install} && npm run build`,
  ], 600_000);

  let outputRoot = "";
  for (const candidate of ["dist", "build", "out"]) {
    try { await access(path.join(root, candidate)); outputRoot = path.join(root, candidate); break; } catch { /* try the next framework output folder */ }
  }
  if (!outputRoot) throw new LocalProjectRuntimeError("STATIC_BUILD_OUTPUT_NOT_FOUND", "The build command finished but did not produce a dist/, build/ or out/ directory. Add a static-export build for public hosting, or run it as a local server instead.");

  const compiled: ProjectFile[] = [];
  let totalBytes = 0;
  const collect = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name === ".DS_Store") continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) { await collect(absolute); continue; }
      if (!entry.isFile() || entry.name.endsWith(".map")) continue;
      const relative = path.relative(outputRoot, absolute).split(path.sep).join("/");
      const data = await readFile(absolute);
      totalBytes += data.byteLength;
      if (compiled.length >= MAX_ARTIFACT_FILES || totalBytes > MAX_ARTIFACT_BYTES) {
        throw new LocalProjectRuntimeError("STATIC_BUILD_TOO_LARGE", "The compiled website exceeds the current hosting limits (60 files or 3 MB). Optimize the build output and try again.");
      }
      const extension = path.extname(relative).toLowerCase();
      const text = [".html", ".htm", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".xml", ".webmanifest"].includes(extension);
      compiled.push(withLanguage({ path: relative, content: text ? data.toString("utf8") : data.toString("base64"), encoding: text ? "utf8" : "base64" }));
    }
  };
  await collect(outputRoot);
  if (!compiled.some((file) => /(^|\/)index\.html?$/i.test(file.path))) {
    throw new LocalProjectRuntimeError("STATIC_ENTRY_NOT_FOUND", "The framework build did not output an index.html. Configure a static export or run this as a local server instead.");
  }
  return compiled;
}

export async function startLocalProjectRuntime(ownerId: string, projectId: string, files: ProjectFile[]): Promise<LocalProjectRuntime> {
  const workspace = workspaceFor(ownerId, projectId, files);
  const manifest = packageInfo(files);
  const dockerfile = files.some((file) => file.path.toLowerCase() === "dockerfile");
  const staticSite = !manifest && !dockerfile && files.some((file) => /^(?:\.\/)?index\.html?$/i.test(file.path));
  if (!manifest && !dockerfile && !staticSite) throw new LocalProjectRuntimeError("RUNTIME_ENTRY_MISSING", "Add package.json with start/dev scripts, a Dockerfile, or a root index.html for a static website.");
  if (manifest && !manifest.scripts.start && !manifest.scripts.dev && !dockerfile) {
    throw new LocalProjectRuntimeError("RUNTIME_SCRIPT_MISSING", "package.json needs a start or dev script so the PC can run this project.");
  }
  await docker(["rm", "--force", workspace.container], 30_000).catch(() => "");
  const active = await docker(["ps", "--filter", "label=qorvyna.managed=project-runtime", "--format", "{{.Names}}"], 20_000);
  const activeProjects = new Set((active ? active.split(/\r?\n/) : []).map((name) => name.match(/^qorvyna-project-([a-f0-9]{24})-/)?.[1]).filter(Boolean));
  const maximum = Math.max(1, Math.min(12, Number(process.env.QORVYNA_MAX_LOCAL_SITES) || 4));
  activeProjects.delete(workspace.key);
  const activeCount = activeProjects.size;
  if (activeCount >= maximum) throw new LocalProjectRuntimeError("LOCAL_HOST_CAPACITY", `The local website host is at capacity (${maximum} active sites). Stop an unused site or raise QORVYNA_MAX_LOCAL_SITES.`);
  const root = await writeProjectFiles(ownerId, projectId, files);
  if (dockerfile) {
    const dockerfileText = files.find((file) => file.path.toLowerCase() === "dockerfile")?.content ?? "";
    const port = Number(dockerfileText.match(/^\s*EXPOSE\s+(\d+)/im)?.[1] ?? 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new LocalProjectRuntimeError("RUNTIME_PORT_INVALID", "The Dockerfile must expose a valid app port.");
    await docker(["build", "--tag", workspace.image, "--file", "Dockerfile", root], 600_000);
    await docker([
      "run", "--detach", "--name", workspace.container, "--restart", "unless-stopped", "--init",
      "--cpus=4", "--memory=6g", "--pids-limit=384", "--publish", `127.0.0.1::${port}`,
      "--env", `PORT=${port}`, "--env", "HOST=0.0.0.0", "--env", "NODE_ENV=production",
      "--label", "qorvyna.managed=project-runtime", "--label", `qorvyna.project=${workspace.key}`, workspace.image,
    ], 60_000);
  } else if (staticSite) {
    await ensureNodeImage();
    const staticServer = `const http=require('node:http'),fs=require('node:fs'),path=require('node:path');const root=path.resolve('/workspace');const types={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.ico':'image/x-icon','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8'};http.createServer((req,res)=>{let target;try{target=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname))}catch{res.writeHead(400).end();return}if(!target.startsWith(root+path.sep)){res.writeHead(403).end();return}fs.stat(target,(err,stat)=>{if(!err&&stat.isDirectory())target=path.join(target,'index.html');fs.readFile(target,(readErr,data)=>{if(readErr){res.writeHead(404,{'Cache-Control':'no-store'}).end('Not found');return}res.writeHead(200,{'Content-Type':types[path.extname(target).toLowerCase()]||'application/octet-stream','X-Content-Type-Options':'nosniff'}).end(data)})})}).listen(3000,'0.0.0.0')`;
    await docker([
      "run", "--detach", "--name", workspace.container, "--restart", "unless-stopped", "--init",
      "--cpus=2", "--memory=1g", "--pids-limit=128", "--network=bridge", "--publish", "127.0.0.1::3000",
      "--volume", `${mountPath(root)}:ro`, "--env", "PORT=3000", "--label", "qorvyna.managed=project-runtime",
      "--label", `qorvyna.project=${workspace.key}`, IMAGE, "node", "-e", staticServer,
    ], 60_000);
  } else {
    await ensureNodeImage();
    const install = manifest!.hasLock ? "npm ci --no-audit --no-fund" : "npm install --no-audit --no-fund";
    const build = manifest!.scripts.build ? " && npm run build" : "";
    const startName = manifest!.scripts.start ? "start" : "dev";
    const startScript = manifest!.scripts[startName] ?? "";
    let start = `npm run ${startName}`;
    // Vite and Next do not consistently use PORT/HOST the way a custom Node
    // server does. Pass the bound address explicitly so Docker's published
    // port matches the process listening inside the container.
    if (/(^|\s)(?:vite|vite\s+preview)(?:\s|$)/i.test(startScript)) {
      start += " -- --host 0.0.0.0 --port 3000";
    } else if (/(^|\s)next\s+(?:dev|start)(?:\s|$)/i.test(startScript)) {
      start += " -- --hostname 0.0.0.0 --port 3000";
    }
    const shell = `${install}${build} && ${start}`;
    await docker([
      "run", "--detach", "--name", workspace.container, "--restart", "unless-stopped", "--init",
      "--cpus=4", "--memory=6g", "--pids-limit=384", "--network=bridge", "--publish", "127.0.0.1::3000",
      "--volume", mountPath(root), "--workdir", "/workspace", "--env", "PORT=3000", "--env", "HOST=0.0.0.0",
      "--env", "NODE_ENV=production", "--label", "qorvyna.managed=project-runtime", "--label", `qorvyna.project=${workspace.key}`,
      IMAGE, "sh", "-lc", shell,
    ], 60_000);
  }
  const portText = await docker(["port", workspace.container], 20_000);
  const match = portText.match(/127\.0\.0\.1:(\d+)/) ?? portText.match(/:(\d+)/);
  const port = Number(match?.[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const logs = await docker(["logs", "--tail", "60", workspace.container], 20_000).catch((error) => error instanceof Error ? error.message : "");
    await docker(["rm", "--force", workspace.container], 30_000).catch(() => "");
    throw new LocalProjectRuntimeError("RUNTIME_PORT_UNAVAILABLE", `Docker did not expose the project's local port. ${logs.slice(-1_200)}`);
  }

  let ready = false;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
      if (response.status < 500) { ready = true; break; }
    } catch { /* app is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  if (!ready) {
    const logs = await docker(["logs", "--tail", "80", workspace.container], 20_000).catch((error) => error instanceof Error ? error.message : "");
    await docker(["rm", "--force", workspace.container], 30_000).catch(() => "");
    throw new LocalProjectRuntimeError("RUNTIME_START_FAILED", `The Docker container started but the app did not answer on port ${port}. ${logs.slice(-1_500)}`);
  }
  const previous = await docker(["ps", "--filter", `label=qorvyna.project=${workspace.key}`, "--filter", "label=qorvyna.managed=project-runtime", "--format", "{{.ID}} {{.Names}}"], 20_000);
  const oldContainers = previous.split(/\r?\n/).map((row) => row.trim().split(/\s+/, 2)).filter(([, name]) => Boolean(name) && name !== workspace.container).map(([id]) => id).filter((id) => /^[a-f0-9]{12,64}$/i.test(id));
  if (oldContainers.length) await docker(["rm", "--force", ...oldContainers], 30_000).catch(() => "");
  return {
    url: `http://127.0.0.1:${port}/`,
    container: workspace.container,
    port,
    directory: root,
    detail: `Project files are saved in ${root}; the isolated Docker app is responding on 127.0.0.1:${port}.`,
  };
}

export async function stopLocalProjectRuntime(container: string): Promise<void> {
  if (!/^qorvyna-project-[a-f0-9]{24}-[a-f0-9]{12}$/.test(container)) return;
  await docker(["rm", "--force", container], 30_000).catch(() => "");
}
