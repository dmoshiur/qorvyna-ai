// @vitest-environment jsdom
// =============================================================================
// Android app: "QORVYNA hit a problem — Cannot read properties of undefined
// (reading 'map')" on every launch after signing in.
//
// /api/rpc answers `ok(result ?? true)`, so `inspection_active` with no session
// (the normal case) returns `true`, not null. The on-device InspectionIndicator
// stored `true` as an inspection and `inspectionNotice()` read `true.scopes.map`.
// It only ran in the app (the website has no device fingerprint), and only once
// the app's API calls reached the server.
// =============================================================================
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client/api", () => ({
  rpc,
  RpcCallError: class RpcCallError extends Error {
    constructor(readonly code: string, readonly status: number) {
      super(code);
    }
  },
}));
vi.mock("@/components/toast", () => ({ useToast: () => () => {} }));
vi.mock("@/native/native-bridge", () => ({ deviceFingerprint: async () => "device-1" }));

import { InspectionIndicator } from "@/components/devices/inspection-indicator";
import { inspectionNotice, isInspectionRequest, type InspectionRequest } from "@/lib/inspection";

const ACTIVE: InspectionRequest = {
  id: "insp-1",
  admin_uid: "admin-1",
  admin_name: "Admin",
  admin_email: "admin@example.com",
  target_uid: "uid-1",
  device_id: "device-1",
  reason: "Support request",
  scopes: ["network_status"] as InspectionRequest["scopes"],
  minutes: 15,
  status: "active",
  created_at: new Date().toISOString(),
  starts_at: new Date().toISOString(),
  ends_at: new Date(Date.now() + 15 * 60_000).toISOString(),
  ended_at: "",
  guardian_required: false,
  guardian_uid: null,
  stopped_by: null,
};

describe("isInspectionRequest", () => {
  it("rejects the RPC envelope's empty result and other non-records", () => {
    for (const value of [true, false, null, undefined, {}, "x", [], { id: "a", status: "active" }, { id: "", status: "active", scopes: [] }]) {
      expect(isInspectionRequest(value)).toBe(false);
    }
  });
  it("accepts a real inspection record", () => {
    expect(isInspectionRequest(ACTIVE)).toBe(true);
  });
});

describe("inspectionNotice", () => {
  it("never throws on a record without scopes", () => {
    expect(() => inspectionNotice({ ...ACTIVE, scopes: undefined as unknown as InspectionRequest["scopes"] })).not.toThrow();
  });
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  rpc.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("InspectionIndicator in the app", () => {
  it("renders nothing (and does not crash) when the server reports no session as `true`", async () => {
    rpc.mockResolvedValue(true);
    await act(async () => root.render(<InspectionIndicator />));
    await act(async () => {});
    expect(rpc).toHaveBeenCalledWith("inspection_active", { device_id: "device-1" });
    expect(container.innerHTML).toBe("");
  });

  it("still discloses a real active inspection", async () => {
    rpc.mockResolvedValue(ACTIVE);
    await act(async () => root.render(<InspectionIndicator />));
    await act(async () => {});
    expect(container.textContent).toContain("Admin");
  });
});
