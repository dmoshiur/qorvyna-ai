import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { adminConfigured, adminDb } from "@/lib/firebase/admin";
import { getSessionUser } from "@/lib/firebase/session";
import { hasPermission, logAudit } from "@/lib/server/rpc";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { getSiteAvailability, setSiteAvailability } from "@/lib/server/site-availability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function adminContext(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return { response: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) };
  if (!adminConfigured()) return { response: NextResponse.json({ error: "DATABASE_NOT_CONFIGURED" }, { status: 503 }) };
  const db = adminDb();
  if (!(await hasPermission(db, user.uid, "system.settings"))) {
    return { response: NextResponse.json({ error: "PERMISSION_DENIED" }, { status: 403 }) };
  }
  return { user, db };
}

export async function GET(req: NextRequest) {
  const context = await adminContext(req);
  if ("response" in context) return context.response;
  return NextResponse.json(await getSiteAvailability(context.db), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const context = await adminContext(req);
  if ("response" in context) return context.response;
  let body: { enabled: boolean };
  try {
    body = z.object({ enabled: z.boolean() }).strict().parse(await req.json());
  } catch {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }
  const status = await setSiteAvailability(context.db, body.enabled, context.user.uid);
  await logAudit(context.db, context.user.uid, body.enabled ? "site_resumed" : "site_paused", "system_settings", "site_availability", "Admin changed site availability.");
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}
