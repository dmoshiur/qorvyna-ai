import "server-only";

import type { Db } from "@/lib/firebase/admin";

export type RagChunk = {
  source_id: string;
  title: string;
  content: string;
  source_type: string;
  trust_level: string;
  source_url?: string;
  retrieval_reason: "keyword" | "graph" | "agentic";
  related_by?: string;
};

type GraphLink = { key: string; label: string };
type SourceDocument = Omit<RagChunk, "content" | "retrieval_reason" | "related_by"> & { content: string; graph: GraphLink[] };
type SearchCache = { expiresAt: number; documents: SourceDocument[]; pending?: Promise<SourceDocument[]> };
type IndexedDocument = { source: SourceDocument; titleTerms: string[]; bodyTerms: string[]; counts: Map<string, number>; tokenCount: number };
type CorpusIndex = { docs: IndexedDocument[]; documentFrequency: Map<string, number>; averageLength: number };

const CORPUS_CACHE_TTL_MS = 60_000;
const corpusCache = new WeakMap<object, SearchCache>();
const indexCache = new WeakMap<SourceDocument[], CorpusIndex>();
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "what", "when", "where", "which", "who", "why", "how", "can", "could", "would", "should", "does", "did", "are", "was", "were", "you", "your", "about", "into", "have", "has", "had", "not",
  "এবং", "কিন্তু", "কেন", "কী", "কি", "কিভাবে", "কেমন", "আপনি", "তুমি", "তোমার", "আমার", "হয়", "হবে", "ছিল", "থেকে", "জন্য", "এই", "সেই", "একটি",
]);

