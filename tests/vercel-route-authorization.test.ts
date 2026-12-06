import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

let uid: string | null = "user";
let admin = false;
const list = vi.fn(async () => []);
const deploy = vi.fn(async () => ({ id: "deployment" }));
vi.mock("@/lib/firebase/session", () => ({ getSessionUser: async () => uid ? { uid } : null }));
vi.mock("@/lib/agentops/server", () => ({ safeAdminDb: () => ({}), isPlatformAdmin: async () => admin }));
vi.mock("@/lib/server/vercel", () => ({
  listVercelProjects: list, createVercelDeployment: deploy,
  getVercelDeployment: async () => ({ id: "deployment" }),
  waitForDeployment: async () => ({ id: "deployment" }),
  RpcError: class extends Error {},
}));
const { GET } = await import("../src/app/api/vercel/projects/route");
const { POST } = await import("../src/app/api/vercel/deploy/route");

describe("shared Vercel token authorization", () => {
  beforeEach(() => { uid = "user"; admin = false; list.mockClear(); deploy.mockClear(); });
  it("rejects unauthenticated and non-admin access before calling Vercel", async () => {
    uid = null;
    expect((await GET()).status).toBe(401);
    uid = "user";
    expect((await GET()).status).toBe(403);
    const req = new NextRequest("https://example.com/api/vercel/deploy", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://example.com" },
      body: JSON.stringify({ vercel_project_id: "project", approve: true, wait: false }),
    });
    expect((await POST(req)).status).toBe(403);
    expect(list).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
  });
  it("allows an admin to list projects", async () => {
    admin = true;
    expect((await GET()).status).toBe(200);
    expect(list).toHaveBeenCalledOnce();
  });
});
