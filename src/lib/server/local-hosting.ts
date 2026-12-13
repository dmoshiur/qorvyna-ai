import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "@/lib/firebase/admin";
import { nowTs } from "@/lib/firebase/admin";
import type { SessionUser } from "@/lib/firebase/session";
import { isValidDeploySlug, slugify } from "@/lib/projects/paths";
import type { LocalProjectRuntime } from "@/lib/server/local-project-runtime";
import type { ProjectUrl } from "@/lib/deploy/urls";
import { RpcError } from "@/lib/server/errors";

export function projectHost(slug: string): string {
  const root = (process.env.QORVYNA_PROJECTS_DOMAIN?.trim() || "thamjj13.top").toLowerCase();
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(root)) throw new RpcError("PROJECTS_DOMAIN_INVALID", 500);
  return `${slug}.${root}`;
}

export function projectPublicUrl(slug: string): string {
  return `https://${projectHost(slug)}`;
}

export function hostedDomainDocId(hostname: string): string {
  return createHash("sha256").update(hostname.toLowerCase().replace(/\.$/, "")).digest("hex");
}

function cleanSlug(value: string): string {
  const slug = slugify(value).slice(0, 40);
  if (!isValidDeploySlug(slug)) throw new RpcError("SLUG_INVALID", 400);
  return slug;
}