function stringValue(value: unknown, max = 20_000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function tokenize(text: string): string[] {
  return text
    .toLocaleLowerCase()
    .replace(/[^a-z0-9\u0980-\u09FF\s]/g, " ")
    .split(/\s+/)
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function graphKey(kind: string, raw: unknown): string {
  const value = stringValue(raw, 120).toLocaleLowerCase().replace(/[^a-z0-9\u0980-\u09FF]+/g, "-").replace(/^-|-$/g, "");
  return value ? `${kind}:${value}` : "";
}

function graphLinks(kind: string, value: unknown): GraphLink[] {
  if (typeof value !== "string" || !value.trim()) return [];
  const key = graphKey(kind, value);
  return key ? [{ key, label: `${kind.replaceAll("_", " ")}: ${value.trim().slice(0, 80)}` }] : [];
}

function safeHttpUrl(value: unknown): string | undefined {
  const raw = stringValue(value, 1200);
  try {
    const url = new URL(raw);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url.toString();
  } catch { /* invalid or relative source URL */ }
  return undefined;
}

function makeSource(input: {
  id: string; title: unknown; content: unknown; sourceType: string; trust: unknown;
  sourceUrl?: unknown; links?: GraphLink[];
}): SourceDocument | null {
  const title = stringValue(input.title, 240);
  const content = stringValue(input.content, 30_000);
  if (!title || !content) return null;
  return {
    source_id: input.id.slice(0, 220), title, content,
    source_type: input.sourceType.slice(0, 64),
    trust_level: stringValue(input.trust, 64) || "trusted_internal",
    ...(safeHttpUrl(input.sourceUrl) ? { source_url: safeHttpUrl(input.sourceUrl) } : {}),
    graph: input.links ?? [],
  };
}

async function fetchCorpus(db: Db): Promise<SourceDocument[]> {
  const [chunks, articles, lessons, resources] = await Promise.all([
    db.collection("document_chunks").where("trust_level", "in", ["trusted_official", "trusted_internal"]).limit(300).get(),
    db.collection("scam_articles").where("status", "==", "active").limit(300).get(),
    db.collection("lessons").limit(500).get(),
    db.collection("reporting_resources").where("status", "==", "active").limit(200).get(),
  ]);
  const documents: SourceDocument[] = [];

  for (const snap of chunks.docs) {
    const data = snap.data();
    const declaredEntities = Array.isArray(data.graph_entities) ? data.graph_entities.slice(0, 12) : [];
    const links = declaredEntities.flatMap((value) => graphLinks("entity", value));
    const source = makeSource({ id: `document_chunks/${snap.id}`, title: data.title, content: data.content, sourceType: stringValue(data.source_type, 64) || "knowledge", trust: data.trust_level, sourceUrl: data.source_url, links });
    if (source) documents.push(source);
  }

  for (const snap of articles.docs) {
    const data = snap.data();
    const content = [data.description, data.warning_signs, data.prevention, data.response_steps, data.reporting_guidance].map((value) => stringValue(value, 8000)).filter(Boolean).join("\n\n");
    const links = [...graphLinks("scam_category", data.category_id), ...graphLinks("country", data.country)];
    const source = makeSource({ id: `scam_articles/${snap.id}`, title: data.title, content, sourceType: "scam_article", trust: data.trust_level, sourceUrl: data.source_url, links });
    if (source) documents.push(source);
  }

  for (const snap of lessons.docs) {
    const data = snap.data();
    const content = [data.summary, data.body].map((value) => stringValue(value, 12_000)).filter(Boolean).join("\n\n");
    const source = makeSource({ id: `lessons/${snap.id}`, title: data.title, content, sourceType: "lesson", trust: "trusted_internal", links: graphLinks("course_module", data.module_id) });
    if (source) documents.push(source);
  }

  for (const snap of resources.docs) {
    const data = snap.data();
    const content = [data.description, data.official_url, data.phone ? `Phone: ${data.phone}` : ""].map((value) => stringValue(value, 4000)).filter(Boolean).join("\n\n");
    const links = [...graphLinks("country", data.country_id), ...graphLinks("reporting_category", data.category)];
    const source = makeSource({ id: `reporting_resources/${snap.id}`, title: data.organization, content, sourceType: "reporting_resource", trust: "trusted_official", sourceUrl: data.official_url, links });
    if (source) documents.push(source);
  }
  return documents;
}

async function cachedCorpus(db: Db): Promise<SourceDocument[]> {
  const key = db as object;
  const now = Date.now();
  const cached = corpusCache.get(key);
  if (cached && cached.expiresAt > now) {
    if (cached.pending) return cached.pending;
    return cached.documents;
  }
  const pending = fetchCorpus(db);
  const entry: SearchCache = { expiresAt: now + CORPUS_CACHE_TTL_MS, documents: [], pending };
  corpusCache.set(key, entry);
  try {
    entry.documents = await pending;
    entry.pending = undefined;
    entry.expiresAt = Date.now() + CORPUS_CACHE_TTL_MS;
    return entry.documents;
  } catch (error) {
    corpusCache.delete(key);
    throw error;
  }
}

type Scored = { source: SourceDocument; score: number; tokenCount: number };

function indexCorpus(documents: SourceDocument[]): CorpusIndex {
  const cached = indexCache.get(documents);
  if (cached) return cached;
  const docs = documents.map((source) => {
    const titleTerms = tokenize(source.title);
    const bodyTerms = tokenize(source.content);
    const counts = new Map<string, number>();
    for (const term of bodyTerms) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { source, titleTerms, bodyTerms, counts, tokenCount: Math.max(1, bodyTerms.length) };
  });
  const documentFrequency = new Map<string, number>();
  for (const doc of docs) for (const term of new Set([...doc.titleTerms, ...doc.bodyTerms])) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
  const index = { docs, documentFrequency, averageLength: docs.length ? docs.reduce((sum, doc) => sum + doc.tokenCount, 0) / docs.length : 1 };
  indexCache.set(documents, index);
  return index;
}

function rankCorpus(documents: SourceDocument[], queryTerms: string[], phrase: string): Scored[] {
  const index = indexCorpus(documents);
  return index.docs.map((doc) => {
    let score = 0;
    for (const term of queryTerms) {
      const frequency = doc.counts.get(term) ?? 0;
      const df = index.documentFrequency.get(term) ?? 0;
      if (!frequency && !doc.titleTerms.includes(term)) continue;
      const idf = Math.log(1 + (index.docs.length - df + 0.5) / (df + 0.5));
      const denominator = frequency + 1.2 * (0.25 + 0.75 * doc.tokenCount / index.averageLength);
      score += frequency ? idf * (frequency * 2.2) / denominator : 0;
      if (doc.titleTerms.includes(term)) score += idf * 1.5;
    }
    if (phrase.length >= 4 && `${doc.source.title} ${doc.source.content}`.toLocaleLowerCase().includes(phrase)) score += 2.5;
    if (doc.source.source_type === "reporting_resource") score *= 1.08;
    return { source: doc.source, score, tokenCount: doc.tokenCount };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.source.title.localeCompare(b.source.title));
}

/**
 * High-precision near-duplicate detection for retrieved passages. This is a
 * lexical overlap filter, not embedding-based semantic similarity: require a
 * very high Jaccard or containment score so related-but-complementary sources
 * remain available to the model.
 */
function isNearDuplicatePassage(left: string, right: string): boolean {
  const a = new Set(tokenize(left));
  const b = new Set(tokenize(right));
  if (a.size < 8 || b.size < 8) return false;
  let intersection = 0;
  for (const term of a) if (b.has(term)) intersection++;
  const union = a.size + b.size - intersection;
  const jaccard = union ? intersection / union : 0;
  const containment = intersection / Math.min(a.size, b.size);
  return jaccard >= 0.84 || containment >= 0.94;
}

function removeNearDuplicatePassages(chunks: RagChunk[]): RagChunk[] {
  const kept: RagChunk[] = [];
  for (const chunk of chunks) {
    if (!kept.some((existing) => isNearDuplicatePassage(existing.content, chunk.content))) kept.push(chunk);
  }
  return kept;
}

function variableContextChunk(source: SourceDocument, queryTerms: string[]): string {
  const rawParagraphs = source.content.split(/\r?\n\s*\r?\n|\r?\n(?=#{1,6}\s)/).map((part) => part.trim()).filter(Boolean);
  const paragraphs = rawParagraphs.length > 1 ? rawParagraphs : source.content.split(/(?<=[.!?।])\s+(?=[A-Z0-9\u0980-\u09FF])/).map((part) => part.trim()).filter(Boolean);
  const targetChars = Math.max(360, Math.min(980, 360 + queryTerms.length * 40));
  const windows: string[] = [];
  let current = "";
  for (const paragraph of paragraphs.length ? paragraphs : [source.content]) {
    const pieces = paragraph.length > 1200 ? paragraph.match(/.{1,1050}(?:\s|$)/g) ?? [paragraph] : [paragraph];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 2 > targetChars) {
        windows.push(current);
        current = current.length < 220 ? current : "";
      }
      current = current ? `${current}\n${piece}` : piece;
      if (current.length >= targetChars) { windows.push(current); current = ""; }
    }
  }
  if (current) windows.push(current);
  const best = windows.map((text) => ({ text, score: queryTerms.reduce((sum, term) => sum + (tokenize(text).includes(term) ? 1 : 0), 0) })).sort((a, b) => b.score - a.score || a.text.length - b.text.length)[0];
  return (best?.text || source.content).slice(0, 1200);
}

function toResult(source: SourceDocument, queryTerms: string[], retrievalReason: RagChunk["retrieval_reason"], relatedBy?: string): RagChunk {
  return {
    source_id: source.source_id,
    title: source.title,
    content: variableContextChunk(source, queryTerms),
    source_type: source.source_type,
    trust_level: source.trust_level,
    ...(source.source_url ? { source_url: source.source_url } : {}),
    retrieval_reason: retrievalReason,
    ...(relatedBy ? { related_by: relatedBy } : {}),
  };
}

/**
 * Trust-filtered hybrid lexical + one-hop knowledge-graph retrieval.
 * Graph links are derived only from explicit source metadata (category,
 * country, course module, or declared graph_entities); no entities are guessed
 * from user text. The shared corpus cache cuts repeat Firestore reads.
 */
export async function ragSearch(db: Db, query: string, limit = 5): Promise<RagChunk[]> {
  const safeQuery = query.slice(0, 400).trim();
  const queryTerms = [...new Set(tokenize(safeQuery))];
  if (!queryTerms.length) return [];
  const maxResults = Math.max(1, Math.min(10, Math.floor(limit) || 5));
  const documents = await cachedCorpus(db);
  const ranked = rankCorpus(documents, queryTerms, safeQuery.toLocaleLowerCase());
  const seeds = ranked.slice(0, Math.min(3, maxResults));
  if (!seeds.length) return [];

  const byGraphKey = new Map<string, Array<{ source: SourceDocument; label: string }>>();
  for (const source of documents) for (const link of source.graph) {
    const list = byGraphKey.get(link.key) ?? [];
    list.push({ source, label: link.label });
    byGraphKey.set(link.key, list);
  }
  const lexicalScore = new Map(ranked.map((item) => [item.source.source_id, item.score]));
  const output: RagChunk[] = [];
  const seen = new Set<string>();
  const add = (source: SourceDocument, reason: RagChunk["retrieval_reason"], relatedBy?: string) => {
    if (seen.has(source.source_id) || output.length >= maxResults) return;
    seen.add(source.source_id);
    const chunk = toResult(source, queryTerms, reason, relatedBy);
    if (!output.some((existing) => isNearDuplicatePassage(existing.content, chunk.content))) output.push(chunk);
  };

  for (const seed of seeds) {
    add(seed.source, "keyword");
    const neighbors = seed.source.graph.flatMap((link) => (byGraphKey.get(link.key) ?? [])
      .filter((entry) => entry.source.source_id !== seed.source.source_id && !seen.has(entry.source.source_id))
      .map((entry) => ({ ...entry, lexicalScore: lexicalScore.get(entry.source.source_id) ?? 0 }))
    ).sort((a, b) => b.lexicalScore - a.lexicalScore || a.source.title.localeCompare(b.source.title));
    const neighbor = neighbors[0];
    if (neighbor) add(neighbor.source, "graph", neighbor.label);
    if (output.length >= maxResults) break;
  }
  for (const item of ranked) {
    if (output.length >= maxResults) break;
    add(item.source, "keyword");
  }
  return output;
}

/**
 * Multi-step retrieval controller for research and agent tasks. It first
 * retrieves against the complete question, then selectively searches
 * independent clauses when the request contains multiple information needs
 * or the first pass has weak coverage. Results are merged by source id and
 * stay within the same trust and corpus limits as ordinary RAG.
 */
export async function ragAgenticSearch(db: Db, query: string, limit = 6): Promise<RagChunk[]> {
  const cleanQuery = query.slice(0, 1200).trim();
  if (!cleanQuery) return [];
  const firstPass = await ragSearch(db, cleanQuery, Math.min(3, limit));
  const clauses = cleanQuery
    .split(/\s+(?:and|also|versus|vs\.?|compare|plus|abong|baong|এবং|আর|এছাড়া|তুলনা)\s+|[;\n]+/i)
    .map((part) => part.trim())
    .filter((part) => part.length >= 12 && new Set(tokenize(part)).size >= 2)
    .slice(0, 3);
  const shouldExplore = clauses.length > 1 || firstPass.length < Math.min(2, limit);
  if (!shouldExplore) return firstPass;

  const terms = [...new Set(tokenize(cleanQuery))];
  const followUps = clauses.length > 1
    ? clauses
    : firstPass.length < Math.min(2, limit) && terms.length >= 4
      ? [terms.slice(0, Math.ceil(terms.length / 2)).join(" "), terms.slice(Math.floor(terms.length / 2)).join(" ")]
      : [];
  const merged = new Map(firstPass.map((chunk) => [chunk.source_id, chunk]));
  for (const followUp of followUps) {
    if (merged.size >= Math.min(10, Math.max(1, limit))) break;
    const next = await ragSearch(db, followUp, Math.min(5, limit));
    for (const chunk of next) {
      if (merged.has(chunk.source_id) || [...merged.values()].some((existing) => isNearDuplicatePassage(existing.content, chunk.content))) continue;
      merged.set(chunk.source_id, { ...chunk, retrieval_reason: "agentic", related_by: `follow-up query: ${followUp.slice(0, 120)}` });
    }
  }
  return removeNearDuplicatePassages([...merged.values()]).slice(0, Math.max(1, Math.min(10, limit)));
}

/** Return a bounded, content-free graph view of the same trusted RAG corpus. */
export async function ragKnowledgeGraph(db: Db, limit = 100) {
  const documents = await cachedCorpus(db);
  const maxDocs = Math.max(1, Math.min(250, Math.floor(limit) || 100));
  const sample = documents.slice(0, maxDocs);
  const counts = new Map<string, { label: string; type: string; sources: number }>();
  for (const doc of documents) for (const link of doc.graph) {
    const entry = counts.get(link.key) ?? { label: link.label, type: link.key.split(":", 1)[0], sources: 0 };
    entry.sources++;
    counts.set(link.key, entry);
  }
  const usedKeys = new Set(sample.flatMap((doc) => doc.graph.map((link) => link.key)));
  const nodes = [
    ...sample.map((doc) => ({ id: `source:${doc.source_id}`, label: doc.title, type: doc.source_type })),
    ...[...counts.entries()].filter(([key]) => usedKeys.has(key)).map(([id, item]) => ({ id, label: item.label, type: item.type, sources: item.sources })),
  ];
  const edges = sample.flatMap((doc) => doc.graph.map((link) => ({ source: `source:${doc.source_id}`, target: link.key, label: "tagged as" })));
  return { nodes, edges, sourceCount: documents.length, nodeCount: documents.length + counts.size, edgeCount: [...documents].reduce((n, doc) => n + doc.graph.length, 0), truncated: documents.length > sample.length };
}
