import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithOAuth: vi.fn(),
  linkIdentity: vi.fn(),
  mintSessionCookie: vi.fn(),
}));

vi.mock("@/lib/auth/supabase-client", () => ({
  supabase: { auth: { signInWithOAuth: mocks.signInWithOAuth, linkIdentity: mocks.linkIdentity } },
}));
vi.mock("@/lib/client/api", () => ({ mintSessionCookie: mocks.mintSessionCookie }));

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

function installWindow() {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { sessionStorage: storage(), location: { origin: "https://qorvyna.online" } },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  installWindow();
  mocks.signInWithOAuth.mockResolvedValue({ data: { provider: "google", url: "https://accounts.google.com/" }, error: null });
  mocks.linkIdentity.mockResolvedValue({ data: { provider: "github", url: "https://github.com/" }, error: null });
});

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe("self-hosted Supabase OAuth redirects", () => {
  it.each(["google", "github"] as const)("starts %s sign-in with a same-origin callback and safe return path", async (provider) => {
    const { startOAuthSignIn } = await import("@/lib/auth/oauth");
    const result = await startOAuthSignIn(provider, { next: "/projects/42" });
    const call = mocks.signInWithOAuth.mock.calls[0]?.[0];
    expect(result).toMatchObject({ status: "redirecting", provider });
    expect(call.provider).toBe(provider);
    const callback = new URL(call.options.redirectTo);
    expect(callback.origin).toBe("https://qorvyna.online");
    expect(callback.pathname).toBe("/auth/callback");
    expect(callback.searchParams.get("next")).toBe("/projects/42");
    expect(mocks.mintSessionCookie).not.toHaveBeenCalled();
  });

  it("rejects an external next URL and falls back to the chat route", async () => {
    const { startOAuthSignIn } = await import("@/lib/auth/oauth");
    await startOAuthSignIn("github", { next: "//evil.example/" });
    const callback = new URL(mocks.signInWithOAuth.mock.calls[0][0].options.redirectTo);
    expect(callback.origin).toBe("https://qorvyna.online");
    expect(callback.searchParams.get("next")).toBe("/chat");
  });

  it("asks Google to show account selection", async () => {
    const { startOAuthSignIn } = await import("@/lib/auth/oauth");
    await startOAuthSignIn("google");
    expect(mocks.signInWithOAuth.mock.calls[0][0].options.queryParams).toEqual({ prompt: "select_account" });
  });

  it("does not add Google-only parameters to GitHub OAuth", async () => {
    const { startOAuthSignIn } = await import("@/lib/auth/oauth");
    await startOAuthSignIn("github");
    expect(mocks.signInWithOAuth.mock.calls[0][0].options.queryParams).toBeUndefined();
  });

  it("returns a useful error if Supabase rejects the provider redirect", async () => {
    mocks.signInWithOAuth.mockResolvedValueOnce({ data: null, error: new Error("provider disabled") });
    const { startOAuthSignIn } = await import("@/lib/auth/oauth");
    expect(await startOAuthSignIn("github")).toMatchObject({ status: "error", provider: "github" });
  });

  it("builds account-link redirects for either supported provider", async () => {
    const { startOAuthLink } = await import("@/lib/auth/oauth");
    const result = await startOAuthLink("github");
    expect(result).toMatchObject({ status: "redirecting", provider: "github" });
    expect(mocks.linkIdentity.mock.calls[0][0].provider).toBe("github");
    const callback = new URL(mocks.linkIdentity.mock.calls[0][0].options.redirectTo);
    expect(callback.pathname).toBe("/auth/callback");
    expect(callback.searchParams.get("next")).toBe("/settings?tab=account");
  });
});
