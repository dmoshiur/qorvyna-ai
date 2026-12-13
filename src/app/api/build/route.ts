// =============================================================================
// QORVYNA build endpoint (§1, §3, §4, §14–§16, §24)
//
//   POST /api/build           start a real build run, stream its progress (SSE)
//   POST /api/build {resume_run_id}  continue a paused/interrupted run in a new
//                             execution session — same run, chat, project and task
//   GET  /api/build?run_id=   poll the persisted run state (never synthesised)
//   GET  /api/build?project_id=  the latest run for a project
//
// The pipeline in `src/lib/server/build.ts` does the work; this route only
// authenticates, forwards real events and mirrors them into Firestore so a
// reload, the project dashboard and the chat card all read the same state.
// =============================================================================

import { NextRequest, NextResponse } from "next/server";
import { adminDb, nowTs } from "@/lib/firebase/admin";
import { verifyIdToken, verifySession, type SessionUser } from "@/lib/firebase/session";
import { FirestoreDeploymentProvider } from "@/lib/deploy/firestore-provider";
import { closeBuildRun, runBuildPipeline, latestBuildRunForProject, readBuildRun, type ImageAssetRequest } from "@/lib/server/build";
import { sendableVoiceAsset } from "@/lib/server/voice-assets";
import { cancelAgentTask, createAgentTask, getAgentTask } from "@/lib/server/agent-tasks";
import { toFirestoreRun } from "@/lib/deploy/run-store";
import { getDeploymentOverview } from "@/lib/server/deploy";
import { detectBuildIntent } from "@/lib/ai/build-intent";
import { requestsClarificationFirst, type PendingAgentTask } from "@/lib/ai/agent-execution";
import { RpcError } from "@/lib/server/errors";
import { hasPermission } from "@/lib/server/rpc";
import { getSiteAvailability } from "@/lib/server/site-availability";
import type { BuildActions } from "@/lib/deploy/stages";
import { logGatewayFailure } from "@/lib/ai/provider-error";
import { mutationCsrfResponse } from "@/lib/server/request-security";
import { prepareResume } from "@/lib/server/build-resume";
import { clearResumeState } from "@/lib/server/continuation";
import { cancelRun } from "@/lib/deploy/stages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_CONCURRENT_RUNS = 2;
const encoder = new TextEncoder();

/** Same auth contract as /api/ai: session cookie, or a Firebase ID token. */
async function getUser(req: NextRequest): Promise<SessionUser | null> {
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (bearer && bearer.split(".").length === 3) {
    try {
      return await verifyIdToken(bearer);
    } catch {
      return null;
    }
  }
  if (req.headers.has("authorization")) return null;
  const cookie = req.cookies.get("__session")?.value;
  if (!cookie) return null;
  try {
    return await verifySession(cookie);
  } catch {
    return null;
  }
}

function providerFor(d: ReturnType<typeof adminDb>, user: SessionUser) {
  return new FirestoreDeploymentProvider(d, user);
}

function json(data: unknown, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(data, { status, headers });
}

function errorStatus(code: string): number {
  if (code === "UNAUTHENTICATED") return 401;
  if (code === "NOT_FOUND") return 404;
  if (code === "BUILD_RATE_LIMITED" || code === "PUBLISH_RATE_LIMITED") return 429;
  if (code === "AI_NOT_CONFIGURED" || code === "HOSTING_NOT_CONFIGURED") return 503;
  if (code === "BUILD_FAILED" || code === "AI_NO_FILES") return 422;
  return 400;
}

/** Concurrency guard so one user cannot start a fleet of builds. */
async function assertCapacity(userId: string): Promise<void> {
  const d = adminDb();
  const snap = await d.collection("build_runs").where("owner_id", "==", userId).get();
  const fiveMinutesAgo = Date.now() - 300_000;
  const active = snap.docs.filter((doc) => {
    const run = doc.data().run as { status?: string; updatedAt?: number } | undefined;
    if (!run) return false;
    if (run.status !== "running" && run.status !== "requested") return false;
    return Number(run.updatedAt ?? 0) >= fiveMinutesAgo;
  });
  if (active.length >= MAX_CONCURRENT_RUNS) throw new RpcError("BUILD_RATE_LIMITED", 429);
}

function parseActions(body: Record<string, unknown>, prompt: string): BuildActions {
  const raw = (body.actions ?? {}) as Record<string, unknown>;
  const intent = detectBuildIntent(prompt, { agentMode: true });
  return {
    build: typeof raw.build === "boolean" ? raw.build : true,
    publish: typeof raw.publish === "boolean" ? raw.publish : intent.publish,
    preview: typeof raw.preview === "boolean" ? raw.preview : !raw.publish,
  };
}

