# Arxiv provider prior-art and license gate

Date checked: 2026-11-30 UTC.

## Candidates

### 1. Official arXiv API

- URL: https://info.arxiv.org/help/api/user-manual.html
- Endpoint: `GET https://export.arxiv.org/api/query`
- License: API/site license **UNVER**; no upstream source code is copied or bundled.
- Maintenance: Official endpoint was queried successfully on 2026-11-30; the anchor query returned arXiv `2107.07567`.
- Exact interface inspected:
  - `search_query`, `id_list`, `start`, `max_results`, `sortBy`, `sortOrder` query parameters.
  - Atom 1.0 response with `<entry>`, `<id>`, `<title>`, `<summary>`, `<published>`, `<updated>`, `<author><name>`, `<category term>`, and `<link rel/type/title>`.
- Decision: **reimplement** a narrow TypeScript client and Atom parser using Node standard library APIs.
- Risks: Public endpoint can rate-limit or return Atom-formatted errors; XML must be parsed defensively; live behavior can change without a versioned API contract.

### 2. `lukasschwab/arxiv.py`

- Repository: https://github.com/lukasschwab/arxiv.py
- Version inspected: 4.1.0 (PyPI upload 2026-11-13).
- License: MIT, verified in `pyproject.toml` and `LICENSE.txt`.
- Exact source inspected:
  - `arxiv/_feed.py::parse`, `_build_result`, `_parse_datetime` — namespace-aware Atom parsing and date normalization.
  - `arxiv/__init__.py::Client.results`, `Client._format_url`, `Client._parse_feed`.
  - `arxiv/__init__.py::Client.__init__` — default `delay_seconds=3.0`, with an explicit warning about API terms.
- Decision: **adapt design only**; no Python code copied. The TypeScript provider adopts conservative 3-second spacing, versionless stable IDs, and explicit malformed-feed handling.
- Risks: Python/lxml dependency is unsuitable for this zero-dependency TypeScript package; upstream retry policy is not copied because it can multiply requests during throttling.

### 3. `kurtmckee/feedparser`

- Repository: https://github.com/kurtmckee/feedparser
- Version inspected: 6.0.14 (PyPI upload 2026-07-30).
- License: BSD-2-Clause, verified in `LICENSE` and PyPI metadata.
- Exact source inspected: `feedparser/api.py::parse` and its `bozo` / `bozo_exception` error path.
- Decision: **reimplement** the small strict Atom subset needed here; do not depend on the Python package.
- Risks: Full feed parsing, encoding recovery, and HTML sanitization are broader than this provider needs and would add a large dependency surface.

### 4. `isaacs/sax-js` (rejected dependency)

- Repository: https://github.com/isaacs/sax-js
- Version inspected: 1.6.1.
- License: BlueOak-1.0.0, verified in `package.json` and npm metadata.
- Exact source inspected: `lib/sax.js::SAXParser` and `sax.parser`.
- Decision: **reject** as a dependency because BlueOak-1.0.0 is outside the project's MIT/Apache-2.0/BSD allowlist. No code copied.
- Risks: A permissive-looking XML parser still fails this repository's explicit license gate.

## Implementation decision

- Runtime dependencies: **none**.
- HTTP: Node `fetch`, explicit timeout, `AbortSignal`, streaming byte cap.
- Parsing: small local XML tokenizer/tree builder limited to Atom needs; rejects DTDs, malformed nesting, and excessive depth.
- Rate limiting: per-provider serialized scheduler with a default 3000 ms interval; configurable downward only for deterministic local tests.
- IDs: `stableId('arxiv', versionlessArxivId)` so a new paper version does not create a new evidence identity.
- Citations: only emitted when `includeContent` is requested and the source abstract is present; the quote is the normalized abstract itself.

## Live verification

- Status: **PASS** for endpoint/schema discovery only; automated tests remain fully local.
- Command shape: `curl --get https://export.arxiv.org/api/query --data-urlencode 'search_query=all:"Beyond Goldfish Memory"' --data-urlencode 'start=0' --data-urlencode 'max_results=1'`
- Observed: one entry with ID `http://arxiv.org/abs/2107.07567v1`, title `Beyond Goldfish Memory: Long-Term Open-Domain Conversation`, authors Jing Xu, Arthur Szlam, Jason Weston, categories `cs.CL` and `cs.AI`, and both abs/pdf links.
- Provider live retry through the built TypeScript provider: **FAIL** in the current runtime. With `timeoutMs: 60000`, the query returned after 5010 ms with `arxiv_network_error: arXiv request failed: fetch failed`; it did **not** hit the 60-second timeout. This is reported as an environment/network failure, not a parsing or fixture failure.

## Acceptance evidence

Verified on 2026-11-30 UTC from the repository root:

- `npm run build` — exit 0.
- `node --test tests/providers/arxiv.test.mjs` — exit 0; 11 tests passed, 0 failed.
- `npm run typecheck` — exit 0.

The test suite uses only local mock HTTP servers and deterministic Atom fixtures. It covers the `2107.07567` anchor, empty feeds, pre-abort, timeout, HTTP 503, malformed XML, response-size limits, namespace/CDATA/entity boundaries, old-style identifiers, DTD rejection, request spacing, and cancellation while queued.
