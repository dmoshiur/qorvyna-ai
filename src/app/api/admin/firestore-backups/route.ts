import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { adminConfigured, adminDb } from "@/lib/firebase/admin";
import { getSessionUser } from "@/lib/firebase/session";
import { hasPermission } from "@/lib/server/rpc";
import { mutationCsrfResponse } from "@/lib/server/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const globalState = globalThis as typeof globalThis & { __qorvynaFirestoreBackupRunning?: boolean };
const backupRoot = () => path.resolve(process.env.QORVYNA_BACKUP_DIR || path.join(process.cwd(), "data", "backups", "firestore"));
const jobFile = () => path.join(backupRoot(), "backup-job.json");

async function authorize(request: NextRequest) {
  const user = await getSessionUser(request);
  if (!user) return { response: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) };
  if (!adminConfigured()) return { response: NextResponse.json({ error: "DATABASE_NOT_CONFIGURED" }, { status: 503 }) };
  if (!(await hasPermission(adminDb(), user.uid, "system.settings"))) {
    return { response: NextResponse.json({ error: "PERMISSION_DENIED" }, { status: 403 }) };
  }
  return { user };
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  const root = backupRoot();
  await mkdir(root, { recursive: true });
  const entries = await readdir(root, { withFileTypes: true });
  const backups = await Promise.all(entries.filter((entry) => entry.isFile() && entry.name.endsWith(".sqlite")).map(async (entry) => {
    const info = await stat(path.join(root, entry.name));
    return { name: entry.name, bytes: info.size, createdAt: info.mtime.toISOString() };
  }));
  backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let job: { status: "idle" | "running" | "complete" | "failed"; startedAt?: string; finishedAt?: string; exitCode?: number; error?: string } = { status: "idle" };
  try { job = JSON.parse(await readFile(jobFile(), "utf8")); } catch { /* no prior backup job */ }
  if (job.status === "running" && !globalState.__qorvynaFirestoreBackupRunning) job = { ...job, status: "failed", error: "Backup process ended before it could record completion.", finishedAt: new Date().toISOString() };
  return NextResponse.json({ backups, job });
}

const schema = z.object({ action: z.literal("export") });
export async function POST(request: NextRequest) {
  const csrf = mutationCsrfResponse(request);
  if (csrf) return csrf;
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  let body: z.infer<typeof schema>;
  try { body = schema.parse(await request.json()); } catch { return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 }); }
  if (body.action !== "export") return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  if (globalState.__qorvynaFirestoreBackupRunning) return NextResponse.json({ error: "BACKUP_RUNNING" }, { status: 409 });

  const root = backupRoot();
  await mkdir(root, { recursive: true });
  if (process.platform === "win32") {
    const acl = spawnSync("icacls", [root, "/inheritance:r", "/grant:r", `${process.env.USERDOMAIN}\\${process.env.USERNAME}:(OI)(CI)F`, "SYSTEM:(OI)(CI)F", "Administrators:(OI)(CI)F"], { encoding: "utf8" });
    if (acl.status !== 0) return NextResponse.json({ error: "BACKUP_STORAGE_PERMISSIONS_FAILED" }, { status: 500 });
  }
  const startedAt = new Date().toISOString();
  const state = { status: "running", startedAt };
  await writeFile(jobFile(), JSON.stringify(state, null, 2), { encoding: "utf8" });
  const script = path.join(process.cwd(), "scripts", "export-firestore-sqlite.mjs");
  const child = spawn(process.execPath, [script], {
    cwd: process.cwd(),
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
    env: { ...process.env, QORVYNA_BACKUP_DIR: root },
  });
  globalState.__qorvynaFirestoreBackupRunning = true;
  child.unref();
  child.once("error", async () => {
    globalState.__qorvynaFirestoreBackupRunning = false;
    await writeFile(jobFile(), JSON.stringify({ status: "failed", startedAt, finishedAt: new Date().toISOString() }, null, 2), "utf8").catch(() => {});
  });
  child.once("close", async (code) => {
    globalState.__qorvynaFirestoreBackupRunning = false;
    let saved: Record<string, unknown> = {};
    try { saved = JSON.parse(await readFile(jobFile(), "utf8")); } catch { /* process ended before status write */ }
    await writeFile(jobFile(), JSON.stringify({ ...saved, status: code === 0 ? "complete" : "failed", startedAt, finishedAt: new Date().toISOString(), exitCode: code }, null, 2), "utf8").catch(() => {});
  });
  return NextResponse.json({ ok: true, job: state }, { status: 202 });
}
