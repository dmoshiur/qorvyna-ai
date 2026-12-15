// =============================================================================
// QORVYNA first-party hosting provider
//
// Implements `DeploymentProvider` on top of the storage the product already
// owns:
//
//   Firestore  projects/<id>                  project meta, urls, live pointer
//   Firestore  projects/<id>/files            the source of truth for project files
//   Firestore  published_sites/<slug>/files   the uploaded, published artefacts
//   Firestore  deployments/<id>               one deployment record + log
//   HTTP       GET /s/<slug>/<path>          the live site (alias_of aware)
//
// Every state change goes through the deployment state machine, so `live` is
// only ever reached after files were really written and the site document was
// really activated. Nothing here can report success without doing the work.
// =============================================================================

import { deployVerdict } from "@/lib/deploy/classify";
import "server-only";
import crypto from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import type { Db } from "@/lib/firebase/admin";
import { nowTs } from "@/lib/firebase/admin";
import type { SessionUser } from "@/lib/firebase/session";
import { RpcError } from "@/lib/server/errors";
import { contentTypeForPath, isValidDeploySlug, slugify, type ProjectFile } from "@/lib/projects/paths";
import { buildPublishedFiles } from "@/lib/projects/bundle";
import { siteOrigin } from "@/lib/seo";
import { assertTransition, normalizeStatus, type DeploymentStatus } from "@/lib/deploy/status";
import { validateProject, type BundleOutcome } from "@/lib/deploy/validate";
import {
  unconfiguredCapabilities,
  DeploymentUnavailableError,
  type BuildProviderResult,
  type DeployInput,
  type DeploymentCapabilities,
  type DeploymentRecord,
  type DeployLogEntry,
  type DomainInput,
  type RollbackInput,
} from "@/lib/deploy/provider";
import { loadProjectFiles } from "@/lib/server/projects";
import { prepareNewUrl, type ProjectUrl, type UrlKind } from "@/lib/deploy/urls";
import { verifyPublishedDeployment } from "@/lib/deploy/verify";
import { buildNodeStaticProject, stopLocalProjectRuntime } from "@/lib/server/local-project-runtime";
import { hostedDomainDocId, projectPublicUrl } from "@/lib/server/local-hosting";

const MAX_LOG_ENTRIES = 60;
const MAX_SNAPSHOT_FILES = 60;
const MAX_SNAPSHOT_BYTES = 3_000_000;

const iso = (value: unknown): string => {
  const ts = value as { toDate?: () => Date } | null | undefined;
  if (ts?.toDate) return ts.toDate().toISOString();
  return typeof value === "string" ? value : "";
};

const byteLength = (file: ProjectFile): number =>
  file.encoding === "base64" ? Math.floor(file.content.length * 0.75) : file.content.length;

/**
 * Real hosting adapter. Credentials never enter this class: it writes through
 * the Admin SDK, whose service account stays server-side (§34).
 */
export class FirestoreDeploymentProvider {
  readonly id = "matrix-static";
  readonly label = "QORVYNA hosting";

  constructor(
    private readonly d: Db,
    private readonly user: SessionUser,
  ) {}

  capabilities(): DeploymentCapabilities {
    return {
      ...unconfiguredCapabilities(this.id),
      label: this.label,
      environments: [
        {
          id: "preview",
          label: "Preview",
          supported: true,
          note: "Sandboxed in-app preview served from your project files.",
        },
        {
          id: "staging",
          label: "Staging",
          supported: false,
          note: "This host does not run separate staging environments.",
        },
        {
          id: "production",
          label: "Production",
          supported: true,
          note: "Published at your primary /s/<address> URL.",
        },
      ],
      aliases: true,
      customDomain: "dns_challenge",
      rollback: true,
      logs: true,
      runsBundler: true,
      serverRuntime: false,
      publishRatePerHour: null,
    };
  }

  // -- build -----------------------------------------------------------------

  async build(projectId: string, files?: ProjectFile[]): Promise<BuildProviderResult> {
    const source = files ?? (await loadProjectFiles(this.d, projectId));
    if (!source.length) {
      return {
        ok: false,
        report: validateProject([], { bundle: { ran: false, reason: "The project has no files yet." } }),
        bundle: { ran: false, reason: "No files to bundle." },
        artifacts: [],
        bytes: 0,
        error: "NO_FILES",
      };
    }
    const envPublic = await this.envPublic(projectId);
    let bundle: BundleOutcome;
    let artifacts: ProjectFile[] = [];
    let validationSource = source;
    try {
      const manifest = source.find((file) => file.path.toLowerCase() === "package.json" && file.encoding !== "base64");
      const hasBuildScript = (() => {
        if (!manifest) return false;
        try { return typeof (JSON.parse(manifest.content) as { scripts?: { build?: unknown } }).scripts?.build === "string"; }
        catch { return false; }
      })();
      if (hasBuildScript) validationSource = await buildNodeStaticProject(this.user.uid, projectId, source);
      const built = buildPublishedFiles(validationSource, envPublic);
      artifacts = built.outFiles;
      if (Object.keys(envPublic).length) {
        artifacts = [
          ...artifacts,
          {
            path: "env.js",
            // `MATRIX_ENV` is the pre-rename name, kept as an alias so sites
            // written against it keep working after they are republished.
            content: `window.QORVYNA_ENV = ${JSON.stringify(envPublic)};\nwindow.MATRIX_ENV = window.QORVYNA_ENV;`,
            language: "javascript",
            encoding: "utf8",
          },
        ];
      }
      bundle = {
        ran: true,
        ok: artifacts.length > 0,
        outFileCount: artifacts.length,
        inlinedRefs: built.standalone?.inlined ?? 0,
        standalone: built.standalone?.path ?? null,
      };
    } catch (error) {
      bundle = { ran: true, ok: false, error: bundlerMessage(error) };
    }
    const report = validateProject(validationSource, { bundle, envPublic });
    return {
      ok: report.checks.every((check) => check.status !== "failed") && bundle.ran && bundle.ok,
      report,
      bundle,
      artifacts,
      bytes: artifacts.reduce((sum, file) => sum + byteLength(file), 0),
      error: null,
    };
  }

