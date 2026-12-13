// Cloudflare Workers AI image generation, called from the server only.
// Credentials are resolved from server environment variables or encrypted
// admin settings; they are never exposed to browser code.

import "server-only";
import {
  ImageProviderError,
  isRealSecret,
  type ImageProvider,
  type ImageProviderCredentials,
  type ImageProviderStatus,
} from "@/lib/ai/image/provider";

export const CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const API = "https://api.cloudflare.com/client/v4";
const MODELS = [{ id: CLOUDFLARE_IMAGE_MODEL, label: "FLUX.1 schnell (Cloudflare Workers AI)" }] as const;

function validAccountId(value: string | undefined): value is string {
  return Boolean(value && /^[a-f0-9]{32}$/i.test(value.trim()));
}

function errorCode(status: number): Exclude<ImageProviderStatus["code"], "OK"> {
  if (status === 401 || status === 403) return "AUTH_FAILED";
  if (status === 429) return "RATE_LIMITED";
  if (status === 400 || status === 404) return "MODEL_INVALID";
  return "UNREACHABLE";
}

export const cloudflareImageProvider: ImageProvider = {
  id: "cloudflare",
  label: "Cloudflare Workers AI",
  models: MODELS,

  validate({ apiKey, model, accountId }) {
    if (!isRealSecret(apiKey)) return { ok: false, code: "API_KEY_REQUIRED" };
    if (!validAccountId(accountId)) return { ok: false, code: "ACCOUNT_ID_INVALID" };
    if (model !== CLOUDFLARE_IMAGE_MODEL) return { ok: false, code: "MODEL_INVALID" };
    return { ok: true, code: "OK" };
  },

  async getStatus({ apiKey, model, accountId }, signal): Promise<ImageProviderStatus> {
    const started = Date.now();
    if (!isRealSecret(apiKey) || !validAccountId(accountId)) return { ok: false, code: "NOT_CONFIGURED", latencyMs: 0 };
    try {
      const url = new URL(`${API}/accounts/${accountId}/ai/models/search`);
      url.searchParams.set("task", "Text to Image");
      url.searchParams.set("search", model);
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: signal ?? AbortSignal.timeout(15_000),
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) return { ok: false, code: errorCode(response.status), latencyMs };
      const body = await response.json().catch(() => null) as { result?: Array<{ id?: string }>; success?: boolean } | null;
      const results = body?.result ?? [];
      if (body?.success === false) return { ok: false, code: "UNREACHABLE", latencyMs };
      if (results.length && !results.some((item) => item.id === model)) return { ok: false, code: "MODEL_INVALID", latencyMs };
      return { ok: true, code: "OK", latencyMs };
    } catch {
      return { ok: false, code: "UNREACHABLE", latencyMs: Date.now() - started };
    }
  },

  async generate({ apiKey, model, accountId }, prompt, options) {
    if (!isRealSecret(apiKey) || !validAccountId(accountId)) throw new ImageProviderError("NOT_CONFIGURED", "cloudflare");
    const started = Date.now();
    const modelId = model || CLOUDFLARE_IMAGE_MODEL;
    let response: Response;
    try {
      // Keep the model path separators intact. Encoding the whole model ID
      // turns `@cf/.../...` into one path segment and Cloudflare rejects it.
      const modelPath = modelId.split("/").map(encodeURIComponent).join("/");
      response = await fetch(`${API}/accounts/${accountId}/ai/run/${modelPath}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: prompt.slice(0, 2048), steps: 4 }),
        signal: options?.signal ?? AbortSignal.timeout(120_000),
      });
    } catch {
      throw new ImageProviderError("UNREACHABLE", "cloudflare");
    }
    if (!response.ok) throw new ImageProviderError(errorCode(response.status), "cloudflare");

    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    let b64 = "";
    let mime: "image/png" | "image/jpeg" = contentType === "image/png" ? "image/png" : "image/jpeg";
    if (contentType.startsWith("image/")) {
      b64 = Buffer.from(await response.arrayBuffer()).toString("base64");
    } else {
      const body = await response.json().catch(() => null) as { result?: { image?: string }; image?: string; success?: boolean } | null;
      b64 = body?.result?.image ?? body?.image ?? "";
      if (body?.success === false) throw new ImageProviderError("UNREACHABLE", "cloudflare");
    }
    if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new ImageProviderError("EMPTY_RESULT", "cloudflare");
    return { b64, mime, model: modelId, provider: "cloudflare", latencyMs: Date.now() - started };
  },
};
