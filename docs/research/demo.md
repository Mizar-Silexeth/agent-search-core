# v0.3 public demo UI and independent demo server

Implemented for task-27 and extended for task-32. The demo is deliberately self-contained: static HTML/CSS/JavaScript, a Node standard-library HTTP server, and deterministic in-memory evidence fixtures. It does not modify the existing CLI, MCP server, provider runtime, package manifest, or shared contracts.

## Design direction

The interface is an **editorial evidence desk**: warm paper, dark ink, vermilion accents, serif display typography, monospace metadata, hard borders, and offset shadows. The visual hierarchy is intentionally closer to a printed research ledger than a generic dashboard.

The page has four primary jobs:

1. ask a search, research, or grounded-answer question;
2. inspect answers sentence by sentence with linked citation markers and claim-support labels;
3. inspect evidence cards with source links, relevance, exact quotes, and citation offsets;
4. see the diagnostics and research trace that explain the result.

## Files

- `demo/index.html` — semantic page shell, native form controls, landmarks, skip link, live status, and no inline script/style.
- `demo/styles.css` — responsive editorial design, visible focus states, reduced-motion support, and accessible color contrast.
- `demo/app.js` — dependency-free client for search/research/answer requests, cancellation, shareable URL state, grounded-answer sentences, linked citations, claim support, evidence cards, copy actions, research rounds, and diagnostics.
- `src/demo-server.ts` — independent static server and JSON API built on `node:http`.
- `tests/demo.test.mjs` — local HTTP tests for assets, API behavior, accessibility markers, security headers, validation, and size limits.
- `docs/research/demo.md` — this report.

## Architecture

```text
browser
  → GET / | /styles.css | /app.js
  → POST /api/search
  → POST /api/research
  → POST /api/answer
       ↓
demo-server.ts
  → SearchOrchestrator + DemoFixtureProvider
  → ResearchLoop + DeterministicQueryPlanner + orchestrator retriever
  → answerQuestion(orchestrator evidence)
       ↓
deterministic in-memory SearchEvidence fixtures
```

The fixture provider implements the frozen `SearchProvider` contract. Evidence records carry stable IDs, source URLs, snippets, content, scores, verbatim citations with offsets, and metadata explicitly marked `fixture: true` and `liveNetwork: false`.

The research adapter uses the real `ResearchLoop`. When the UI does not select a source kind, the demo planner receives all supported kinds rather than inferring a single kind from words such as “local”; this keeps the public research demo representative of the full core.

## HTTP API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` | Static demo page |
| `GET` | `/styles.css` | Local stylesheet |
| `GET` | `/app.js` | Local client script |
| `GET` | `/api/health` | Service/version/mode health payload |
| `GET` | `/api/metrics` | Bounded latency, citation, provider, and answer signals |
| `POST` | `/api/search` | Deterministic search response |
| `POST` | `/api/research` | Multi-round research response |
| `POST` | `/api/answer` | Grounded answer, citations, claim support, and the underlying search ledger |

Search, research, and answer accept:

```json
{
  "query": "local-first evidence",
  "limit": 6,
  "kinds": ["docs", "github"]
}
```

`kinds` is optional. Query text is limited to 500 characters, `limit` to 1–20, and JSON request bodies to 16 KiB. The answer endpoint additionally accepts `maxSources` (1–20), `maxSentences` (1–12), and `maxChars` (100–10,000).

## Answer integration and fallback

`/api/answer` runs the real chain:

```text
SearchQuery → SearchOrchestrator → SearchEvidence[] → answerQuestion() → AnswerResult
```

The response is an `AnswerResult` plus a `search` ledger. The client renders:

- each answer sentence with `[n]` markers linked to the matching evidence card;
- the cited source list with verbatim source quotes;
- claim label, confidence, method, and expandable reasons;
- a visible fallback banner when answer generation fails.

The server catches answer-engine failures and still returns HTTP 200 with an empty answer, an `answer_fallback` warning, and the successful search evidence. This keeps the demo useful when the answer stage is unavailable. A test-only `answerEngine` seam makes that fallback deterministic without contacting an LLM.

The public demo uses the deterministic answer path only. It does not configure an LLM endpoint or API key.

## Prior-art and standards references

No third-party code was copied and no dependency was added.

1. **MDN Content Security Policy** — https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP
   - Decision: **adapt** the official guidance into a response-header policy using only same-origin scripts, styles, and connections.
   - Risk: CSP is defense in depth, not a replacement for safe rendering. The client therefore builds result DOM with `textContent` and validated HTTP(S) URLs rather than injecting HTML strings.
