import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { listActivepiecesTools } from "@/lib/server/mcp/activepieces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const tools = await listActivepiecesTools(user.uid);
    return NextResponse.json({ tools }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "MCP_TOOLS_UNAVAILABLE";
    return NextResponse.json({ error: code.slice(0, 80) }, { status: code === "ACTIVEPIECES_NOT_CONNECTED" ? 409 : 502, headers: { "Cache-Control": "no-store" } });
  }
}
