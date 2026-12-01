# agent-search-core

Local-first, evidence-backed search core for AI agents.

`agent-search-core` is not a SearXNG fork and not an Exa/Tavily client. The core is self-built or MIT-licensed. SearXNG may be added later as an optional adapter, never as the only backend.

[![Release](https://img.shields.io/github/v/release/Mizar-Silexeth/agent-search-core)](https://github.com/Mizar-Silexeth/agent-search-core/releases)
[![Tests](https://github.com/Mizar-Silexeth/agent-search-core/actions/workflows/test.yml/badge.svg)](https://github.com/Mizar-Silexeth/agent-search-core/actions)

## What it provides

- one provider contract for eight vertical search lines;
- independent crawler, SQLite URL frontier, FTS5 index, and optional vector index;
- deterministic and optional local-LLM query planning;
- BM25 + cosine hybrid retrieval and optional local cross-encoder reranking;
- multi-round research loop with coverage and stop conditions;
- claim-level citation support assessment;
- CLI, MCP stdio server, and DSH bundle adapter;
- isolated provider failures with structured diagnostics;
- canonical URL deduplication and evidence validation;
- provider-aware fusion instead of comparing incompatible raw scores;
- global result, character, item, diagnostic, and deadline budgets;
- verbatim citations with locators and offset validation;
- zero runtime dependencies.

## Providers

| Provider | Directory | Primary source |
|---|---|---|
| GitHub | `src/providers/github/` | GitHub REST API |
| npm | `src/providers/npm/` | npm Registry |
| Arxiv | `src/providers/arxiv/` | Arxiv Atom API |
| Official docs | `src/providers/docs/` | Operator-configured roots and sitemaps |
| Security advisories | `src/providers/security/` | CISA KEV + NVD |
| RSS news | `src/providers/news/` | Operator-configured RSS/Atom feeds |
| User sites | `src/providers/site/` | Allowlisted domains and sitemaps |
| Local knowledge | `src/providers/knowledge/` | Local Markdown/JSON/text, SQLite FTS5 or memory index |

## Quick start

```bash
npm install --ignore-scripts
npm run build
npm test
npm run typecheck
```

## Example

```ts
import { SearchOrchestrator } from './dist/src/index.js'
import { createGithubProvider } from './dist/src/providers/github/index.js'
import { createKnowledgeProvider } from './dist/src/providers/knowledge/index.js'

const orchestrator = new SearchOrchestrator([
  createGithubProvider({ token: process.env.GITHUB_TOKEN }),
  createKnowledgeProvider({ roots: ['./notes'] }),
])

const response = await orchestrator.search(
  { text: 'sqlite-vec', kinds: ['github', 'knowledge'], limit: 8 },
  { signal: new AbortController().signal, now: new Date(), requestId: 'demo', config: {} },
)

console.log(response.items)
```

## CLI

```bash
node dist/src/cli.js --help
node dist/src/cli.js search "sqlite-vec" --provider github --limit 5
node dist/src/cli.js crawl https://example.com --max-pages 20
node dist/src/cli.js eval --qrels eval/qrels.json
node dist/src/cli.js serve --port 8787
```

## MCP

The stdio MCP server exposes:

- `search`
- `fetch`
- `research`
- `crawl_status`

```bash
node dist/src/mcp/server.js
```

It uses newline-delimited JSON-RPC and has no runtime dependencies.

## DSH

The standalone Host bundle lives in [`dsh-adapter/`](dsh-adapter/) and registers the core as a DSH web search provider. Install it as a local bundle after reviewing its manifest and patch.

## Evaluation

- `npm run eval`: deterministic offline provider smoke, 8/8.
- `node scripts/eval-v2.mjs --self-test`: metric self-check.
- `eval/qrels.json`: 138 labeled cases across eight providers.
- `eval/qrels/history-queries.json`: 150 real historical queries with sanitized provenance.
- Historical top results are candidates only; they are not promoted to relevance labels.
- Live mode reports `UNVER` for missing configuration or upstream failure instead of hiding it as an algorithm failure.

## Evidence rules

- `author` is only emitted when the upstream explicitly identifies an author.
- Invalid or partial dates are omitted rather than normalized into fabricated dates.
- `content` always has at least one valid citation.
- Offset citations must satisfy `content.slice(start, end) === quote`.
- Local knowledge paths are redacted by default.

## Security model

- Network providers use bounded timeouts and response sizes.
- `site` never lets query filters expand the operator allowlist.
- Private, loopback, link-local, multicast, and cloud-metadata addresses are blocked by default.
- Localhost HTTP is available only through an explicit test/operator option.
- `knowledge` roots come from trusted factory configuration, not request configuration.

## Documentation

- [Architecture and contracts](docs/01-架构与契约.md)
- [v0.2 architecture](docs/02-v2架构与契约.md)
- [Prior-art and license decisions](docs/research/prior-art.md)
- [Project state](docs/state/STATE.md)
- [Provider research and verification](docs/research/providers/)
- [Qrels and evaluation](docs/research/qrels.md)

## License

MIT.
