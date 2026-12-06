// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/client/api", () => ({ rpc: vi.fn(async () => ({ accounts: [], stored: [], models: {}, can_store: true })) }));
import { ProviderAccounts } from "../src/components/admin/provider-accounts";
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
it("uses the new provider's default endpoint instead of sending Arena credentials to Groq", async () => {
  await act(async () => { root.render(<ProviderAccounts />); });
  const select = container.querySelector<HTMLSelectElement>("#provider-account-provider")!;
  const base = container.querySelector<HTMLInputElement>("#provider-account-base")!;
  expect(base.value).toBe("https://api.groq.com/openai/v1");
  await act(async () => { select.value = "arena"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(base.value).toBe("https://api.arena.ai/v1");
});