  // -- deploy ----------------------------------------------------------------

  async deploy(input: DeployInput): Promise<DeploymentRecord> {
    const { ref, data } = await this.ownedProject(input.projectId);

    const sourceFiles = await loadProjectFiles(this.d, input.projectId);
    if (!sourceFiles.length) throw new RpcError("NO_FILES", 400);

    const built = await this.build(input.projectId, sourceFiles);
    // Validate the exact source revision that is about to be published; a
    // report from an earlier chat/build run cannot approve different files.
    if (Number((await ref.get()).data()?.revision ?? 0) !== Number(data.revision ?? 0)) throw new RpcError("PROJECT_REVISION_CONFLICT", 409);
    const report = built.report;
    // Only problems that would break the published site stop a deployment.
    // Repairable problems that leave the site working (a dead link, a missing
    // optional image) and warnings are published and recorded on the release.
    const verdict = deployVerdict(report);
    if (!verdict.deployable && !input.overridden) {
      const first = verdict.blockers[0];
      throw new RpcError("BUILD_FAILED", 400, first ? `${first.path}${first.line ? `:${first.line}` : ""} — ${first.message}` : report.summary);
    }
    if (!built.artifacts.length) throw new RpcError("BUILD_EMPTY", 500);

    const slug = await this.resolveSlug(
      input.slug ?? data.live_slug ?? data.title,
      input.slug ? `requested address "${input.slug}"` : "generated from the project title",
      input.projectId,
    );
    const log: DeployLogEntry[] = [];
    const stamp = (): string => new Date().toISOString();
    const push = (step: DeployLogEntry["step"], detail: string) => {
      const entry: DeployLogEntry = { at: stamp(), step, detail };
      log.push(entry);
      input.onLog?.(entry);
      return entry;
    };

    push("plan", `Preparing deployment (${report.checks.filter((check) => check.status === "passed").length}/${report.checks.length} checks passed).`);
    if (input.overridden && !verdict.deployable) {
      push("warn", "Published with failing checks at the user's explicit request.");
    } else if (verdict.knownIssues.length) {
      push("warn", `Publishing with ${verdict.knownIssues.length} known non-critical issue${verdict.knownIssues.length === 1 ? "" : "s"}: ${verdict.knownIssues.slice(0, 3).map((issue) => `${issue.path} — ${issue.message}`).join("; ")}`.slice(0, 400));
    }

    const version = await this.nextVersion(input.projectId);
    const deploymentRef = await this.d.collection("deployments").add({
      project_id: input.projectId,
      owner_id: this.user.uid,
      run_id: input.runId ?? null,
      status: "building",
      source_revision: Number(data.revision ?? 0),
      build_status: "passed",
      validation_status: !verdict.deployable ? "overridden" : verdict.knownIssues.length ? "passed_with_issues" : "passed",
      known_issues: verdict.knownIssues.slice(0, 12).map((issue) => ({ path: issue.path, line: issue.line ?? null, message: issue.message.slice(0, 240), code: issue.code ?? null })),
      publishing_status: "pending",
      verification_status: "pending",
      environment: input.environment,
      slug,
      public_url: publicUrl(slug),
      error: "",
      log,
      files: built.artifacts.length,
      bytes: built.bytes,
      overridden: input.overridden === true,
      version,
      rollback_available: false,
      created_at: nowTs(),
      updated_at: nowTs(),
    });
    await this.persistLog(deploymentRef.id, log, "building");

    const siteRef = this.d.collection("published_sites").doc(slug);
    let stage: Awaited<ReturnType<typeof stagePublishedFiles>> | null = null;
    let previousSite: Record<string, unknown> | null = null;
    const verificationToken = crypto.randomBytes(24).toString("hex");
    try {
      assertTransition("building", "deploying");
      await deploymentRef.set({ status: "deploying", publishing_status: "staging", updated_at: nowTs() }, { merge: true });

      const snapshot = await this.writeSnapshot(deploymentRef.id, built.artifacts, push);
      const previousLive = (data.live_deployment_id as string | undefined) ?? null;
      const siteDoc = await siteRef.get();
      previousSite = siteDoc.exists ? siteDoc.data() ?? {} : null;
      const previousRuntime = previousSite?.local_runtime as { container?: unknown } | null | undefined;
      const createdAt = siteDoc.exists ? (siteDoc.data()?.created_at ?? nowTs()) : nowTs();

      // Stage the new artefact set without destroying the previous one, then
      // prove the public URL actually serves it before calling anything live.
      stage = await stagePublishedFiles(siteRef, deploymentRef.id, built.artifacts);
      push("upload", `Staged ${built.artifacts.length} file${built.artifacts.length === 1 ? "" : "s"} (${formatBytes(built.bytes)}) for verification.`);
      // A previously local/Docker-hosted project must serve the staged static
      // release during verification. Leaving local_runtime attached routes
      // /s/<slug> to the old container and falsely reports a bad deployment.
      await siteRef.set({ project_id: input.projectId, alias_of: null, owner_id: this.user.uid, status: previousSite?.status === "live" ? "live" : "verifying", slug, local_runtime: null, verifying_release_id: deploymentRef.id, verification_token: verificationToken, updated_at: nowTs(), created_at: createdAt }, { merge: true });
      await deploymentRef.set({ publishing_status: "staged", verification_status: "running", updated_at: nowTs() }, { merge: true });
      const verification = await verifyPublishedDeployment({ origin: siteOrigin(), slug, files: built.artifacts, staging: { releaseId: deploymentRef.id, token: verificationToken } });
      if (!verification.ok) {
        push("verify", `Verification failed after ${verification.checked.length} HTTP request(s): ${verification.error}`);
        throw new RpcError("DEPLOY_VERIFY_FAILED", 502, verification.error ?? undefined);
      }
      await stage.commit();
      push("verify", `Staging verified: ${verification.pages ?? 1} page${(verification.pages ?? 1) === 1 ? "" : "s"}, ${verification.assets ?? 0} asset${(verification.assets ?? 0) === 1 ? "" : "s"} (${verification.checked.length} HTTP requests).`);
      await siteRef.set({ status: "live", live_release_id: deploymentRef.id, deployment_id: deploymentRef.id, verifying_release_id: null, verification_token: null, updated_at: nowTs() }, { merge: true });
      push("activate", `Site live at /s/${slug}`);

      // Production check: the same requests a visitor makes, with no staging
      // credentials. If the live address does not serve the new release, the
      // catch below puts the previous release back (automatic rollback) and
      // the deployment is reported as failed — never as live.
      const production = await verifyPublishedDeployment({ origin: siteOrigin(), slug, files: built.artifacts });
      if (!production.ok) {
        push("verify", `Production check failed after activation: ${production.error}`);
        push("rollback", previousSite?.live_release_id ? "Restoring the previous live release automatically." : "No earlier release exists; the address was taken offline rather than left broken.");
        throw new RpcError("DEPLOY_VERIFY_FAILED", 502, `${production.error ?? "The live address did not serve the new release."} ${previousSite?.live_release_id ? "The previous version was restored automatically and is still live." : "Nothing is live at this address."}`);
      }
      push("verify", `Production verified: ${production.pages ?? 1} page${(production.pages ?? 1) === 1 ? "" : "s"} and ${production.assets ?? 0} asset${(production.assets ?? 0) === 1 ? "" : "s"} return HTTP 200 at the public address.`);

      await this.d.collection("projects").doc(input.projectId).set(
        {
          live_slug: slug,
          live_url: publicUrl(slug),
          live_deployment_id: deploymentRef.id,
          live_status: "live",
          last_successful_deployment_at: nowTs(),
          updated_at: nowTs(),
        },
        { merge: true },
      );
      const customDomain = String(data.custom_domain ?? "").toLowerCase();
      if (customDomain && data.custom_domain_status === "verified") {
        await this.d.collection("hosted_domains").doc(hostedDomainDocId(customDomain)).set({ hostname: customDomain, owner_id: this.user.uid, project_id: input.projectId, slug, status: "active", updated_at: nowTs() }, { merge: true });
      }
      await this.syncGeneratedUrls(input.projectId, slug);

      if (previousLive && previousLive !== deploymentRef.id) {
        await this.d
          .collection("deployments")
          .doc(previousLive)
          .set({ status: "unpublished", updated_at: nowTs() }, { merge: true })
          .catch(() => {});
      }

      await deploymentRef.set(
        {
          status: "live",
          publishing_status: "published",
          verification_status: "passed",
          rollback_available: snapshot,
          updated_at: nowTs(),
        },
        { merge: true },
      );
      await this.persistLog(deploymentRef.id, log, "live");
      if (typeof previousRuntime?.container === "string") {
        // The public release now serves the verified static snapshot. Retire
        // only the old container belonging to this project's previous release.
        await stopLocalProjectRuntime(previousRuntime.container).catch(() => {});
      }
      await this.notify(input.projectId, slug);

      return {
        id: deploymentRef.id,
        projectId: input.projectId,
        status: "live",
        slug,
        url: publicUrl(slug),
        environment: input.environment,
        files: built.artifacts.length,
        bytes: built.bytes,
        created_at: stamp(),
        updated_at: stamp(),
        error: null,
        log,
        rollbackAvailable: snapshot,
        overridden: input.overridden === true,
        version,
        runId: input.runId ?? null,
      };
    } catch (error) {
      // A failed candidate must never replace the last working release.
      await siteRef.set({ status: previousSite?.status ?? "failed", deployment_id: previousSite?.deployment_id ?? null, live_release_id: previousSite?.live_release_id ?? null, local_runtime: previousSite?.local_runtime ?? null, verifying_release_id: null, verification_token: null, updated_at: nowTs() }, { merge: true }).catch(() => {});
      if (stage) await stage.restore().catch(() => {});
      const message = deploymentMessage(error);
      push("error", message);
      const detail = error instanceof RpcError ? error.detail : undefined;
      await deploymentRef.set({ status: "failed", error: detail ? `${message}: ${detail}`.slice(0, 320) : message, verification_status: message === "DEPLOY_VERIFY_FAILED" ? "failed" : "pending", publishing_status: "failed", failed_stage: message === "DEPLOY_VERIFY_FAILED" ? "verify" : "publish", failed_at: nowTs(), updated_at: nowTs() }, { merge: true }).catch(() => {});
      await this.persistLog(deploymentRef.id, log, "failed");
      const siteNow = await siteRef.get().catch(() => null);
      const restoredLive = siteNow?.data()?.status === "live";
      await this.d.collection("projects").doc(input.projectId).set({
        live_status: restoredLive ? "live" : "failed",
        live_slug: data.live_slug ?? null,
        live_url: data.live_url ?? null,
        live_deployment_id: data.live_deployment_id ?? null,
        last_successful_deployment_at: data.last_successful_deployment_at ?? null,
        updated_at: nowTs(),
      }, { merge: true }).catch(() => {});
      throw new RpcError(message === "NO_FILES" ? "NO_FILES" : message === "DEPLOY_VERIFY_FAILED" ? "DEPLOY_VERIFY_FAILED" : "DEPLOY_FAILED", 500, detail);
    }
  }

