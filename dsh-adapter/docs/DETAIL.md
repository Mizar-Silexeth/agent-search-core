# Agent Search Core DSH adapter

This bundle registers `agent-search-core` as a DSH `ctx.web` search provider.

## Configuration

- `limit`: default result limit, default `8`.
- `maxChars`: global character budget, default `12000`.
- `corePath`: optional filesystem path to `dist/src/index.js`; defaults to the sibling core build.

The adapter has no runtime package dependencies. It loads the core build lazily and isolates optional provider construction failures.
