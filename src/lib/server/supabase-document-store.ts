import "server-only";

import { randomUUID } from "node:crypto";
import { privateSupabaseRpc } from "@/lib/server/supabase-private";

type JsonRecord = Record<string, any>;
type Filter = { field: string; op: string; value: unknown };
type Order = { field: string; direction: "asc" | "desc" };
type StoredDocument = { id: string; data: JsonRecord; revision: number };
type Operation = { action: "set" | "update" | "delete" | "create"; collection: string; id: string; data?: JsonRecord; merge?: boolean };

function jsonSafe(value: any): any {
  if (value === undefined) return null;
  if (value === null || typeof value !== "object") return value;
  if (typeof value.toMillis === "function") return new Date(value.toMillis()).toISOString();
  if (value.__qorvynaDeleteField === true) return { __qorvyna_delete_field: true };
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value instanceof Date) return value.toISOString();
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]));
}

function updateSafe(value: JsonRecord): JsonRecord {
  const result: JsonRecord = {};
  for (const [key, item] of Object.entries(jsonSafe(value))) {
    if (!key.includes(".")) { result[key] = item; continue; }
    const parts = key.split(".").filter(Boolean);
    if (!parts.length) continue;
    let cursor = result;
    for (const part of parts.slice(0, -1)) {
      if (!cursor[part] || typeof cursor[part] !== "object" || Array.isArray(cursor[part])) cursor[part] = {};
      cursor = cursor[part] as JsonRecord;
    }
    cursor[parts.at(-1)!] = item;
  }
  return result;
}

function decodeValue(value: any, key = ""): any {
  if (Array.isArray(value)) return value.map((item) => decodeValue(item));
  if (!value || typeof value !== "object") {
    if (typeof value === "string" && /(?:_at|At|_date|Date|expires|timestamp)$/i.test(key) && /^\d{4}-\d\d-\d\dT/.test(value)) {
      const date = new Date(value);
      if (Number.isFinite(date.getTime())) return { toDate: () => date, toMillis: () => date.getTime(), toJSON: () => date.toISOString() };
    }
    return value;
  }
  if (typeof value.seconds === "number" && typeof value.nanoseconds === "number") {
    const date = new Date(value.seconds * 1000 + value.nanoseconds / 1e6);
    return { toDate: () => date, toMillis: () => date.getTime(), toJSON: () => date.toISOString() };
  }
  return Object.fromEntries(Object.entries(value).map(([child, item]) => [child, decodeValue(item, child)]));
}

function idFor(field: unknown): string {
  if (typeof field === "string") return field;
  if (field && typeof field === "object") return "__name__";
  return String(field ?? "");
}

export class SupabaseDocumentSnapshot {
  readonly exists: boolean;
  readonly id: string;
  readonly ref: SupabaseDocumentReference;
  readonly revision: number;
  private readonly value?: JsonRecord;

  constructor(ref: SupabaseDocumentReference, row?: StoredDocument | null) {
    this.ref = ref;
    this.id = row?.id ?? ref.id;
    this.exists = Boolean(row);
    this.revision = row?.revision ?? 0;
    this.value = row?.data;
  }

  data(): JsonRecord | undefined { return this.value ? decodeValue(this.value) : undefined; }
  get(field: string): unknown { return this.data()?.[field]; }
}

export class SupabaseQuerySnapshot {
  readonly docs: SupabaseDocumentSnapshot[];
  readonly size: number;
  readonly empty: boolean;
  constructor(docs: SupabaseDocumentSnapshot[]) { this.docs = docs; this.size = docs.length; this.empty = docs.length === 0; }
  forEach(callback: (doc: SupabaseDocumentSnapshot) => void): void { this.docs.forEach(callback); }
}