  // -- status / listing -------------------------------------------------------

  async getStatus(deploymentId: string, projectId: string): Promise<DeploymentRecord | null> {
    const doc = await this.d.collection("deployments").doc(deploymentId).get();
    if (!doc.exists) return null;
    const data = doc.data() ?? {};
    if (data.project_id && data.project_id !== projectId) return null;
    if (data.owner_id && data.owner_id !== this.user.uid) return null;
    return this.toRecord(doc.id, data);
  }

  async getUrl(projectId: string): Promise<string | null> {
    const doc = await this.d.collection("projects").doc(projectId).get();
    if (!doc.exists) return null;
    const data = doc.data() ?? {};
    if (data.owner_id !== this.user.uid || data.archived_at) return null;
    if (data.live_status && data.live_status !== "live") return null;
    const slug = (data.live_slug as string) ?? "";
    return slug ? publicUrl(slug) : ((data.live_url as string) ?? null);
  }

  async listDeployments(projectId: string): Promise<DeploymentRecord[]> {
    const snap = await this.d.collection("deployments").where("project_id", "==", projectId).get();
    return snap.docs
      .filter((doc) => doc.data().owner_id === this.user.uid)
      .map((doc) => this.toRecord(doc.id, doc.data()))
      .sort((a, b) => b.version - a.version || b.created_at.localeCompare(a.created_at))
      .slice(0, 20);
  }