/** Attached text/code files, bounded and shape-checked (never trusted). */
function parseAttachments(body: Record<string, unknown>): Array<{ path: string; content: string }> {
  const raw = Array.isArray(body.attachments) ? body.attachments : [];
  const out: Array<{ path: string; content: string }> = [];
  for (const entry of raw.slice(0, 8)) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const path = typeof item.name === "string" ? item.name.trim().slice(0, 200) : "";
    const content = typeof item.content === "string" ? item.content.slice(0, 100_000) : "";
    if (!path || !content) continue;
    out.push({ path, content });
  }
  return out;
}

function parseImageRequests(body: Record<string, unknown>): ImageAssetRequest[] {
  const raw = Array.isArray(body.image_requests) ? body.image_requests : [];
  return raw
    .slice(0, 4)
    .map((item) => {
      const entry = (item ?? {}) as Record<string, unknown>;
      const prompt = typeof entry.prompt === "string" ? entry.prompt.trim() : "";
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      return { name: (name || "hero").slice(0, 40), prompt: prompt.slice(0, 900) };
    })
    .filter((entry) => entry.prompt.length > 8);
}

export async function POST(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "BAD_REQUEST" }, 400);
  }
  const requestId = typeof body.request_id === "string" ? body.request_id.slice(0, 100) : crypto.randomUUID();
  const prompt = typeof body.prompt === "string" ? body.prompt.slice(0, 12_000) : "";
  const projectId = typeof body.project_id === "string" && body.project_id.trim() ? body.project_id.trim().slice(0, 128) : null;
  const workspaceProjectId = typeof body.workspace_project_id === "string" && body.workspace_project_id.trim() ? body.workspace_project_id.trim().slice(0, 128) : null;
  const conversationId = typeof body.conversation_id === "string" ? body.conversation_id : null;

  const taskRaw = body.task_context as Record<string, unknown> | undefined;
  const taskContext: PendingAgentTask | null = taskRaw && typeof taskRaw.originalRequest === "string" && taskRaw.originalRequest.length <= 12_000
    ? { originalRequest: taskRaw.originalRequest, clarifications: Array.isArray(taskRaw.clarifications)
        ? taskRaw.clarifications.slice(0, 10).filter((entry: unknown) => entry && typeof entry === "object" && typeof (entry as { question?: unknown }).question === "string" && typeof (entry as { answer?: unknown }).answer === "string")
          .map((entry: { question: string; answer: string }) => ({ question: entry.question.slice(0, 1000), answer: entry.answer.slice(0, 2000) })) : [], state: "CLARIFICATION_REQUIRED", projectId: projectId ?? workspaceProjectId,
        taskId: typeof taskRaw.taskId === "string" ? taskRaw.taskId.slice(0, 128) : null }
    : null;
  const user = await getUser(req);
  if (!user) return json({ error: "UNAUTHENTICATED" }, 401);
  const d = adminDb();
  const availability = await getSiteAvailability(d);
  if (!availability.enabled && !(await hasPermission(d, user.uid, "system.settings"))) {
    return json({ error: "SITE_MAINTENANCE", detail: availability.message }, 503);
  }
  if (typeof body.resume_run_id === "string" && body.resume_run_id.trim()) {
    return resumeResponse(req, user, body.resume_run_id.trim().slice(0, 64));
  }
  if (!taskContext && requestsClarificationFirst(prompt)) return json({ error: "CLARIFICATION_REQUIRED", detail: "Ask the missing requirement in chat before starting a build." }, 409);

  try {
    await assertCapacity(user.uid);
  } catch (error) {
    const code = error instanceof RpcError ? error.code : "INTERNAL";
    return json({ error: code }, errorStatus(code));
  }

  const actions = parseActions(body, prompt);
  const chatMode: "code" | "agent" = body.mode === "code" ? "code" : "agent";
  const workspaceOnly = body.workspace_only === true && chatMode === "code" && !actions.publish && !actions.preview;
  // Only environments the hosting provider reports as supported can be asked
  // for; anything else falls back to the default rather than silently failing.
  const environment: "preview" | "production" = body.environment === "preview" ? "preview" : "production";
  if (!actions.build && !actions.publish && !actions.preview && !projectId) {
    return json({ error: "NO_BUILD_REQUESTED", run: null }, 400);
  }

  // The Agent always runs on the single QORVYNA model; any `model_id` in the
  // request body or a saved legacy preference is ignored.
  const runId = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  const wantsStream = (req.headers.get("accept") ?? "").includes("text/event-stream");
  const isTemporary = body.is_temporary === true;

  // A build run belongs to a conversation exactly like a chat turn: reuse the
  // caller's thread (only if it is theirs) or open one, and store the request
  // so a reload shows the same history. Temporary chats stay in memory.
  let convId = isTemporary ? null : conversationId;
  if (!isTemporary && prompt) {
    try {
      if (convId) {
        const existing = await d.collection("conversations").doc(convId).get();
        if (!existing.exists || (existing.data() as { user_id?: string } | undefined)?.user_id !== user.uid || existing.data()?.deleted_at) {
          return json({ error: "PROJECT_CONTEXT_MISSING", detail: "Open a chat you own or start a new chat before building." }, 404);
        }
      }
      if (!convId) {
        const created = await d.collection("conversations").add({
          user_id: user.uid,
          title: prompt.replace(/\s+/g, " ").slice(0, 60),
          mode: "agent",
          is_temporary: false,
          summary: "",
          archived_at: null,
          deleted_at: null,
          created_at: nowTs(),
          updated_at: nowTs(),
        });
        convId = created.id;
      }
      // Run again / Retry reuses the prompt that is already in the thread:
      // one request stays one user message however many times it is executed.
      const reuseUser = body.reuse_user === true && Boolean(conversationId);
      if (!reuseUser) {
        const visible = taskContext && typeof body.visible_message === "string" ? body.visible_message.slice(0, 12_000) : prompt.slice(0, 12_000);
        const messages = d.collection("conversations").doc(convId).collection("messages");
        const base = { role: "user", content: visible, created_at: nowTs() };
        const plain = { ...base, metadata: { mode: "agent", intent: "BUILD" } };
        // A voice message keeps its private recording in Agent mode exactly as
        // it does in Chat. The transcript is the request either way, so a
        // recording that cannot be linked never blocks the build.
        const audioAssetId = typeof body.audio_asset_id === "string" ? body.audio_asset_id.trim() : "";
        const voice = audioAssetId ? await sendableVoiceAsset(d, user.uid, audioAssetId, visible) : null;
        let linked = false;
        if (voice?.ok) {
          try {
            const ref = messages.doc();
            const assetRef = d.collection("chat_audio_assets").doc(audioAssetId);
            await d.runTransaction(async (tx) => {
              const snap = await tx.get(assetRef);
              if (snap.data()?.user_id !== user.uid || snap.data()?.conversation_id) throw new Error("AUDIO_ALREADY_SENT");
              tx.create(ref, { ...base, metadata: { ...plain.metadata, ...voice.metadata } });
              tx.update(assetRef, { conversation_id: convId, message_id: ref.id });
            });
            linked = true;
          } catch (error) {
            logGatewayFailure("build_voice_message", { requestId, userId: user.uid }, error);
          }
        }
        if (!linked) await messages.add(plain);
      }
    } catch (error) {
      // A persistent Agent chat requires durable storage. Continuing with a
      // missing conversation would create an unbound/duplicate project.
      logGatewayFailure("build_conversation", { requestId, userId: user.uid }, error);
      return json({ error: "PROJECT_STORAGE_UNAVAILABLE", detail: "Chat storage is unavailable; no Agent build was started. Retry when Firestore is reachable." }, 503);
    }
  }

  let taskId: string;
  try {
    if (taskContext?.taskId) {
      const existing = (await getAgentTask(d, user, taskContext.taskId)).task;
      if (existing.conversation_id !== convId || existing.status !== "awaiting_input") {
        return json({ error: "TASK_CONTEXT_CHANGED", detail: "The waiting task changed. Reload this Chat before continuing." }, 409);
      }
      taskId = existing.id;
    } else {
      const task = await createAgentTask(d, user, { title: (prompt || "QORVYNA build").replace(/\s+/g, " ").slice(0, 120), goal: prompt || `Build project ${projectId ?? "new"}`, conversation_id: convId, project_id: projectId });
      taskId = task.id;
    }
  } catch (error) {
    logGatewayFailure("build_task", { requestId, runId }, error);
    return json({ error: "TASK_STORAGE_UNAVAILABLE", detail: "The durable Agent task record could not be created, so no build was started." }, 503);
  }

  if (!wantsStream) {
    // Fire-and-check: the caller polls GET /api/build?run_id=… for real state.
    void runBuildPipeline({
      d,
      user,
      provider: providerFor(d, user),
      runId,
      projectId,
      workspaceProjectId,
      conversationId: convId,
      requestId,
      taskId,
      prompt,
      taskContext,
      actions,
      workspaceOnly,
      chatMode,
      environment,
      slug: typeof body.slug === "string" ? body.slug : null,
      allowOverride: body.allow_override === true,
      imageRequests: parseImageRequests(body),
      attachments: parseAttachments(body),
      isTemporary,
      maxFixAttempts: typeof body.max_fix_attempts === "number" ? Math.max(0, Math.min(8, body.max_fix_attempts)) : undefined,
    }).catch(async (error) => {
      logGatewayFailure("build_run", { requestId, runId }, error);
      // The request that owned this run is gone: without this the stored run
      // would read "Running" forever in every surface.
      await closeBuildRun(d, runId, {
        code: error instanceof RpcError ? error.code : "BUILD_RUN_FAILED",
        message: error instanceof Error && error.message ? error.message.slice(0, 400) : "The build worker stopped before it could finish. Nothing was published.",
      }).catch(() => undefined);
    });
    return json({ run_id: runId, task_id: taskId, conversation_id: convId, status: "queued" }, 202);
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (payload: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // The browser went away. The run keeps going and persists to
          // Firestore, so the UI can pick the real state up on the next poll.
          closed = true;
        }
      };
      const heartbeat = setInterval(() => send({ type: "heartbeat" }), 15_000);
      send({ type: "accepted", run_id: runId, task_id: taskId, request_id: requestId, conversation_id: convId });
      try {
        const result = await runBuildPipeline({
          d,
          user,
          provider: providerFor(d, user),
          runId,
          projectId,
          workspaceProjectId,
          conversationId: convId,
          requestId,
          taskId,
          prompt,
          taskContext,
              actions,
          workspaceOnly,
          chatMode,
          environment,
          slug: typeof body.slug === "string" ? body.slug : null,
          allowOverride: body.allow_override === true,
          imageRequests: parseImageRequests(body),
          attachments: parseAttachments(body),
          isTemporary,
          maxFixAttempts: typeof body.max_fix_attempts === "number" ? Math.max(0, Math.min(8, body.max_fix_attempts)) : undefined,
          onEvent: ({ run, stage, copy }) => send({ type: "run", stage, run, copy }),
        });
        // The final frame carries the summary sentence and the real
        // deployment, so the chat can commit its turn without a second read.
        send({
          type: "done",
          run: result.run,
          reply: result.reply,
          project_id: result.projectId,
          conversation_id: convId,
          deployment: result.run.deployment
            ? { id: result.run.deployment.id, status: result.run.deployment.status, url: result.run.deployment.url }
            : null,
        });
      } catch (error) {
        const code = error instanceof RpcError ? error.code : "BUILD_RUN_FAILED";
        const message = error instanceof Error && error.message ? error.message.slice(0, 240) : "The build stopped.";
        // Close the stored run before telling the browser: a stream that ends
        // on an error must never leave the run looking alive.
        const closed = await closeBuildRun(d, runId, { code, message }).catch(() => null);
        send({ type: "error", code, message });
        if (closed) send({ type: "done", run: closed, reply: "", project_id: closed.projectId, conversation_id: convId, deployment: null });
      } finally {
        clearInterval(heartbeat);
        try {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      // Closing the browser only detaches its event stream. The pipeline keeps
      // running and persists its checkpoints and final result in Firestore.
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-QORVYNA-Request-ID": requestId,
    },
  });
}