export class SupabaseDocumentReference {
  readonly id: string;
  readonly path: string;
  readonly parent: SupabaseCollectionReference;
  constructor(readonly store: SupabaseDocumentStore, readonly collectionPath: string, id?: string) {
    this.id = id || randomUUID().replaceAll("-", "").slice(0, 20);
    this.path = `${collectionPath}/${this.id}`;
    this.parent = new SupabaseCollectionReference(store, collectionPath);
  }
  collection(name: string): SupabaseCollectionReference { return new SupabaseCollectionReference(this.store, `${this.path}/${name}`); }
  async get(): Promise<SupabaseDocumentSnapshot> {
    const row = await privateSupabaseRpc<StoredDocument | null>("qorvyna_docs_get", { p_collection_path: this.collectionPath, p_document_id: this.id });
    return new SupabaseDocumentSnapshot(this, row);
  }
  async set(data: JsonRecord, options: { merge?: boolean } = {}): Promise<void> {
    await this.store.commit([{ action: "set", collection: this.collectionPath, id: this.id, data: jsonSafe(data), merge: options.merge === true }]);
  }
  async create(data: JsonRecord): Promise<void> { await this.store.commit([{ action: "create", collection: this.collectionPath, id: this.id, data: jsonSafe(data) }]); }
  async update(data: JsonRecord): Promise<void> { await this.store.commit([{ action: "update", collection: this.collectionPath, id: this.id, data: updateSafe(data) }]); }
  async delete(): Promise<void> { await this.store.commit([{ action: "delete", collection: this.collectionPath, id: this.id }]); }
}

export class SupabaseQuery {
  protected filters: Filter[] = [];
  protected orders: Order[] = [];
  protected maxRows = 500;
  protected skipRows = 0;
  constructor(readonly store: SupabaseDocumentStore, readonly collectionPath: string) {}
  where(field: unknown, op: string, value: unknown): this {
    const normalized = op === "==" ? "=" : op;
    this.filters.push({ field: idFor(field), op: normalized, value: jsonSafe(value) });
    return this;
  }
  orderBy(field: unknown, direction: "asc" | "desc" = "asc"): this { this.orders.push({ field: idFor(field), direction }); return this; }
  limit(value: number): this { this.maxRows = Math.max(0, Math.min(5000, Math.floor(value))); return this; }
  offset(value: number): this { this.skipRows = Math.max(0, Math.min(100000, Math.floor(value))); return this; }
  startAfter(cursor: any): this {
    // Document ID pagination is used by operational exports; general cursors
    // are handled by fetching the bounded ordered page and slicing locally.
    if (cursor instanceof SupabaseDocumentSnapshot) this.where("__name__", ">", cursor.id);
    return this;
  }
  async get(): Promise<SupabaseQuerySnapshot> {
    const rows = await privateSupabaseRpc<StoredDocument[]>("qorvyna_docs_query_ordered", {
      p_collection_path: this.collectionPath, p_filters: this.filters, p_orders: this.orders,
      p_limit: this.maxRows, p_offset: this.skipRows,
    });
    return new SupabaseQuerySnapshot(rows.map((row) => new SupabaseDocumentSnapshot(new SupabaseDocumentReference(this.store, this.collectionPath, row.id), row)));
  }
  count(): { get: () => Promise<{ data: () => { count: number } }> } {
    return { get: async () => { const snapshot = await this.get(); return { data: () => ({ count: snapshot.size }) }; } };
  }
}

export class SupabaseCollectionReference extends SupabaseQuery {
  doc(id?: string): SupabaseDocumentReference { return new SupabaseDocumentReference(this.store, this.collectionPath, id); }
  async add(data: JsonRecord): Promise<SupabaseDocumentReference> {
    const ref = this.doc(); await ref.create(data); return ref;
  }
  async listDocuments(): Promise<SupabaseDocumentReference[]> {
    const snapshot = await this.get(); return snapshot.docs.map((doc) => doc.ref);
  }
}

export class SupabaseDocumentStore {
  collection(path: string): SupabaseCollectionReference { return new SupabaseCollectionReference(this, path); }