  // -- rollback --------------------------------------------------------------

  async rollback(input: RollbackInput): Promise<DeploymentRecord> {
    if (!this.capabilities().rollback) throw new DeploymentUnavailableError("ROLLBACK_NOT_SUPPORTED");
    const { ref, data } = await this.ownedProject(input.projectId);
    const target = await this.d.collection("deployments").doc(input.deploymentId).get();
    if (!target.exists || target.data()?.project_id !== input.projectId || target.data()?.owner_id !== this.user.uid) {
      throw new RpcError("NOT_FOUND", 404);
    }
    const snapshotFiles = await target.ref.collection("files").get();
    if (snapshotFiles.empty) throw new RpcError("ROLLBACK_NOT_SUPPORTED", 400);

    const slug = (data.live_slug as string) || (target.data()?.slug as string) || (await this.resolveSlug(data.title, "generated from project title", input.projectId));
    const log: DeployLogEntry[] = [];
    const stamp = (): string => new Date().toISOString();
    const push = (step: DeployLogEntry["step"], detail: string) => {
      const entry: DeployLogEntry = { at: stamp(), step, detail };
      log.push(entry);
      input.onLog?.(entry);
    };

    const version = await this.nextVersion(input.projectId);
    const deploymentRef = await this.d.collection("deployments").add({
      project_id: input.projectId,
      owner_id: this.user.uid,
      run_id: null,
      status: "deploying",
      source_revision: Number(data.revision ?? 0),
      publishing_status: "staging",
      verification_status: "pending",
      environment: (target.data()?.environment as DeploymentRecord["environment"]) ?? "production",
      slug,
      public_url: publicUrl(slug),
      error: "",
      log,
      files: snapshotFiles.size,
      bytes: 0,
      overridden: false,
      rollback_of: target.id,
      version,
      rollback_available: false,
      created_at: nowTs(),
      updated_at: nowTs(),
    });

    const siteRef = this.d.collection("published_sites").doc(slug);
    const verificationToken = crypto.randomBytes(24).toString("hex");
    let stage: Awaited<ReturnType<typeof stagePublishedFiles>> | null = null;
    let previousSite: Record<string, unknown> | null = null;
    try {
      push("plan", `Rolling back to deployment v${(target.data()?.version as number) ?? "?"} (${snapshotFiles.size} files).`);
      let bytes = 0;
      const copies: ProjectFile[] = [];
      for (const doc of snapshotFiles.docs) {
        const file = {
          path: doc.data().path as string,
          content: (doc.data().content as string) ?? "",
          language: "text",
          encoding: (doc.data().encoding === "base64" ? "base64" : "utf8") as "utf8" | "base64",
        };
        bytes += byteLength(file);
        copies.push(file);
      }
      previousSite = (await siteRef.get()).data() ?? null;
      stage = await stagePublishedFiles(siteRef, deploymentRef.id, copies);
      push("upload", `Staged ${copies.length} rollback file${copies.length === 1 ? "" : "s"} (${formatBytes(bytes)}).`);
      await siteRef.set({ status: previousSite?.status === "live" ? "live" : "verifying", verifying_release_id: deploymentRef.id, verification_token: verificationToken, project_id: input.projectId, owner_id: this.user.uid, slug, updated_at: nowTs() }, { merge: true });
      const verification = await verifyPublishedDeployment({ origin: siteOrigin(), slug, files: copies, staging: { releaseId: deploymentRef.id, token: verificationToken } });
      if (!verification.ok) {
        push("verify", `Rollback verification failed: ${verification.error}`);
        throw new RpcError("ROLLBACK_VERIFY_FAILED", 502, verification.error ?? undefined);
      }
      await stage.commit();
      push("verify", `HTTP verified ${verification.checked.length} rollback request(s).`);
      await siteRef.set({ status: "live", live_release_id: deploymentRef.id, deployment_id: deploymentRef.id, verifying_release_id: null, verification_token: null, project_id: input.projectId, owner_id: this.user.uid, slug, updated_at: nowTs() }, { merge: true });
      await ref.set({ live_slug: slug, live_url: publicUrl(slug), live_deployment_id: deploymentRef.id, live_status: "live", last_successful_deployment_at: nowTs(), updated_at: nowTs() }, { merge: true });
      if (data.live_deployment_id && data.live_deployment_id !== deploymentRef.id) {
        await this.d.collection("deployments").doc(String(data.live_deployment_id)).set({ status: "unpublished", updated_at: nowTs() }, { merge: true });
      }
      push("activate", `Rolled back deployment is live at /s/${slug}`);
      await deploymentRef.set({ status: "live", publishing_status: "published", verification_status: "passed", bytes, rollback_available: true, updated_at: nowTs() }, { merge: true });
      for (const file of copies) {
        await deploymentRef.collection("files").add({
          path: file.path,
          content: file.content,
          encoding: file.encoding,
          content_type: contentTypeForPath(file.path),
        });
      }
      await this.persistLog(deploymentRef.id, log, "live");
      const fresh = await this.d.collection("deployments").doc(deploymentRef.id).get();
      return this.toRecord(deploymentRef.id, fresh.data() ?? {});
    } catch (error) {
      await siteRef.set({ status: previousSite?.status ?? "failed", deployment_id: previousSite?.deployment_id ?? null, live_release_id: previousSite?.live_release_id ?? null, verifying_release_id: null, verification_token: null, updated_at: nowTs() }, { merge: true }).catch(() => {});
      if (stage) await stage.restore().catch(() => {});
      const message = deploymentMessage(error);
      push("error", message);
      const detail = error instanceof RpcError ? error.detail : undefined;
      await ref.set({ live_slug: data.live_slug ?? null, live_url: data.live_url ?? null, live_deployment_id: data.live_deployment_id ?? null, live_status: data.live_status ?? "failed", last_successful_deployment_at: data.last_successful_deployment_at ?? null, updated_at: nowTs() }, { merge: true }).catch(() => {});
      await deploymentRef.set({ status: "failed", error: detail ? `${message}: ${detail}`.slice(0, 320) : message, failed_stage: message === "ROLLBACK_VERIFY_FAILED" ? "verify" : "rollback", failed_at: nowTs(), updated_at: nowTs() }, { merge: true }).catch(() => {});
      throw new RpcError(error instanceof RpcError && error.code === "ROLLBACK_VERIFY_FAILED" ? "ROLLBACK_VERIFY_FAILED" : "ROLLBACK_FAILED", 500, detail);
    }
  }

