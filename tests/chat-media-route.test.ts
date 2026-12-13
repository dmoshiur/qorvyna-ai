import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const stored = vi.hoisted(() => vi.fn(async () => ({ id: "asset-1", name: "photo.jpg", mimeType: "image/jpeg", size: 3 })));

vi.mock("@/lib/firebase/session", () => ({ getSessionUser: async () => ({ uid: "user-1" }) }));
vi.mock("@/lib/server/request-security", () => ({ mutationCsrfResponse: () => null }));
vi.mock("@/lib/server/thm-storage", () => ({ storeChatMedia: stored }));

import { POST } from "@/app/api/chat/media/route";

afterEach(() => {
  vi.unstubAllGlobals();
  stored.mockClear();
});

describe("POST /api/chat/media", () => {
  it("accepts a multipart File across runtime realms", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3])], "photo.jpg", { type: "image/jpeg" }));
    const request = new NextRequest("https://qorvyna.online/api/chat/media", {
      method: "POST",
      headers: { origin: "https://qorvyna.online" },
      body: form,
    });
    const parsedMultipart = await request.formData();

    // Simulate Next's multipart parser returning a File from another Web API
    // realm than the global constructor used by the route.
    vi.stubGlobal("File", class DifferentFileRealm {});
    const realmMismatchRequest = new Proxy(request, {
      get(target, property) {
        if (property === "formData") return async () => parsedMultipart;
        return Reflect.get(target, property, target);
      },
    });
    const response = await POST(realmMismatchRequest);

    expect(response.status).toBe(200);
    expect((await response.json()).media.id).toBe("asset-1");
    expect(stored).toHaveBeenCalledOnce();
  });
});
