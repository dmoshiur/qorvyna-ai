import { timingSafeEqual } from "node:crypto";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { ActivepiecesOAuthProvider, activepiecesServerUrl, consumePendingOAuth, saveActivepiecesConnection } from "@/lib/server/mcp/activepieces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function equal(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function resultRedirect(origin: string, status: string) {
  const response = NextResponse.redirect(new URL(`/chat?mcp=activepieces-${status}`, origin), 303);
  response.cookies.set("qorvyna_activepieces_oauth", "", { maxAge: 0, path: "/api/mcp/activepieces/callback" });
  return response;
}

export async function GET(req: NextRequest) {
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL || "https://qorvyna.online").origin;
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const code = req.nextUrl.searchParams.get("code") ?? "";
  if (req.nextUrl.searchParams.has("error")) return resultRedirect(origin, "denied");
  const cookieState = req.cookies.get("qorvyna_activepieces_oauth")?.value ?? "";
  const user = await getSessionUser(req);
  if (!user) return resultRedirect(origin, "sign-in-required");
  if (!state || !code || !cookieState || !equal(state, cookieState)) return resultRedirect(origin, "invalid-state");

  try {
    const pending = await consumePendingOAuth(user.uid, state);
    if (!pending) return resultRedirect(origin, "expired");
    const provider = new ActivepiecesOAuthProvider(state, pending);
    const outcome = await auth(provider, { serverUrl: activepiecesServerUrl(), authorizationCode: code });
    if (outcome !== "AUTHORIZED") throw new Error("MCP_OAUTH_NOT_AUTHORIZED");
    await saveActivepiecesConnection(user.uid, {
      clientInformation: provider.clientInformationValue,
      tokens: provider.tokensValue,
      codeVerifier: provider.codeVerifierValue,
      discoveryState: provider.discoveryValue,
    });
    return resultRedirect(origin, "connected");
  } catch {
    // OAuth codes and tokens are intentionally never logged or returned to the browser.
    return resultRedirect(origin, "failed");
  }
}
