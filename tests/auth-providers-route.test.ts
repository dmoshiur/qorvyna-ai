import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/auth/providers/route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/auth/providers", () => {
  it("reports only the enabled public providers", async () => {
    vi.stubEnv("QORVYNA_SUPABASE_AUTH_URL", "http://127.0.0.1:8000/auth/v1/");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-anon-key");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("apikey")).toBe("public-anon-key");
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      return Response.json({ external: { google: true, github: true, discord: false } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ google: true, github: true });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:8000/auth/v1/settings",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("fails closed when provider settings are unavailable", async () => {
    vi.stubEnv("QORVYNA_SUPABASE_AUTH_URL", "http://127.0.0.1:8000/auth/v1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-anon-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));

    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ google: false, github: false });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not claim OAuth is enabled when public configuration is missing", async () => {
    vi.stubEnv("QORVYNA_SUPABASE_AUTH_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET();
    expect(await response.json()).toEqual({ google: false, github: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
