import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { adminDb } from "@/lib/firebase/admin";
import { executeAgentTool } from "@/lib/server/tool-gateway";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  let input: z.infer<typeof bodySchema>;
  try {
    input = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }
  const result = await executeAgentTool(adminDb(), user, "activepieces.run_tool", {
    name: input.name,
    arguments: input.arguments,
  }, { approvalId: input.approval_id });
  const status = result.ok ? 200 : result.error === "APPROVAL_REQUIRED" || result.error === "APPROVAL_INVALID" ? 403 : 502;
  return NextResponse.json(result, { status, headers: { "Cache-Control": "no-store" } });
}

const bodySchema = z.object({
  approval_id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  arguments: z.record(z.unknown()).default({}),
}).strict();