  // -- urls / domains --------------------------------------------------------

  async listUrls(projectId: string): Promise<ProjectUrl[]> {
    const { data } = await this.ownedProject(projectId);
    return readStoredUrls(data, projectId);
  }

  async addDomain(input: DomainInput): Promise<ProjectUrl> {
    const { ref, data } = await this.ownedProject(input.projectId);
    const stored = readStoredUrls(data, input.projectId);
    const origin = siteOrigin();
    const validation = prepareNewUrl({
      raw: input.value,
      kind: input.kind,
      origin,
      projectId: input.projectId,
      existing: stored,
    });
    if (!validation.ok) throw new RpcError(validation.code, 400);

    const slug = data.live_slug as string | null | undefined;
    let customToken = "";
    if (validation.kind === "generated") {
      const aliasSlug = validation.slug!;
      if (!isValidDeploySlug(aliasSlug)) throw new RpcError("SLUG_INVALID", 400);
      const existing = await this.d.collection("published_sites").doc(aliasSlug).get();
      if (existing.exists && existing.data()?.owner_id !== this.user.uid) throw new RpcError("SLUG_TAKEN", 409);
      if (!slug) {
        // An alias can only mirror a site that exists: publish first.
        throw new RpcError("NO_LIVE_SITE", 400);
      }
      if (aliasSlug !== slug) {
        await this.d.collection("published_sites").doc(aliasSlug).set(
          {
            alias_of: slug,
            project_id: input.projectId,
            owner_id: this.user.uid,
            status: "live",
            slug: aliasSlug,
            deployment_id: (data.live_deployment_id as string) ?? null,
            created_at: nowTs(),
            updated_at: nowTs(),
          },
          { merge: true },
        );
      }
    }

    if (validation.kind === "custom") {
      const token = crypto.randomBytes(16).toString("hex");
      customToken = token;
      const hostedDomainRef = this.d.collection("hosted_domains").doc(hostedDomainDocId(validation.hostname));
      const existingHost = await hostedDomainRef.get();
      if (existingHost.exists && existingHost.data()?.owner_id !== this.user.uid) throw new RpcError("DOMAIN_ALREADY_CONNECTED", 409);
      await ref.set(
        {
          custom_domain: validation.hostname,
          custom_domain_status: "pending_dns",
          custom_domain_token: token,
          updated_at: nowTs(),
        },
        { merge: true },
      );
      await hostedDomainRef.set({ hostname: validation.hostname, owner_id: this.user.uid, project_id: input.projectId, slug: slug ?? null, status: "pending", verification_token: token, updated_at: nowTs() }, { merge: true });
    }

    const url: ProjectUrl = {
      id: validation.kind === "custom" ? `domain-${validation.hostname}` : validation.kind === "preview" ? "preview" : `slug-${validation.slug}`,
      kind: validation.kind,
      url: validation.url,
      slug: validation.slug,
      hostname: validation.hostname,
      primary: stored.length === 0,
      status: validation.kind === "custom" ? "pending_dns" : "active",
      detail:
        validation.kind === "custom"
          ? `Set CNAME ${validation.hostname} → ${process.env.QORVYNA_TUNNEL_CNAME_TARGET?.trim() || "qorvyna.online"}; add TXT _qorvyna.${validation.hostname} = ${customToken}. Then verify DNS here.`
          : validation.kind === "preview"
            ? "Sandboxed preview served from the current project files."
            : "Alias of the same deployment — the host serves it immediately.",
      created_at: new Date().toISOString(),
    };
    await this.saveUrls(input.projectId, [...stored.filter((item) => item.id !== url.id), url]);
    return url;
  }