/**
 * Continue an existing run. Nothing new is created: no conversation, no user
 * message, no task, no project — the stored request carries on where the
 * previous execution session stopped.
 */
async function resumeResponse(req: NextRequest, user: SessionUser, runId: string): Promise<Response> {
  const d = adminDb();
  const wantsStream = (req.headers.get("accept") ?? "").includes("text/event-stream");
  let send: (payload: Record<string, unknown>) => void = () => undefined;
  let prepared: Awaited<ReturnType<typeof prepareResume>>;
  try {
    prepared = await prepareResume(d, user, runId, { onEvent: ({ run, stage, copy }) => send({ type: "run", stage, run, copy }) });
  } catch (error) {
    const code = error instanceof RpcError ? error.code : "INTERNAL";
    const status = code === "NOT_FOUND" ? 404 : code === "INTERNAL" ? 500 : 409;
    return json({ error: code, detail: error instanceof RpcError ? error.detail ?? null : null }, status);
  }
  const { state } = prepared;
  const run = runBuildPipeline;
  if (!wantsStream) {
    void run(prepared.input).catch(async (error) => {
      logGatewayFailure("build_resume", { runId }, error);
      await closeBuildRun(d, runId, {
        code: error instanceof RpcError ? error.code : "BUILD_RUN_FAILED",
        message: error instanceof Error && error.message ? error.message.slice(0, 400) : "The build worker stopped before it could finish.",
      }).catch(() => undefined);
    });
    return json({ run_id: runId, task_id: state.taskId, conversation_id: state.conversationId, project_id: state.projectId, status: "resumed", segment: state.segment + 1 }, 202);
  }
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      send = (payload) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)); } catch { closed = true; }
      };
      const heartbeat = setInterval(() => send({ type: "heartbeat" }), 15_000);
      send({ type: "accepted", run_id: runId, task_id: state.taskId, request_id: state.requestId, conversation_id: state.conversationId, resumed: true });
      try {
        const result = await run(prepared.input);
        send({
          type: "done", run: result.run, reply: result.reply, project_id: result.projectId, conversation_id: state.conversationId,
          deployment: result.run.deployment ? { id: result.run.deployment.id, status: result.run.deployment.status, url: result.run.deployment.url } : null,
        });
      } catch (error) {
        const code = error instanceof RpcError ? error.code : "BUILD_RUN_FAILED";
        const message = error instanceof Error && error.message ? error.message.slice(0, 240) : "The build stopped.";
        // Close the stored run before telling the browser: a stream that ends
        // on an error must never leave the run looking alive.
        const closed = await closeBuildRun(d, runId, { code, message }).catch(() => null);
        send({ type: "error", code, message });
        if (closed) send({ type: "done", run: closed, reply: "", project_id: closed.projectId, conversation_id: state.conversationId, deployment: null });
      } finally {
        clearInterval(heartbeat);
        try { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); } catch { /* already closed */ }
      }
    },
    cancel() {
      // A resumed worker also outlives a closed page; it remains recoverable
      // from the stored run and can be reopened from the conversation.
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}

