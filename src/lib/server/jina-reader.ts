import "server-only";

export type JinaReadResult = { url: string; title: string; content: string };

const MAX_READER_URLS = 2;
const READER_TIMEOUT_MS = 10_000;
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".test", ".invalid", ".example"];
const BLOCKED_QUERY_KEYS = /^(?:access_token|api[_-]?key|auth|authorization|code|password|secret|session|signature|sig|token)$/i;

function publicHttpsTarget(raw: string): URL | null {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password || !host.includes(".")) return null;
    if (url.port && url.port !== "443") return null;
    if (host === "localhost" || host.endsWith(".localhost") || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
    // Avoid literal IP targets altogether: this also blocks loopback, link-local
    // metadata services, and RFC1918 addresses without relying on DNS answers.
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) return null;
    for (const key of url.searchParams.keys()) if (BLOCKED_QUERY_KEYS.test(key)) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

export function extractPublicUrls(text: string, limit = MAX_READER_URLS): string[] {
  const matches = text.match(/https:\/\/[^\s<>"'`]+/gi) ?? [];
  const output: string[] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    const raw = match.replace(/[),.;!?\]}]+$/g, "");
    const safe = publicHttpsTarget(raw);
    if (!safe || seen.has(safe.toString())) continue;
    seen.add(safe.toString());
    output.push(safe.toString());
    if (output.length >= Math.max(1, Math.min(MAX_READER_URLS, limit))) break;
  }
  return output;
}

async function readOne(url: string): Promise<JinaReadResult | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), READER_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      Accept: "text/plain",
      "Content-Type": "application/json",
      "X-Respond-With": "markdown",
      "X-Max-Tokens": "1200",
      "X-Timeout": "8",
    };
    if (process.env.JINA_API_KEY) headers.Authorization = `Bearer ${process.env.JINA_API_KEY}`;
    const response = await fetch("https://r.jina.ai/", {
      method: "POST",
      headers,
      body: JSON.stringify({ url }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const content = (await response.text()).trim().slice(0, 4_800);
    if (!content) return null;
    const title = content.match(/^(?:Title:\s*|title:\s*["']?)([^\r\n"']+)/im)?.[1]?.trim().slice(0, 200) || new URL(url).hostname;
    return { url, title, content };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/** Read at most two explicit public HTTPS URLs using Jina Reader. */
export async function readPublicUrls(text: string): Promise<JinaReadResult[]> {
  const urls = extractPublicUrls(text);
  const results = await Promise.all(urls.map((url) => readOne(url)));
  return results.filter((result): result is JinaReadResult => Boolean(result));
}