  async removeDomain(projectId: string, urlId: string): Promise<ProjectUrl[]> {
    const { data } = await this.ownedProject(projectId);
    const stored = readStoredUrls(data, projectId);
    const target = stored.find((item) => item.id === urlId);
    if (!target) throw new RpcError("NOT_FOUND", 404);
    if (target.primary) throw new RpcError("URL_PRIMARY_REQUIRED", 400);
    if (target.kind === "generated" && target.slug) {
      const live = (data.live_slug as string) ?? "";
      if (target.slug !== live) {
        const aliasRef = this.d.collection("published_sites").doc(target.slug);
        if ((await aliasRef.get()).data()?.alias_of) await aliasRef.delete().catch(() => {});
      }
    }
    if (target.kind === "custom") {
      await this.d.collection("hosted_domains").doc(hostedDomainDocId(target.hostname)).delete().catch(() => {});
      await this.d
        .collection("projects")
        .doc(projectId)
        .set({ custom_domain: "", custom_domain_status: "", custom_domain_token: "", updated_at: nowTs() }, { merge: true });
    }
    const next = stored.filter((item) => item.id !== urlId);
    await this.saveUrls(projectId, next);
    return next;
  }

  async setPrimaryUrl(projectId: string, urlId: string): Promise<ProjectUrl[]> {
    const { ref, data } = await this.ownedProject(projectId);
    const stored = readStoredUrls(data, projectId);
    const target = stored.find((item) => item.id === urlId);
    if (!target) throw new RpcError("NOT_FOUND", 404);
    if (target.kind === "preview") throw new RpcError("URL_NOT_PRIMARY", 400);
    if (target.kind === "custom" && target.status !== "active") throw new RpcError("DOMAIN_NOT_VERIFIED", 400);

    if (target.kind === "generated" && target.slug) {
      const slug = target.slug;
      const siteRef = this.d.collection("published_sites").doc(slug);
      const doc = await siteRef.get();
      const isAlias = Boolean(doc.data()?.alias_of);
      if (isAlias) {
        // Promote the alias: it becomes the real site and the old primary
        // becomes its alias, so both addresses keep working.
        const previous = (data.live_slug as string) ?? "";
        await this.d.collection("published_sites").doc(slug).set({ alias_of: null, status: "live", updated_at: nowTs() }, { merge: true });
        if (previous && previous !== slug) {
          await this.d
            .collection("published_sites")
            .doc(previous)
            .set({ alias_of: slug, project_id: projectId, owner_id: this.user.uid, status: "live", updated_at: nowTs() }, { merge: true });
        }
      }
      await ref.set({ live_slug: slug, live_url: publicUrl(slug), updated_at: nowTs() }, { merge: true });
    }

    const next = stored.map((item) => ({ ...item, primary: item.id === target.id }));
    await this.saveUrls(projectId, next);
    return next;
  }

  /**
   * Verify a custom domain by fetching the challenge file the owner published.
   * Only a real, reachable challenge flips the status to `active` (§7).
   */
  async verifyDomain(projectId: string): Promise<{ status: string; domain: string; detail?: string }> {
    const { ref, data } = await this.ownedProject(projectId);
    const domain = (data.custom_domain as string) ?? "";
    const token = (data.custom_domain_token as string) ?? "";
    if (!domain || !token) throw new RpcError("DOMAIN_NOT_SET", 400);
    let verified = false;
    let detail = "";
    try {
      const records = await resolveTxt(`_qorvyna.${domain}`);
      verified = records.flat().some((value) => value.trim() === token);
      if (!verified) detail = `Add the TXT record _qorvyna.${domain} with the challenge value shown in the domain settings.`;
    } catch {
      detail = `DNS verification record _qorvyna.${domain} was not found yet.`;
    }
    let status = "pending_dns";
    const slug = (data.live_slug as string) ?? "";
    const hostedDomainRef = this.d.collection("hosted_domains").doc(hostedDomainDocId(domain));
    if (verified && slug) {
      await hostedDomainRef.set({ hostname: domain, owner_id: this.user.uid, project_id: projectId, slug, status: "verifying", verification_token: token, updated_at: nowTs() }, { merge: true });
      try {
        const probe = await fetch(`https://${domain}/`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
        if (probe.ok) status = "verified";
        else detail = `DNS challenge passed, but ${domain} returned HTTP ${probe.status}. Check that its CNAME points to the QORVYNA Cloudflare Tunnel.`;
      } catch {
        detail = "DNS ownership passed, but the website is not reachable yet. Check the CNAME and Cloudflare proxy, then verify again.";
      }
    } else if (verified && !slug) {
      detail = "DNS ownership is verified. Publish the project first, then verify this domain again.";
    }
    await ref.set({ custom_domain_status: status, updated_at: nowTs() }, { merge: true });
    if (status === "verified") await hostedDomainRef.set({ hostname: domain, owner_id: this.user.uid, project_id: projectId, slug, status: "active", updated_at: nowTs() }, { merge: true });
    else await hostedDomainRef.set({ hostname: domain, owner_id: this.user.uid, project_id: projectId, slug: slug || null, status: "pending", updated_at: nowTs() }, { merge: true });
    const urls = readStoredUrls(data, projectId).map((item) =>
      item.kind === "custom" && item.hostname === domain
        ? {
            ...item,
            status: (status === "verified" ? "active" : "pending_dns") as ProjectUrl["status"],
            detail: status === "verified" ? "Verified: challenge found and the hostname serves this project." : detail || "Verification pending.",
          }
        : item,
    );
    await this.saveUrls(projectId, urls);
    return { status, domain, detail: detail || undefined };
  }

  // -- helpers ---------------------------------------------------------------

  private async envPublic(projectId: string): Promise<Record<string, string>> {
    const doc = await this.d.collection("projects").doc(projectId).get();
    return ((doc.data()?.env_public ?? {}) as Record<string, string>) ?? {};
  }

  private async ownedProject(projectId: string) {
    const ref = this.d.collection("projects").doc(projectId);
    const doc = await ref.get();
    if (!doc.exists || doc.data()?.owner_id !== this.user.uid || doc.data()?.archived_at) throw new RpcError("NOT_FOUND", 404);
    return { ref, data: doc.data() ?? {} };
  }

  /**
   * Pick the public address. An explicitly requested address is either free,
   * already owned by this user, or a hard SLUG_TAKEN — QORVYNA never silently
   * publishes somewhere else than the user asked for.
   */
  private async resolveSlug(input: unknown, origin: string, projectId: string): Promise<string> {
    const requested = origin.startsWith("requested") ? slugify(String(input ?? "")) : "";
    if (requested) {
      if (!isValidDeploySlug(requested)) throw new RpcError("SLUG_INVALID", 400);
      const doc = await this.d.collection("published_sites").doc(requested).get();
      const owner = doc.data()?.owner_id;
      const free = !doc.exists || (owner === this.user.uid && doc.data()?.project_id === projectId);
      if (!free) throw new RpcError("SLUG_TAKEN", 409);
      return requested;
    }
    const base = slugify(String(input ?? "")) || `site-${crypto.randomBytes(3).toString("hex")}`;
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = attempt ? `${base}-${crypto.randomBytes(2).toString("hex")}`.slice(0, 40) : base;
      if (!isValidDeploySlug(candidate)) continue;
      const doc = await this.d.collection("published_sites").doc(candidate).get();
      if (!doc.exists || (doc.data()?.owner_id === this.user.uid && doc.data()?.project_id === projectId)) return candidate;
    }
    const fallback = `site-${crypto.randomBytes(4).toString("hex")}`.slice(0, 40);
    if (!isValidDeploySlug(fallback)) throw new RpcError("SLUG_TAKEN", 409);
    return fallback;
  }

