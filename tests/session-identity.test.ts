import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorization: null as string | null,
  getAuthUser: vi.fn(), cookies: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(mocks.authorization === null ? {} : { authorization: mocks.authorization }),
  cookies: mocks.cookies,
}));
vi.mock("@/lib/firebase/admin", () => ({
  adminConfigured: () => true,
}));
vi.mock("@/lib/server/supabase-auth", () => ({ getAuthUser: mocks.getAuthUser }));
import { createSessionCookie, getSessionUser, verifySession } from "@/lib/firebase/session";

const TOKEN = `header.${Buffer.from(JSON.stringify({ exp: 4_000_000_000, app_metadata: { providers: ["google"] } })).toString("base64url")}.signature`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorization = null;
  mocks.cookies.mockResolvedValue({ get: () => ({ value: TOKEN }) });
  mocks.getAuthUser.mockResolvedValue({ id: "cookie-user", email: "cookie@example.com", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { providers: ["google"] } });
});
describe("explicit authentication identity", () => {
  it("uses cookie authentication when no authorization header is present", async () => {
    expect((await getSessionUser())?.uid).toBe("cookie-user");
  });
  it("does not downgrade an invalid bearer to an unrelated cookie identity", async () => {
    mocks.authorization = "Bearer revoked";
    expect(await getSessionUser()).toBeNull();
    expect(mocks.cookies).not.toHaveBeenCalled();
  });
  it("rejects malformed explicit credentials without a cookie fallback", async () => {
    mocks.authorization = "Basic x";
    expect(await getSessionUser()).toBeNull();
    expect(mocks.cookies).not.toHaveBeenCalled();
  });
  it("uses verified native identity rather than cookie identity", async () => {
    mocks.authorization = `Bearer ${TOKEN}`;
    mocks.getAuthUser.mockResolvedValue({ id: "native-user", email: "native@example.com", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { providers: ["google"] } });
    expect((await getSessionUser())?.uid).toBe("native-user");
    expect(mocks.getAuthUser).toHaveBeenCalledWith(TOKEN);
    expect(mocks.cookies).not.toHaveBeenCalled();
  });
});

describe("confirmed-email session verification", () => {
  const emailToken = `header.${Buffer.from(JSON.stringify({ exp: 4_000_000_000, app_metadata: { providers: ["email"] } })).toString("base64url")}.signature`;

  it("uses Supabase Auth confirmation instead of requiring a Firebase-only JWT claim", async () => {
    mocks.getAuthUser.mockResolvedValue({
      id: "email-user", email: "verified@example.com", email_confirmed_at: "2026-12-15T00:00:00Z",
      app_metadata: { providers: ["email"] },
    });
    await expect(createSessionCookie(emailToken)).resolves.toBe(emailToken);
    await expect(verifySession(emailToken)).resolves.toMatchObject({ uid: "email-user", emailVerified: true });
  });

  it("still rejects email-provider accounts that have not been confirmed", async () => {
    mocks.getAuthUser.mockResolvedValue({ id: "pending-user", email: "pending@example.com", app_metadata: { providers: ["email"] } });
    await expect(createSessionCookie(emailToken)).rejects.toThrow("EMAIL_VERIFICATION_REQUIRED");
    await expect(verifySession(emailToken)).rejects.toThrow("EMAIL_VERIFICATION_REQUIRED");
  });
});
