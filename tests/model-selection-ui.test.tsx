// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelsClient } from "../src/components/models-client";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let fetchMock: ReturnType<typeof vi.fn>;
const model = {
  key: "glm-4.7-flash", label: "GLM 4.7 Flash", model_id: "glm", provider: "Cloudflare", summary: "",
  availability: "available", reason: "Ready", is_default: false, strengths: [], context_tokens: 1000,
  max_output_tokens: 1000, streaming: true, tool_calling: true, structured_output: true,
  status_code: "available", status_label: "Available", supported_modes: [], last_tested_at: null, last_error: null, diagnostic_hint: null,
};
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/models?check=1") return Response.json({ model: { health: "online" }, models: [model], pool: { auto: true, enabled: [] }, max_active: 4 });
    if (url === "/api/models" && init?.method === "PUT") return Response.json({ pool: JSON.parse(String(init.body)) });
    throw new Error(`unexpected ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it("switches the only automatic model off without silently returning to Auto", async () => {
  await act(async () => { root.render(<ModelsClient />); });
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Use GLM 4.7 Flash"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => { toggle.click(); });
  const put = fetchMock.mock.calls.find(([url, init]) => url === "/api/models" && init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]?.body))).toEqual({ auto: false, enabled: [] });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});