  private async nextVersion(projectId: string): Promise<number> {
    const snap = await this.d.collection("deployments").where("project_id", "==", projectId).get();
    const highest = snap.docs.reduce((max, doc) => Math.max(max, Number(doc.data().version ?? 0)), 0);
    return highest + 1;
  }

  private async writeSnapshot(
    deploymentId: string,
    artifacts: ProjectFile[],
    push: (step: DeployLogEntry["step"], detail: string) => void,
  ): Promise<boolean> {
    const bytes = artifacts.reduce((sum, file) => sum + byteLength(file), 0);
    if (artifacts.length > MAX_SNAPSHOT_FILES || bytes > MAX_SNAPSHOT_BYTES) {
      push("upload", `Rollback snapshot skipped (${artifacts.length} files / ${formatBytes(bytes)} exceed the retention budget).`);
      return false;
    }
    const ref = this.d.collection("deployments").doc(deploymentId);
    for (const file of artifacts) {
      await ref.collection("files").add({
        path: file.path,
        content: file.content,
        encoding: file.encoding ?? "utf8",
        content_type: contentTypeForPath(file.path),
      });
    }
    return true;
  }

  private async persistLog(deploymentId: string, log: DeployLogEntry[], status: DeploymentStatus): Promise<void> {
    await this.d
      .collection("deployments")
      .doc(deploymentId)
      .set({ log: log.slice(-MAX_LOG_ENTRIES), status, updated_at: nowTs() }, { merge: true })
      .catch(() => {});
  }

  private async syncGeneratedUrls(projectId: string, slug: string): Promise<void> {
    const doc = await this.d.collection("projects").doc(projectId).get();
    const data = doc.data() ?? {};
    const stored = readStoredUrls(data, projectId);
    const primary: ProjectUrl = {
      id: `slug-${slug}`,
      kind: "generated",
      url: publicUrl(slug),
      slug,
      hostname: "",
      primary: true,
      status: "active",
      detail: "Primary address of this deployment.",
      created_at: new Date().toISOString(),
    };
    const kept = stored.filter((item) => item.id !== primary.id && !(item.kind === "generated" && item.slug === slug));
    const next = [primary, ...kept];
    const hasPrimary = next.some((item) => item.primary);
    await this.saveUrls(projectId, hasPrimary ? next : next.map((item, index) => ({ ...item, primary: index === 0 })));
  }

  private async saveUrls(projectId: string, urls: ProjectUrl[]): Promise<void> {
    await this.d
      .collection("projects")
      .doc(projectId)
      .set({ urls: urls.slice(0, 12), updated_at: nowTs() }, { merge: true });
  }

  private async notify(projectId: string, slug: string): Promise<void> {
    await this.d
      .collection("notifications")
      .add({
        user_id: this.user.uid,
        type: "info",
        title: "Site published",
        body: `Your project is live at /s/${slug}.`,
        link: `/s/${slug}`,
        read_at: null,
        created_at: nowTs(),
      })
      .catch(() => {});
    void projectId;
  }

