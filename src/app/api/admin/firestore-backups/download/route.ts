import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { adminConfigured, adminDb } from "@/lib/firebase/admin";
import { getSessionUser } from "@/lib/firebase/session";
import { hasPermission } from "@/lib/server/rpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const user = await getSessionUser(request);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!adminConfigured() || !(await hasPermission(adminDb(), user.uid, "system.settings"))) {
    return NextResponse.json({ error: "PERMISSION_DENIED" }, { status: 403 });
  }
  const name = request.nextUrl.searchParams.get("name") || "";
  if (!name.endsWith(".sqlite") || path.basename(name) !== name || name.includes("..")) {
    return NextResponse.json({ error: "BAD_BACKUP_NAME" }, { status: 400 });
  }
  const root = path.resolve(process.env.QORVYNA_BACKUP_DIR || path.join(process.cwd(), "data", "backups", "firestore"));
  const target = path.resolve(root, name);
  if (!target.startsWith(`${root}${path.sep}`)) return NextResponse.json({ error: "BAD_BACKUP_NAME" }, { status: 400 });
  try {
    const info = await stat(target);
    if (!info.isFile() || info.size < 100) return NextResponse.json({ error: "BACKUP_NOT_FOUND" }, { status: 404 });
    const contents = await readFile(target);
    return new NextResponse(contents, {
      headers: {
        "Content-Type": "application/vnd.sqlite3",
        "Content-Length": String(contents.byteLength),
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "BACKUP_NOT_FOUND" }, { status: 404 });
  }
}
