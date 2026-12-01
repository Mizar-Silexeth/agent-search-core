# Knowledge provider prior-art and license gate

## Scope

Local-only full-text search over explicitly configured roots containing Markdown, JSON, and plain-text files. The provider chunks Markdown by headings, returns file/line/heading locators with verbatim citations, refuses symlink escapes, and uses Node's built-in SQLite FTS5 when available with an in-memory inverted-index fallback.

Review date: 2026-11-30 (UTC). No third-party runtime dependency is used and no candidate source code is copied into this project.

## Candidates inspected

### 1. Node.js `node:sqlite`

- Repository / official API: https://github.com/nodejs/node and https://nodejs.org/api/sqlite.html
- License: Node.js is MIT. The local runtime is Node `v24.20.0`; the inspected official documentation page identified `lib/sqlite.js` as the source file.
- Maintenance: official Node 24.x runtime and documentation; local probe on 2026-11-30 successfully opened `:memory:` and reported SQLite `3.53.4`.
- Exact API inspected: `DatabaseSync` (`Database` in newer docs), `database.exec(sql)`, `database.prepare(sql)`, and `Statement.all()`. The documented example opens an in-memory database, executes DDL with `exec()`, inserts with a prepared statement, and reads with `all()`.
- Decision: **depend** on the Node standard library only. It satisfies the project's preference for built-in SQLite without adding an npm package.
- Risks: `node:sqlite` is version-dependent and a platform may omit FTS5. The provider probes FTS5 at runtime and falls back to its own inverted index; explicit `engine: "sqlite"` reports an error instead of silently changing engines.

### 2. SQLite FTS5

- Official API: https://sqlite.org/fts5.html
- License: SQLite is public-domain software; no SQLite source is copied or vendored. It is accessed only through Node's built-in module.
- Maintenance: official SQLite documentation; local runtime probe on 2026-11-30 reported SQLite `3.53.4` and `fts5=yes`.
- Exact API inspected: `CREATE VIRTUAL TABLE ... USING fts5(...)`, the `MATCH` operator, `bm25()` auxiliary function, `snippet()` auxiliary function, and the `unicode61` tokenizer.
- Decision: **depend** through `node:sqlite` when available. Use `bm25()` for ranking; compute citations directly from the original normalized source so quotes remain verbatim rather than relying on FTS5 snippet markers.
- Risks: FTS5 `unicode61` treats contiguous CJK text as one token, so plain Chinese substring queries can miss. The provider inserts spacing around CJK characters in the indexed copy only; citations and returned content remain the original text. FTS5 availability is not assumed.

### 3. MiniSearch

- Repository: https://github.com/lucaong/minisearch
- License: MIT, verified from the repository page and `package.json` (`"license": "MIT"`).
- Maintenance: package version `7.2.0`; the public commit feed showed release `v7.2.0` at `2025-09-16T12:42:13Z`. Current commit recency beyond that feed is **UNVER** because the unauthenticated GitHub API returned HTTP 403.
- Size/dependencies: small single-purpose TypeScript implementation; no runtime dependency is declared in the inspected `package.json`.
- Exact source inspected: `src/MiniSearch.ts`, especially `add(document)` and `search(query, searchOptions)`. `add()` tokenizes configured fields and updates the inverted index; `search()` executes the query, applies filters, and sorts by score.
- Decision: **reimplement** a smaller special-purpose inverted index. The provider needs only prefix AND matching, BM25-like ranking, deterministic local files, and no serialization/fuzzy-search API; importing MiniSearch would add a dependency and behavior outside this line's scope.
- Risks: a hand-written index may diverge from a mature engine on fuzzy, phrase, or field-boost semantics. This provider intentionally supports a narrow deterministic contract: Unicode tokenization, CJK character tokens, prefix matching, AND semantics, and BM25-style ranking. Fixture tests compare the required anchor behavior on both engines.

## Implementation decision

Use zero third-party packages. Scan only canonical configured roots, skip symbolic links, re-check canonical file containment before opening, cap file count/bytes, and normalize line endings before chunking. Build either an in-memory FTS5 table or an in-memory inverted index per search. Return stable IDs through the shared `stableId(provider, locator)` helper and citations as exact slices of normalized source text.

## Verification boundary

Automated tests use temporary local fixtures only. No live external API, Exa/Tavily service, SearXNG instance, network credentials, or hosted index is required. Live compatibility is therefore not applicable; local runtime verification is recorded below.

## Verification

Commands run from the `agent-search-core` repository root on 2026-11-30:

- `npm run build` — exit 0.
- `node --test tests/providers/knowledge.test.mjs` — exit 0; `tests 12`, `pass 12`, `fail 0`, `skipped 0`.
- `npm run typecheck` — exit 0.

The test output includes the required `## Rollback` fixture anchor, forced memory-index fallback, JSON/text/malformed-input boundaries, CJK and diacritic matching, symlink escape rejection, abort behavior, size limits, citation offsets, stable IDs, fenced-code heading handling, and long-section chunk locators.
