// List the Vercel projects the server token can access (never exposes the token).
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { safeAdminDb, isPlatformAdmin } from "@/lib/agentops/server";
import { listVercelProjects, RpcError } from "@/lib/server/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  // These endpoints act on the platform-wide Vercel token, not a user-owned connection.
  if (!(await isPlatformAdmin(safeAdminDb(), user.uid))) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  try {
    return NextResponse.json({ projects: await listVercelProjects() });
  } catch (err) {
    if (err instanceof RpcError) return NextResponse.json({ error: err.code }, { status: err.status });
    console.error("[QORVYNA] vercel projects failed", err);
    return NextResponse.json({ error: "VERCEL_ERROR" }, { status: 502 });
  }
}
