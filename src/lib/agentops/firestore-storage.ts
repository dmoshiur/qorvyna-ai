// =============================================================================
// QORVYNA AI — Firestore-backed AgentOps storage (server-only).
//
// Used in production when Firebase Admin is configured. Falls back to the
// in-memory store (see storage.ts) when Admin is unavailable so the engine
// always works (dev, tests, local preview). All writes are best-effort and
// never throw into the caller's request path.
// =============================================================================

import "server-only";
import { adminDb, type Db } from "@/lib/firebase/admin";
import type {
  AgentOpsStorage,
  ExecutionFilter,
} from "./storage";
import type {
  AgentOpsEvent,
  AuditEntry,
  ControlledMemoryEntry,
  EvaluationDataset,
  EvaluationRun,
  ExecutionRecord,
  Span,
} from "./types";

const COL_EXEC = "agentops_executions";
const COL_AUDIT = "agentops_audit";
const COL_SPANS = "agentops_spans";
const COL_DATASETS = "agentops_datasets";
const COL_RUNS = "agentops_runs";
const COL_MEMORY = "agentops_memory";

// AgentOps records contain optional span timestamps and metadata. Firestore's
// Admin SDK rejects `undefined` anywhere in a document, so strip it without
// changing Dates/Timestamps or other SDK value objects.
function firestoreSafe(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(firestoreSafe).filter((item) => item !== undefined);
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, firestoreSafe(item)]));
  }
  return value;
}

export class FirestoreAgentOpsStorage implements AgentOpsStorage {
  private failedWrites = 0;
  private lastFailureAt?: number;
  private lastWriteFailed = false;

  constructor(private db: Db = adminDb()) {}

  getHealth() {
    return {
      backend: "firestore" as const,
      persistence: this.lastWriteFailed ? "degraded" as const : "durable" as const,
      failedWrites: this.failedWrites,
      ...(this.lastFailureAt ? { lastFailureAt: this.lastFailureAt } : {}),
    };
  }

  private noteWriteFailure(error: unknown): void {
    this.failedWrites += 1;
    this.lastFailureAt = Date.now();
    this.lastWriteFailed = true;
    console.warn("[QORVYNA AgentOps] Firestore write failed", error instanceof Error ? error.message.slice(0, 160) : "unknown error");
  }

  private noteWriteSuccess(): void { this.lastWriteFailed = false; }

  async recordEvent(_event: AgentOpsEvent): Promise<void> {
    // Folding happens in the engine; the persisted record is written via putExecution.
    return;
  }

