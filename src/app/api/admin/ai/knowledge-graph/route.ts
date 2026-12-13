import { NextRequest, NextResponse } from "next/server";
import { adminConfigured, adminDb } from "@/lib/firebase/admin";
import { getSessionUser } from "@/lib/firebase/session";
import { hasPermission } from "@/lib/server/rpc";
import { ragKnowledgeGraph } from "@/lib/server/rag";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!adminConfigured()) return NextResponse.json({ error: "DATABASE_NOT_CONFIGURED" }, { status: 503 });
  const db = adminDb();
  if (!(await hasPermission(db, user.uid, "ai.view"))) return NextResponse.json({ error: "PERMISSION_DENIED" }, { status: 403 });
  try {
    return NextResponse.json(await ragKnowledgeGraph(db, 120), { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "GRAPH_UNAVAILABLE" }, { status: 503 });
  }
}