2. **MDN ARIA radio role** — https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/radio_role
   - Decision: **adapt** the accessibility semantics by using native `<input type="radio">` controls inside a `<fieldset>` with a `<legend>`.
   - Risk: custom ARIA widgets would require manual keyboard behavior. Native controls avoid that failure mode.
3. **Node.js HTTP module** — https://nodejs.org/api/http.html
   - Decision: **depend** on the Node standard library API for `createServer`, request streams, response headers, and server timeouts.
   - Risk: the low-level API does not parse bodies or apply security policy automatically, so the demo implements bounded JSON reading, validation, headers, and exact static routes itself.

## Security properties

- Default bind is `127.0.0.1`; non-loopback binding requires an explicit `--host`.
- Strict CSP: `default-src 'self'`, no inline script/style, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, and `frame-ancestors 'none'`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, and `X-Frame-Options: DENY`.
- Exact static asset allowlist; arbitrary filesystem paths and traversal are not served.
- API responses are JSON only; methods, content type, query shape, kind values, limits, and body size are validated.
- No API keys, cookies, trackers, CDN assets, external fonts, or live provider calls.
- Request/header/keep-alive timeouts are configured on the standalone server.

## Accessibility properties

- Semantic `header`, `main`, `aside`, `section`, and `footer` landmarks.
- Skip-to-main link and discernible focus outlines.
- Native labeled radio group, textarea, selects, and buttons.
- `role="status"` with `aria-live="polite"` for request/result updates and `role="alert"` for form errors.
- `aria-busy` on the results workspace during requests.
- Citation copy buttons have explicit accessible names.
- Answer citation markers are links with discernible names; claim labels include text, confidence, and method rather than color alone.
- Claim reasons use native `details`/`summary` controls, and answer failures use an alert banner.
- External source links announce that they open in a new tab.
- Responsive layouts at desktop, tablet, and mobile widths.
- `prefers-reduced-motion` disables non-essential animation.
- Checked contrast ratios include muted text on paper at approximately 4.9:1 and the primary button at approximately 4.5:1.

## Verification

Final verification timestamp: `2026-12-01T21:28:49Z` (UTC).

```text
$ npm run build
> tsc -p tsconfig.json
exit 0

$ node --check demo/app.js
exit 0

$ node --test tests/demo.test.mjs
ℹ tests 15
ℹ pass 15
ℹ fail 0
exit 0

$ npm test
ℹ tests 273
ℹ pass 273
ℹ fail 0
exit 0

$ npm run typecheck
> tsc -p tsconfig.json --noEmit
exit 0
```

### Local HTTP smoke

The compiled server was started directly on a free loopback port and queried with `curl`:

```text
$ node dist/src/demo-server.js --host 127.0.0.1 --port 43220
Evidence Desk demo listening at http://127.0.0.1:43220

$ curl -fsS http://127.0.0.1:43220/api/health
{"ok":true,"service":"agent-search-core-demo","version":"0.3.0","mode":"deterministic-fixture","liveNetwork":false}

$ curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:43220/
200 text/html; charset=utf-8

search:   {"items":3,"first":"agent-search-core repository","citations":1,"diagnostics":["demo_fixture"]}
research: {"rounds":1,"items":6,"coverage":1,"missingTerms":[],"stopReason":"coverage_target"}
answer:   {"strategy":"deterministic","sentences":2,"sources":2,"claims":2,"searchItems":6,"answerHasCitation":true,"diagnostics":["demo_fixture"]}
citation: {"claim":"support","method":"heuristic","sliceMatches":true}
```

The smoke server was stopped after verification. Port `4173` was already occupied on the host, so the smoke run used `43220`; the server correctly failed with `EADDRINUSE` rather than attaching to or replacing the existing service.

## Run locally

```bash
npm run build
node dist/src/demo-server.js --host 127.0.0.1 --port 4173
```

If `4173` is occupied, choose another port. No package script or CLI change is required.

## Residual risks

- The demo uses synthetic fixtures; it proves the UI/API contract, not live provider quality.
- The standalone server has no authentication or rate limiting and is intended for local demonstration, not direct public production exposure.
- The server speaks HTTP only. A production deployment should terminate TLS and add operational controls in front of it.
- The HTML extractor and fixture set are intentionally small; future demo topics can be added without changing the UI contract.

## Public quick-tunnel deployment

A free Cloudflare quick tunnel was started in front of the loopback demo server:

```text
URL: https://compute-integrity-soccer-parks.trycloudflare.com
GET /api/health → 200
POST /api/answer {"query":"verifiable citations","limit":3} → 200
answer: "Verifiable retrieval requires more than a relevant title.[1]"
claims: ["support"]
GET /api/metrics → 200, answer successRate = 1
```

The tunnel is ephemeral and may change after restart. The demo remains synthetic and read-only; it does not contact live providers or expose local files.
