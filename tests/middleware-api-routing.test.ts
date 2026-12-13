import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

describe("middleware API routing", () => {
  it("lets unauthenticated API requests reach handlers for JSON auth errors", async () => {
    const request = new NextRequest("http://localhost:3002/api/agentops/executions?limit=5");
    const response = await middleware(request);

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.status).toBe(200);
  });

  it("still sends unauthenticated application pages to sign in", async () => {
    const request = new NextRequest("http://localhost:3002/agentops");
    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login");
  });

  it("leaves the Supabase OAuth callback public so its PKCE code can be exchanged", async () => {
    const request = new NextRequest("https://qorvyna.online/auth/callback?code=pkce-code&next=%2Fchat");
    const response = await middleware(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });
});
