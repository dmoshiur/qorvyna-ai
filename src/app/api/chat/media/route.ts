import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/firebase/session";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { storeChatMedia } from "@/lib/server/thm-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

type UploadedFile = {
  name: string;
  type: string;
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

function isUploadedFile(value: FormDataEntryValue | null | undefined): value is File & UploadedFile {
  // `instanceof File` is unreliable across Node/Next runtimes: a valid
  // multipart File can come from a different Web API realm than the global
  // File constructor. Validate the actual File surface instead.
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<UploadedFile>;
  return typeof candidate.name === "string"
    && typeof candidate.type === "string"
    && typeof candidate.size === "number"
    && typeof candidate.arrayBuffer === "function";
}

export async function POST(request: NextRequest) {
  const csrf = mutationCsrfResponse(request);
  if (csrf) return csrf;
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!isUploadedFile(file)) return NextResponse.json({ error: "MEDIA_REQUIRED" }, { status: 400 });
  if (!file.size || file.size > 40 * 1024 * 1024) return NextResponse.json({ error: "MEDIA_SIZE_INVALID" }, { status: 413 });
  try {
    const stored = await storeChatMedia({
      uid: user.uid,
      bytes: Buffer.from(await file.arrayBuffer()),
      filename: file.name,
      mimeType: file.type,
    });
    return NextResponse.json({ media: stored }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof Error ? error.message : "THM_STORAGE_UPLOAD_FAILED";
    const status = code === "THM_STORAGE_NOT_CONFIGURED" ? 503 : code === "MEDIA_TYPE_UNSUPPORTED" ? 415 : code === "MEDIA_SIZE_INVALID" ? 413 : 502;
    return NextResponse.json({ error: ["THM_STORAGE_NOT_CONFIGURED", "THM_STORAGE_SCOPE_ERROR", "THM_STORAGE_URL_INVALID", "MEDIA_TYPE_UNSUPPORTED", "MEDIA_SIZE_INVALID"].includes(code) ? code : "THM_STORAGE_UPLOAD_FAILED" }, { status });
  }
}
