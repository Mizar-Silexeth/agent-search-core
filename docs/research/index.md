# Independent index prior-art and license gate

## Scope

Persistent local document/chunk indexing for v0.2: SQLite FTS5 lexical search, SHA-256 content-hash deduplication, incremental counters, optional Float32 vector BLOB/JSON storage, and brute-force cosine search. No hosted search API or third-party runtime package is used.

Review date: 2026-11-30 (UTC).

## Candidates inspected

### 1. Node.js `node:sqlite`

- Repository / official API: https://github.com/nodejs/node and https://nodejs.org/api/sqlite.html
- License: MIT.
- Maintenance: official Node 24.x runtime; local probe used Node `v24.20.0` with SQLite `3.53.4`.
- Exact API inspected: `DatabaseSync`, `database.exec()`, `database.prepare()`, `Statement.run()`, `Statement.all()`, `Statement.get()`, and the documented JavaScript-to-SQLite BLOB mapping through `Uint8Array`.
- Decision: **depend** on the Node standard library. It provides synchronous transactions, prepared statements, persistent databases, and BLOB binding without an npm dependency.
- Risks: `node:sqlite` is version-dependent. The package already requires Node `>=24`; the index constructor fails loudly if FTS5 cannot be created rather than silently degrading lexical search.

### 2. SQLite FTS5

- Official API: https://sqlite.org/fts5.html
- License: SQLite is public-domain software; no SQLite source is copied or vendored.
- Maintenance: official SQLite documentation; local runtime reported SQLite `3.53.4` with FTS5 available.
- Exact API inspected: `CREATE VIRTUAL TABLE ... USING fts5(...)`, `MATCH`, `bm25()`, and the `unicode61` tokenizer.
- Decision: **depend** through `node:sqlite`. Store original chunk text separately and insert a CJK-spaced copy into FTS5 so Chinese substring queries work without altering returned content.
- Risks: `unicode61` does not segment contiguous CJK text. The index spaces CJK characters only in FTS input; source content and citations remain unchanged. BM25 scores are converted to positive relevance values.

### 3. sqlite-vec

- Repository: https://github.com/asg017/sqlite-vec
- License: MIT and Apache-2.0, verified from `LICENSE-MIT` and `LICENSE-APACHE`.
- Maintenance: public commit feed showed `v0.1.10-alpha.4` at `2026-05-18T06:50:43Z`; the README explicitly labels the project pre-v1.
- Exact API inspected: README `vec0` example creating `sample_embedding float[8]`, inserting JSON or compact binary vectors, and KNN querying with `WHERE sample_embedding MATCH ? ORDER BY distance`.
- Decision: **reimplement** a small Float32 BLOB/JSON codec plus brute-force cosine search. The v0.2 contract only requires optional local cosine search; loading a native extension and depending on a pre-v1 API is unnecessary for the expected index sizes.
- Risks: brute-force cosine is O(N) and not ANN. Float32 storage reduces precision. The implementation caps vector dimensions, skips dimension mismatches, handles zero vectors safely, and keeps the API independent of sqlite-vec so a future extension can be added without changing callers.

## Implementation decision

Use `node:sqlite` only. Documents and chunks live in ordinary tables; FTS5 stores title/heading/content; vectors are stored as little-endian Float32 BLOBs with a JSON mirror. SHA-256 hashes normalize line endings before deduplication. All writes are transactional, and cumulative counters distinguish inserted, updated, and duplicate documents.

## Verification boundary

Tests use real `node:sqlite` against temporary files or `:memory:` databases. No network, hosted API, native extension, Exa/Tavily, or SearXNG dependency is involved.

## Implemented API

- `SqliteIndex` / `createSqliteIndex()` — persistent or in-memory index.
- `upsertDocument()` / `upsert()` / `indexDocument()` / `addDocument()` — transactional insert, update, or content-hash duplicate skip.
- `searchLexical()` — FTS5 prefix-AND search over title, heading, and chunk content with BM25 ordering.
- `searchVector()` — Float32 cosine search with dimension checks, zero-vector handling, and `minScore`.
- `getDocument()` / `getChunks()` — stored document/chunk inspection with decoded vectors.
- `stats()` — current document/chunk/vector counts plus cumulative insert, update, duplicate, chunk, vector, and byte counters.
- `SqliteLexicalBackend` / `SqliteSemanticBackend` — direct adapters for `src/retrieval/types.ts`; the semantic adapter accepts an `embedQuery(query, signal)` callback.

## Storage and incremental behavior

Documents store normalized content, SHA-256 hash, URL, title, citations JSON, metadata JSON, and timestamps. Chunks store ordinal, heading, locator, original content, metadata JSON, optional Float32 BLOB plus JSON vector, and the matching FTS5 rowid. URL updates retain the existing document id, delete stale FTS rows, and replace chunks atomically. Identical normalized content is skipped even when line endings or URLs differ.

## Verification

Commands run from the repository root on 2026-11-30:

```bash
npm run build
node --test tests/index.test.mjs
npm run typecheck
```

Results: all exited 0; index tests reported `tests 12`, `pass 12`, `fail 0`, `skipped 0`. Coverage includes empty databases, English and Chinese FTS5, incremental updates, stale-term removal, cross-URL hash deduplication, Float32 BLOB/JSON storage, cosine ranking and filtering, dimension mismatches, persistence across reopen, validation failures, and direct `HybridRetriever` integration.