  async putExecution(record: ExecutionRecord): Promise<void> {
    try {
      await this.db
        .collection(COL_EXEC)
        .doc(record.executionId)
        .set(
          firestoreSafe({
            ...record,
            // keep arrays bounded in the doc
            steps: record.steps.slice(-200),
            toolCalls: record.toolCalls.slice(-200),
            loops: record.loops.slice(-100),
            circuitEvents: record.circuitEvents.slice(-100),
            errors: record.errors.slice(-100),
            recoveries: record.recoveries.slice(-100),
            transitions: record.transitions.slice(-100),
            agents: record.agents.slice(-100),
          }) as FirebaseFirestore.DocumentData,
          { merge: true },
        );
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async getExecution(executionId: string): Promise<ExecutionRecord | null> {
    try {
      const snap = await this.db.collection(COL_EXEC).doc(executionId).get();
      return snap.exists ? (snap.data() as ExecutionRecord) : null;
    } catch {
      return null;
    }
  }

  async listExecutions(filter: ExecutionFilter = {}): Promise<ExecutionRecord[]> {
    try {
      let query: FirebaseFirestore.Query = this.db.collection(COL_EXEC);
      const requestedLimit = filter.limit ?? 50;
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(200, Math.max(1, Math.floor(requestedLimit)))
        : 50;
      // Read only the newest page. Fetching 500 documents on every dashboard
      // poll exhausted the project's Firestore read quota. The userId +
      // startedAt composite index is defined in firestore.indexes.json.
      if (filter.userId) query = query.where("userId", "==", filter.userId);
      else if (filter.conversationId) query = query.where("conversationId", "==", filter.conversationId);
      const snap = await query.orderBy("startedAt", "desc").limit(limit).get();
      return snap.docs.map((d) => d.data() as ExecutionRecord)
        .filter((row) => (!filter.userId || row.userId === filter.userId)
          && (!filter.conversationId || row.conversationId === filter.conversationId)
          && (!filter.status || row.status === filter.status)
          && (!filter.mode || row.mode === filter.mode)
          && (filter.since == null || row.startedAt >= filter.since)
          && (filter.until == null || row.startedAt <= filter.until))
        .sort((a, b) => b.startedAt - a.startedAt);
    } catch (error) {
      console.warn("[QORVYNA AgentOps] listExecutions failed", error instanceof Error ? error.message : String(error));
      return [];
    }
  }

  async deleteExecution(executionId: string): Promise<void> {
    try {
      await this.db.collection(COL_EXEC).doc(executionId).delete();
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async appendAudit(entry: AuditEntry): Promise<void> {
    try {
      await this.db.collection(COL_AUDIT).add(entry);
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async listAudit(executionId: string, limit = 200): Promise<AuditEntry[]> {
    try {
      const snap = await this.db
        .collection(COL_AUDIT)
        .where("executionId", "==", executionId)
        .orderBy("at", "desc")
        .limit(limit)
        .get();
      return snap.docs.map((d) => d.data() as AuditEntry);
    } catch {
      return [];
    }
  }

  async appendSpan(span: Span): Promise<void> {
    try {
      await this.db
        .collection(COL_SPANS)
        .doc(`${span.traceId}_${span.spanId}`)
        .set(firestoreSafe(span) as FirebaseFirestore.DocumentData, { merge: true });
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async listSpans(traceId: string, limit = 500): Promise<Span[]> {
    try {
      const snap = await this.db
        .collection(COL_SPANS)
        .where("traceId", "==", traceId)
        .orderBy("startTime", "asc")
        .limit(limit)
        .get();
      return snap.docs.map((d) => d.data() as Span);
    } catch {
      return [];
    }
  }

  async listTraces(limit = 200): Promise<Span[]> {
    try {
      const snap = await this.db.collection(COL_SPANS).orderBy("startTime", "desc").limit(limit).get();
      return snap.docs.map((d) => d.data() as Span);
    } catch {
      return [];
    }
  }

  async putDataset(dataset: EvaluationDataset): Promise<void> {
    try {
      await this.db.collection(COL_DATASETS).doc(dataset.id).set(dataset, { merge: true });
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async getDataset(id: string): Promise<EvaluationDataset | null> {
    try {
      const snap = await this.db.collection(COL_DATASETS).doc(id).get();
      return snap.exists ? (snap.data() as EvaluationDataset) : null;
    } catch {
      return null;
    }
  }

  async listDatasets(): Promise<EvaluationDataset[]> {
    try {
      const snap = await this.db.collection(COL_DATASETS).orderBy("createdAt", "desc").get();
      return snap.docs.map((d) => d.data() as EvaluationDataset);
    } catch {
      return [];
    }
  }

  async putRun(run: EvaluationRun): Promise<void> {
    try {
      await this.db.collection(COL_RUNS).doc(run.id).set(run, { merge: true });
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async getRun(id: string): Promise<EvaluationRun | null> {
    try {
      const snap = await this.db.collection(COL_RUNS).doc(id).get();
      return snap.exists ? (snap.data() as EvaluationRun) : null;
    } catch {
      return null;
    }
  }

  async listRuns(datasetId?: string): Promise<EvaluationRun[]> {
    try {
      let query: FirebaseFirestore.Query = this.db.collection(COL_RUNS);
      if (datasetId) query = query.where("datasetId", "==", datasetId);
      const snap = await query.orderBy("startedAt", "desc").get();
      return snap.docs.map((d) => d.data() as EvaluationRun);
    } catch {
      return [];
    }
  }

  async listMemory(executionId: string): Promise<ControlledMemoryEntry[]> {
    try {
      const snap = await this.db
        .collection(COL_MEMORY)
        .where("executionId", "==", executionId)
        .limit(100)
        .get();
      return snap.docs
        .map((d) => d.data() as ControlledMemoryEntry)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      return [];
    }
  }

  async putMemory(entry: ControlledMemoryEntry): Promise<void> {
    try {
      await this.db
        .collection(COL_MEMORY)
        .doc(`${entry.executionId}__${entry.target}`)
        .set(entry, { merge: true });
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async deleteMemory(executionId: string, target: string): Promise<void> {
    try {
      await this.db.collection(COL_MEMORY).doc(`${executionId}__${target}`).delete();
      this.noteWriteSuccess();
    } catch (error) {
      this.noteWriteFailure(error);
    }
  }

  async pruneExpired(olderThanMs: number): Promise<number> {
    try {
      const cutoff = Date.now() - Math.max(0, olderThanMs);
      const snap = await this.db
        .collection(COL_EXEC)
        .where("startedAt", "<", cutoff)
        .limit(200)
        .get();
      let pruned = 0;
      for (const doc of snap.docs) {
        const data = doc.data() as ExecutionRecord;
        const terminal = ["completed", "failed", "cancelled", "circuit_open"].includes(data.status);
        if (terminal && (data.endedAt ?? data.startedAt) < cutoff) {
          await doc.ref.delete();
          pruned += 1;
        }
      }
      return pruned;
    } catch {
      return 0;
    }
  }
}