export async function GET(req: NextRequest) {
  const user = await getUser(req);
  if (!user) return json({ error: "UNAUTHENTICATED" }, 401);
  const params = req.nextUrl.searchParams;
  const runId = params.get("run_id");
  const projectId = params.get("project_id");
  const d = adminDb();
  const now = Date.now();
  try {
    if (runId) {
      const run = await readBuildRun(d, user, runId, now);
      if (!run) return json({ error: "NOT_FOUND", run: null }, 404);
      return json({ run, deployment: run.projectId ? await getDeploymentOverview(d, user, run.projectId).catch(() => null) : null });
    }
    if (projectId) {
      const run = await latestBuildRunForProject(d, user, projectId, now);
      return json({ run: run ?? null, deployment: await getDeploymentOverview(d, user, projectId) });
    }
    return json({ error: "BAD_REQUEST" }, 400);
  } catch (error) {
    const code = error instanceof RpcError ? error.code : "INTERNAL";
    return json({ error: code }, errorStatus(code));
  }
}

export async function DELETE(req: NextRequest) {
  const csrf = mutationCsrfResponse(req);
  if (csrf) return csrf;
  const user = await getUser(req);
  if (!user) return json({ error: "UNAUTHENTICATED" }, 401);
  const runId = req.nextUrl.searchParams.get("run_id") ?? "";
  if (!runId) return json({ error: "BAD_REQUEST" }, 400);
  const d = adminDb();
  const run = await readBuildRun(d, user, runId);
  if (!run) return json({ error: "NOT_FOUND" }, 404);
  if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled" || run.status === "awaiting_input") return json({ run });
  const ref = d.collection("build_runs").doc(runId);
  if (run.status === "paused") {
    // No session is running, so there is nothing to signal: close it now.
    const cancelled = cancelRun(run, Date.now());
    await ref.set({ cancel_requested: true, resumable: false, run: toFirestoreRun(cancelled), updated_at: nowTs() }, { merge: true });
    await clearResumeState(d, runId).catch(() => null);
    if (run.taskId) await cancelAgentTask(d, user, run.taskId).catch(() => null);
    return json({ run: cancelled, status: "cancelled" });
  }
  await ref.set({ cancel_requested: true, run: { ...toFirestoreRun(run), cancelRequested: true }, updated_at: nowTs() }, { merge: true });
  if (run.taskId) await cancelAgentTask(d, user, run.taskId).catch(() => null);
  return json({ run: { ...run, cancelRequested: true }, status: "cancel_requested" });
}
