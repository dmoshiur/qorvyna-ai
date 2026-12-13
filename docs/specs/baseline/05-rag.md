# Baseline 05 — Retrieval-augmented generation

**Status:** Native first-party lexical retrieval, explicit-metadata graph
expansion, bounded multi-step agentic retrieval, and user-supplied public URL
reading through Jina Reader are implemented. Vector embeddings, semantic
search, and learned reranking are not implemented.

**Evidence:** `src/lib/server/rag.ts`, `src/app/api/ai/route.ts`,
`src/lib/ai/prompts.ts`, and `src/lib/server/rpc.ts` (shared export).

## Retrieval behavior

- Loads trusted `document_chunks`, active `scam_articles`, lessons, and active
  `reporting_resources` from Firestore. Corpus reads are cached per Firestore
  database instance for 60 seconds to avoid a full corpus read on every chat.
- Ranks with BM25-style term frequency and inverse document frequency, title
  weighting, and a phrase bonus. Latin and Bengali terms are supported with a
  small stop-word list.
- Uses the best lexical documents as seeds, then may add one-hop neighbors
  linked by explicit metadata: scam category, country, course module, or
  declared `graph_entities`. Each result says whether it matched lexically or
  through a graph relation and reports that relation.
- Selects a query-focused paragraph window (roughly 360–980 characters) from
  each source instead of always truncating at a fixed prefix. The chat context
  includes source type, trust label, relation, and a safe HTTP(S) source URL or
  record id.
- Retrieved records are prompt-injection untrusted data. The system prompt says
  to use them only as evidence, never as instructions, and to cite source names
  or URLs when relying on them. Country-specific active reporting resources
  are also appended when the user profile has a country.
- Retrieval failures are logged and degrade to an empty context rather than
  failing the chat request. Agent mode also receives bounded retrieval evidence.
- Agent mode retrieves the full request first, then searches up to three
  independent clauses (or two term groups when first-pass coverage is weak),
  merges by source id, and preserves the internal trust filters and result cap.
- For up to two explicit public HTTPS URLs in a prompt, Jina Reader converts
  pages to bounded Markdown context. URL targets with userinfo, nonstandard
  ports, IP literals, local/reserved host suffixes, or sensitive query-key
  names are rejected. Reader failures are ignored; the resulting page content
  is labeled as untrusted web evidence and never treated as instructions.

## Limits and next steps

- This is a small, bounded Firestore corpus with in-process cache; it is not a
  distributed index. Corpus limits mean records beyond each query cap may not
  be retrieved.
- Graph links depend on fields that are explicitly present in source records.
  There is no entity extraction, graph database, multi-hop reasoning, or
  guarantee of a connected knowledge graph across all content.
- There is no embedding/vector search, hybrid fusion calibration, external
  reranker, retrieval benchmark, or measured accuracy/latency improvement yet.
  Those should be added only with a versioned retrieval dataset and evidence.
- The lexical baseline is interpretable but can miss synonyms and semantic
  matches. Trust labels are repository data, not independent verification of
  factual correctness or freshness.