  private toRecord(id: string, data: Record<string, unknown>): DeploymentRecord {
    const status = normalizeStatus(data.status);
    const slug = (data.slug as string) ?? null;
    return {
      id,
      projectId: (data.project_id as string) ?? "",
      status,
      slug,
      // A URL is only exposed for a deployment the provider reports as live.
      // Legacy deployment records may contain an upstream localhost URL. The
      // slug is the durable hosting identity; never trust the stored origin.
      url: status === "live" ? (slug ? publicUrl(slug) : null) : null,
      environment: (data.environment as DeploymentRecord["environment"]) ?? "production",
      files: Number(data.files ?? 0),
      bytes: Number(data.bytes ?? 0),
      created_at: iso(data.created_at),
      updated_at: iso(data.updated_at),
      error: (data.error as string) || null,
      log: (Array.isArray(data.log) ? (data.log as DeployLogEntry[]) : []).slice(-MAX_LOG_ENTRIES),
      rollbackAvailable: Boolean(data.rollback_available),
      overridden: Boolean(data.overridden),
      version: Number(data.version ?? 0),
      runId: (data.run_id as string) ?? null,
    };
  }
}

// ---------------------------------------------------------------------------
// URL storage shape on the project document
// ---------------------------------------------------------------------------

export function readStoredUrls(data: Record<string, unknown>, projectId: string): ProjectUrl[] {
  const raw = Array.isArray(data.urls) ? (data.urls as Partial<ProjectUrl>[]) : [];
  const urls: ProjectUrl[] = [];
  for (const item of raw) {
    if (!item || typeof item.url !== "string" || !item.url) continue;
    // Older generated entries may have no explicit slug. Recover it from the
    // public path (never the origin); do not leak an unresolvable private URL.
    const kind: UrlKind = item.kind === "custom" || item.kind === "preview" ? item.kind : "generated";
    let generatedSlug = item.slug;
    if (kind === "generated" && (!generatedSlug || !isValidDeploySlug(generatedSlug))) {
      try {
        const match = new URL(item.url, siteOrigin()).pathname.match(/^\/s\/([^/]+)\/?$/);
        if (match && isValidDeploySlug(match[1])) generatedSlug = match[1];
      } catch { /* Invalid legacy URL. */ }
    }
    if (kind === "generated" && (!generatedSlug || !isValidDeploySlug(generatedSlug))) continue;
    urls.push({
      id: String(item.id ?? `url-${urls.length}`),
      kind,
      url: kind === "generated" ? publicUrl(generatedSlug!) : item.url,
      slug: kind === "generated" ? generatedSlug! : (item.slug as string) ?? null,
      hostname: (item.hostname as string) ?? "",
      primary: Boolean(item.primary),
      status: (item.status as ProjectUrl["status"]) ?? "active",
      detail: (item.detail as string) ?? "",
      created_at: typeof item.created_at === "string" ? item.created_at : new Date().toISOString(),
    });
  }

  const slug = (data.live_slug as string) ?? "";
  if (slug && !urls.some((item) => item.kind === "generated" && item.slug === slug)) {
    urls.unshift({
      id: `slug-${slug}`,
      kind: "generated",
      url: publicUrl(slug),
      slug,
      hostname: "",
      primary: !urls.some((item) => item.primary),
      status: "active",
      detail: "Primary address of this deployment.",
      created_at: new Date().toISOString(),
    });
  }
  // Preview always exists for a stored project, so it is offered as a URL too.
  if (!urls.some((item) => item.kind === "preview")) {
    urls.push({
      id: "preview",
      kind: "preview",
      url: `/api/projects/${projectId}/preview`,
      slug: null,
      hostname: "",
      primary: false,
      status: "active",
      detail: "Sandboxed preview served from your current project files.",
      created_at: new Date().toISOString(),
    });
  }
  if (urls.length && !urls.some((item) => item.primary)) urls[0] = { ...urls[0], primary: true };
  return urls;
}

function publishedFileId(path: string): string {
  return `pub_${crypto.createHash("sha256").update(path).digest("hex").slice(0, 40)}`;
}

/** Immutable release: upload beside the active version. Never touch /files or
 * the active release during verification. Legacy /files stays readable until
 * the new pointer is committed, and older releases remain for rollback. */
export async function stagePublishedFiles(siteRef: FirebaseFirestore.DocumentReference, releaseId: string, artifacts: ProjectFile[]) {
  const releaseRef = siteRef.collection("releases").doc(releaseId);
  const filesRef = releaseRef.collection("files");
  try {
    for (const file of artifacts) {
      await filesRef.doc(publishedFileId(file.path)).set({ path: file.path, content: file.content, encoding: file.encoding ?? "utf8", content_type: contentTypeForPath(file.path) });
    }
  } catch (error) {
    await Promise.all((await filesRef.listDocuments().catch(() => [])).map((doc) => doc.delete().catch(() => {})));
    throw error;
  }
  return {
    async commit() { /* Switching live_release_id is the atomic commit. */ },
    async restore() {
      await Promise.all((await filesRef.listDocuments().catch(() => [])).map((doc) => doc.delete().catch(() => {})));
    },
  };
}

export function publicUrl(slug: string): string {
  return projectPublicUrl(slug);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

type Deletable = { delete: () => Promise<unknown> };

async function safeListDocuments(ref: unknown): Promise<Deletable[]> {
  try {
    const collection = (ref as { collection: (name: string) => { listDocuments: () => Promise<Deletable[]> } }).collection("files");
    return await collection.listDocuments();
  } catch {
    return [];
  }
}

function bundlerMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 240) || "The bundler could not produce a publishable page.";
}

function deploymentMessage(error: unknown): string {
  if (error instanceof RpcError && error.code === "DEPLOY_VERIFY_FAILED") return "DEPLOY_VERIFY_FAILED";
  if (error instanceof RpcError) return error.code;
  if (error instanceof DeploymentUnavailableError) return error.code;
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 200) || "DEPLOY_FAILED";
}

export function createProvider(d: Db, user: SessionUser): FirestoreDeploymentProvider {
  return new FirestoreDeploymentProvider(d, user);
}
