import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { disconnectActivepieces } from "@/lib/server/mcp/activepieces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  await disconnectActivepieces(user.uid);
  return NextResponse.json({ ok: true, note: "Local credentials removed. Revoke the client in Activepieces MCP settings to invalidate its server-side grant." }, { headers: { "Cache-Control": "no-store" } });
}
