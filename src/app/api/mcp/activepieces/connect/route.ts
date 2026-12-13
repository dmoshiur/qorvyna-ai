import { randomBytes } from "node:crypto";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { ActivepiecesOAuthProvider, activepiecesServerUrl, savePendingOAuth } from "@/lib/server/mcp/activepieces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  const appOrigin = new URL(process.env.NEXT_PUBLIC_APP_URL || "https://qorvyna.online").origin;
  if (!user) return NextResponse.redirect(new URL("/login?next=%2Fchat", appOrigin), 303);
  const state = randomBytes(32).toString("base64url");
  try {
    const provider = new ActivepiecesOAuthProvider(state);
    const outcome = await auth(provider, { serverUrl: activepiecesServerUrl() });
    if (outcome !== "REDIRECT" || !provider.authorizationUrl) throw new Error("MCP_OAUTH_REDIRECT_MISSING");
    await savePendingOAuth(user.uid, state, provider);
    const response = NextResponse.redirect(provider.authorizationUrl, 303);
    response.cookies.set("qorvyna_activepieces_oauth", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: appOrigin.startsWith("https://"),
      maxAge: 10 * 60,
      path: "/api/mcp/activepieces/callback",
    });
    return response;
  } catch {
    return NextResponse.redirect(new URL("/chat?mcp=activepieces-unavailable", appOrigin), 303);
  }
}
