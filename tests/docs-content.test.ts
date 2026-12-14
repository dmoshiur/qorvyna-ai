import { describe, expect, it } from "vitest";
import { DOC_SECTIONS, docNav, getDocSection } from "@/content/docs";

describe("user documentation", () => {
  it("has unique, reachable sections with working previous and next navigation", () => {
    const slugs = DOC_SECTIONS.map((section) => section.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const [index, section] of DOC_SECTIONS.entries()) {
      expect(getDocSection(section.slug)).toBe(section);
      const nav = docNav(section.slug);
      expect(nav.prev?.slug ?? null).toBe(index > 0 ? slugs[index - 1] : null);
      expect(nav.next?.slug ?? null).toBe(index < slugs.length - 1 ? slugs[index + 1] : null);
      expect(section.blocks.length).toBeGreaterThan(0);
    }
  });

  it("covers the key user workflows and distinguishes setup-dependent features", () => {
    expect(DOC_SECTIONS.map((section) => section.slug)).toEqual(expect.arrayContaining([
      "models", "projects", "voice", "app-connections", "automations", "devices", "github", "hosting", "admin-status", "agentops",
    ]));
    const text = DOC_SECTIONS.flatMap((section) => section.blocks.map((block) =>
      "text" in block ? block.text : "items" in block ? block.items.join(" ") : "",
    )).join(" ").toLowerCase();
    expect(text).toContain("self-hosted supabase auth");
    expect(text).toContain("does not itself ship or certify 400+");
    expect(text).not.toContain("ordinary chat defaults to gpt oss 120b");
    expect(text).not.toContain("firebase auth's hashed store");
  });
});