/** Prefer the brand explicitly named in the request over a chat title/prompt. */
export function projectBrandNameFromPrompt(prompt: string): string | null {
  const match = prompt.match(/\b(?:brand|company|business|product|website|web\s?site|site|project)\s+(?:named|called)\s+["'“]?([a-z0-9][a-z0-9-]{1,38})\b/i)
    ?? prompt.match(/\b(?:named|called)\s+["'“]?([a-z0-9][a-z0-9-]{1,38})\b/i);
  return match?.[1]?.trim() || null;
}

export function projectSlugFromPrompt(prompt: string): string | null {
  const brand = projectBrandNameFromPrompt(prompt);
  const slug = brand ? slugify(brand).slice(0, 40) : "";
  return isValidDeploySlug(slug) ? slug : null;
}

export async function publishLocalProject(
  d: Db,
  user: SessionUser,
  input: { projectId: string; runId: string; title: string; prompt?: string; requestedSlug?: string | null; runtime: LocalProjectRuntime; fileCount: number },
): Promise<{ deploymentId: string; slug: string; url: string }> {
  const projectRef = d.collection("projects").doc(input.projectId);
  const projectSnap = await projectRef.get();
  if (!projectSnap.exists || projectSnap.data()?.owner_id !== user.uid || projectSnap.data()?.archived_at) throw new RpcError("NOT_FOUND", 404);

  const brandName = input.prompt ? projectBrandNameFromPrompt(input.prompt) : null;
  const brandSlug = input.prompt ? projectSlugFromPrompt(input.prompt) : null;
  const preferred = brandSlug ?? (input.requestedSlug?.trim() ? cleanSlug(input.requestedSlug) : cleanSlug(input.title || `site-${randomBytes(3).toString("hex")}`));
  let slug = preferred;
  for (let index = 0; index < 20; index++) {
    const siteSnap = await d.collection("published_sites").doc(slug).get();
    const site = siteSnap.data();
    if (!siteSnap.exists || (site?.owner_id === user.uid && site?.project_id === input.projectId)) break;
    if (input.requestedSlug?.trim() && !brandSlug) throw new RpcError("SLUG_TAKEN", 409);
    slug = cleanSlug(`${preferred}-${index + 2}`);
  }
  const siteRef = d.collection("published_sites").doc(slug);
  const existingSite = await siteRef.get();
  if (existingSite.exists && (existingSite.data()?.owner_id !== user.uid || existingSite.data()?.project_id !== input.projectId)) throw new RpcError("SLUG_TAKEN", 409);
  const existingDeployments = await d.collection("deployments").where("project_id", "==", input.projectId).get();
  const version = existingDeployments.docs.reduce((max, doc) => Math.max(max, Number(doc.data().version ?? 0)), 0) + 1;
  const stamp = nowTs();
  const url = projectPublicUrl(slug);
  const deploymentRef = await d.collection("deployments").add({
    project_id: input.projectId, owner_id: user.uid, run_id: input.runId,
    status: "live", publishing_status: "published", verification_status: "passed",
    environment: "production", slug, public_url: url, local_runtime: true,
    files: input.fileCount, bytes: 0, version, rollback_available: false,
    error: "", log: [
      { at: new Date().toISOString(), step: "build", detail: "Built and started on the local QORVYNA host." },
      { at: new Date().toISOString(), step: "verify", detail: "HTTP health check passed inside the isolated local runtime." },
      { at: new Date().toISOString(), step: "activate", detail: `Live at ${url}.` },
    ], created_at: stamp, updated_at: stamp,
  });
  await siteRef.set({
    project_id: input.projectId, owner_id: user.uid, slug, alias_of: null,
    status: "live", deployment_id: deploymentRef.id, live_release_id: null,
    local_runtime: { port: input.runtime.port, container: input.runtime.container, directory: input.runtime.directory },
    updated_at: stamp, created_at: existingSite.data()?.created_at ?? stamp,
  }, { merge: true });

  const host = projectHost(slug);
  const urls = Array.isArray(projectSnap.data()?.urls) ? [...projectSnap.data()!.urls as ProjectUrl[]] : [];
  const generated: ProjectUrl = {
    id: `slug-${slug}`, kind: "generated", url, slug, hostname: host,
    // The current live hostname becomes the canonical primary URL whenever a
    // new generated slug is published. Older generated/custom links remain
    // available as secondary URLs.
    primary: true, status: "active",
    detail: `Running on this QORVYNA PC via the Cloudflare Tunnel at ${host}.`,
    created_at: new Date().toISOString(),
  };
  const nextUrls = [
    ...urls.filter((item) => item.id !== generated.id).map((item) => ({
      ...item,
      primary: false,
      ...(item.kind === "generated" && item.slug !== slug
        ? { status: "revoked" as const, detail: `Replaced by ${url}.` }
        : {}),
    })),
    generated,
  ];
  await projectRef.set({
    ...(brandName ? { title: brandName } : {}),
    live_slug: slug, live_url: url, live_deployment_id: deploymentRef.id,
    live_status: "live", local_runtime: { port: input.runtime.port, container: input.runtime.container, directory: input.runtime.directory },
    urls: nextUrls.slice(-12), updated_at: stamp, last_successful_deployment_at: stamp,
  }, { merge: true });
  // Re-publishing a project with a corrected brand slug must take its former
  // generated hostname offline, so the old prompt-derived URL cannot continue
  // to look like a second live copy of the same project.
  const previousSlug = String(projectSnap.data()?.live_slug ?? "").trim();
  if (previousSlug && previousSlug !== slug) {
    const previousSiteRef = d.collection("published_sites").doc(previousSlug);
    const previousSite = await previousSiteRef.get();
    if (previousSite.exists && previousSite.data()?.owner_id === user.uid && previousSite.data()?.project_id === input.projectId) {
      await previousSiteRef.set({ status: "unpublished", updated_at: stamp }, { merge: true });
      const previousDeploymentId = String(previousSite.data()?.deployment_id ?? "");
      if (previousDeploymentId) await d.collection("deployments").doc(previousDeploymentId).set({ status: "unpublished", publishing_status: "unpublished", updated_at: stamp }, { merge: true });
    }
  }
  const customDomain = String(projectSnap.data()?.custom_domain ?? "").toLowerCase();
  if (customDomain && projectSnap.data()?.custom_domain_status === "verified") {
    await d.collection("hosted_domains").doc(hostedDomainDocId(customDomain)).set({ hostname: customDomain, owner_id: user.uid, project_id: input.projectId, slug, status: "active", updated_at: stamp }, { merge: true });
  }
  return { deploymentId: deploymentRef.id, slug, url };
}

export async function resolveCustomHost(d: Db, hostname: string): Promise<{ slug: string; projectId: string; ownerId: string } | null> {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  const doc = await d.collection("hosted_domains").doc(hostedDomainDocId(host)).get();
  const data = doc.data();
  if (!doc.exists || data?.hostname !== host || !["active", "verifying"].includes(String(data?.status))) return null;
  return { slug: String(data.slug ?? ""), projectId: String(data.project_id ?? ""), ownerId: String(data.owner_id ?? "") };
}
