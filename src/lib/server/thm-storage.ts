import { randomUUID } from "node:crypto";
import { adminDb, nowTs } from "@/lib/firebase/admin";

const MAX_MEDIA_BYTES = 40 * 1024 * 1024;
const ALLOWED_MEDIA_TYPES = new Set([
  "image/png", "image/jpeg", "image/webp",
  "audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/opus", "audio/wav", "audio/webm", "audio/3gpp",
  "video/mp4", "video/webm", "video/quicktime", "video/x-matroska",
]);

function settings() {
  const base = process.env.THM_STORAGE_BASE_URL?.trim().replace(/\/+$/, "") ?? "";
  const key = process.env.THM_STORAGE_API_KEY?.trim() ?? "";
  if (!base || !key) throw new Error("THM_STORAGE_NOT_CONFIGURED");
  const url = new URL(base);
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error("THM_STORAGE_URL_INVALID");
  }
  return { base, key, origin: url.origin };
}

function safeFilename(value: string): string {
  const name = value.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  return name.slice(0, 180) || "upload";
}

export function isAllowedChatMedia(mime: string): boolean {
  return ALLOWED_MEDIA_TYPES.has(mime.toLowerCase().split(";")[0]);
}

export async function storeChatMedia(input: {
  uid: string;
  bytes: Buffer;
  filename: string;
  mimeType: string;
}): Promise<{ id: string; name: string; mimeType: string; size: number }> {
  const mimeType = input.mimeType.toLowerCase().split(";")[0];
  if (!input.bytes.length || input.bytes.length > MAX_MEDIA_BYTES) throw new Error("MEDIA_SIZE_INVALID");
  if (!isAllowedChatMedia(mimeType)) throw new Error("MEDIA_TYPE_UNSUPPORTED");
  const { base, key } = settings();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(input.bytes)], { type: mimeType }), safeFilename(input.filename));
  form.append("title", safeFilename(input.filename));
  form.append("category", "QORVYNA Chat");
  const response = await fetch(`${base}/files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
  });
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: { file?: { id?: string } } } | null;
  const thmFileId = payload?.data?.file?.id;
  if (!response.ok || !payload?.success || typeof thmFileId !== "string" || !thmFileId) {
    throw new Error(response.status === 403 ? "THM_STORAGE_SCOPE_ERROR" : "THM_STORAGE_UPLOAD_FAILED");
  }
  const id = randomUUID();
  const name = safeFilename(input.filename);
  await adminDb().collection("chat_media_assets").doc(id).create({
    user_id: input.uid,
    provider: "thm-cloud",
    provider_file_id: thmFileId,
    filename: name,
    mime_type: mimeType,
    size_bytes: input.bytes.length,
    created_at: nowTs(),
  });
  return { id, name, mimeType, size: input.bytes.length };
}

export async function getOwnedChatMedia(uid: string, assetId: string): Promise<{
  id: string; thmFileId: string; filename: string; mimeType: string; size: number;
} | null> {
  if (!/^[a-f0-9-]{36}$/i.test(assetId)) return null;
  const snapshot = await adminDb().collection("chat_media_assets").doc(assetId).get().catch(() => null);
  const data = snapshot?.data();
  if (!snapshot?.exists || data?.user_id !== uid || data?.provider !== "thm-cloud" || typeof data?.provider_file_id !== "string") return null;
  return {
    id: assetId,
    thmFileId: data.provider_file_id,
    filename: typeof data.filename === "string" ? data.filename : "upload",
    mimeType: typeof data.mime_type === "string" ? data.mime_type : "application/octet-stream",
    size: Number(data.size_bytes ?? 0),
  };
}

export async function downloadOwnedChatMedia(uid: string, assetId: string): Promise<{
  metadata: NonNullable<Awaited<ReturnType<typeof getOwnedChatMedia>>>;
  bytes: Buffer;
} | null> {
  const metadata = await getOwnedChatMedia(uid, assetId);
  if (!metadata || metadata.size <= 0 || metadata.size > MAX_MEDIA_BYTES) return null;
  const { base, key, origin } = settings();
  const metadataResponse = await fetch(`${base}/files/${encodeURIComponent(metadata.thmFileId)}/download`, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await metadataResponse.json().catch(() => null) as { success?: boolean; data?: { url?: string } } | null;
  const signedUrl = payload?.data?.url;
  if (!metadataResponse.ok || !payload?.success || typeof signedUrl !== "string") return null;
  // THM Cloud returns deployment-relative signed URLs so callers using a
  // tunnel keep the origin they reached the gateway with. Resolve those
  // paths against the configured origin while still rejecting cross-origin
  // download targets.
  const url = new URL(signedUrl, origin);
  if (url.origin !== origin || (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname))) return null;
  const fileResponse = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(45_000) });
  if (!fileResponse.ok) return null;
  const declaredLength = Number(fileResponse.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_MEDIA_BYTES) return null;
  const bytes = Buffer.from(await fileResponse.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) return null;
  return { metadata, bytes };
}