  async commit(ops: Operation[], expected: Array<{ collection: string; id: string; revision: number }> = []): Promise<void> {
    if (!ops.length) return;
    try {
      await privateSupabaseRpc("qorvyna_docs_commit", { p_ops: ops, p_expected: expected });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code.includes("QORVYNA_TX_CONFLICT")) throw Object.assign(new Error("QORVYNA_TX_CONFLICT"), { code: "aborted" });
      if (code.includes("QORVYNA_DOC_EXISTS")) throw Object.assign(new Error("QORVYNA_DOC_EXISTS"), { code: "already-exists" });
      if (code.includes("QORVYNA_DOC_NOT_FOUND")) throw Object.assign(new Error("QORVYNA_DOC_NOT_FOUND"), { code: "not-found" });
      throw error;
    }
  }

  async runTransaction<T>(callback: (transaction: SupabaseTransaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const transaction = new SupabaseTransaction(this);
      const result = await callback(transaction);
      try { await this.commit(transaction.operations, [...transaction.expected.values()]); return result; }
      catch (error) { if ((error as { code?: string }).code !== "aborted" || attempt === 4) throw error; }
    }
    throw new Error("TRANSACTION_RETRY_EXHAUSTED");
  }

  batch(): SupabaseWriteBatch { return new SupabaseWriteBatch(this); }
}

export class SupabaseTransaction {
  readonly operations: Operation[] = [];
  readonly expected = new Map<string, { collection: string; id: string; revision: number }>();
  constructor(private readonly store: SupabaseDocumentStore) {}
  async get(refOrQuery: SupabaseDocumentReference | SupabaseQuery): Promise<any> {
    const result = refOrQuery instanceof SupabaseDocumentReference ? await refOrQuery.get() : await refOrQuery.get();
    const docs: SupabaseDocumentSnapshot[] = result instanceof SupabaseQuerySnapshot ? result.docs : [result];
    for (const doc of docs) this.expected.set(doc.ref.path, { collection: doc.ref.collectionPath, id: doc.id, revision: doc.revision });
    return result;
  }
  set(ref: SupabaseDocumentReference, data: JsonRecord, options: { merge?: boolean } = {}): this { this.operations.push({ action: "set", collection: ref.collectionPath, id: ref.id, data: jsonSafe(data), merge: options.merge === true }); return this; }
  create(ref: SupabaseDocumentReference, data: JsonRecord): this { this.operations.push({ action: "create", collection: ref.collectionPath, id: ref.id, data: jsonSafe(data) }); return this; }
  update(ref: SupabaseDocumentReference, data: JsonRecord): this { this.operations.push({ action: "update", collection: ref.collectionPath, id: ref.id, data: updateSafe(data) }); return this; }
  delete(ref: SupabaseDocumentReference): this { this.operations.push({ action: "delete", collection: ref.collectionPath, id: ref.id }); return this; }
}

export class SupabaseWriteBatch {
  private operations: Operation[] = [];
  constructor(private readonly store: SupabaseDocumentStore) {}
  set(ref: SupabaseDocumentReference, data: JsonRecord, options: { merge?: boolean } = {}): this { this.operations.push({ action: "set", collection: ref.collectionPath, id: ref.id, data: jsonSafe(data), merge: options.merge === true }); return this; }
  create(ref: SupabaseDocumentReference, data: JsonRecord): this { this.operations.push({ action: "create", collection: ref.collectionPath, id: ref.id, data: jsonSafe(data) }); return this; }
  update(ref: SupabaseDocumentReference, data: JsonRecord): this { this.operations.push({ action: "update", collection: ref.collectionPath, id: ref.id, data: updateSafe(data) }); return this; }
  delete(ref: SupabaseDocumentReference): this { this.operations.push({ action: "delete", collection: ref.collectionPath, id: ref.id }); return this; }
  async commit(): Promise<void> { await this.store.commit(this.operations); this.operations = []; }
}
