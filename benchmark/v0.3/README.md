# agent-search-core public benchmark v0.3

This directory contains the frozen, publicly reproducible benchmark for `agent-search-core`.

## Quick start

```bash
npm run build
node scripts/benchmark-v3.mjs --self-test
node scripts/benchmark-v3.mjs --track offline --mode both
```

Expected offline result: eight provider contract anchors pass for both base and enhanced.

## Tracks

| Track | Purpose | Network |
|---|---|---|
| `offline` | Deterministic provider contract fixtures | Local mock HTTP server only |
| `live` | Real provider quality against 138 qrels | Public provider APIs |
| `demo` | Aggregate privacy-preserving demo JSONL metrics | None |
| `replay` | Recompute metrics from a saved run | None |

## Dataset

- `qrels.json`: 138 cases, 130 domain-level historical qrels and 8 provider test anchors.
- `splits.json`: 100 development cases and 38 frozen public-test cases.
- Historical top results are not relevance labels; candidates are unscored.
- `manifest.json` pins qrels and split SHA-256 hashes.

## Commands

```bash
# Offline contract benchmark
node scripts/benchmark-v3.mjs --track offline --mode both --out runs/offline.json

# Live A/B with three repetitions
node scripts/benchmark-v3.mjs --track live --mode both --repeat 3 \
  --split public-test --out runs/live-ab.json

# One ablation
node scripts/benchmark-v3.mjs --track live --ablation 03-rrf \
  --split dev --out runs/a3-rrf.json

# Full A0-A9 matrix; A6-A9 are reported UNVER until integrated
node scripts/benchmark-v3.mjs --track live --ablation matrix \
  --split dev --repeat 3 --out runs/ablations.json

# Replay an eval-v2 or benchmark-v3 run
node scripts/benchmark-v3.mjs --track offline --replay runs/live-ab.json

# Demo JSONL aggregation
node scripts/benchmark-v3.mjs --track demo \
  --input runs/demo-metrics.jsonl --out runs/demo-24h.json
```

## Metrics

- Recall@K, MRR@K, nDCG@K
- latency p50/p95/p99
- citation precision and coverage
- unsupported claim rate and uncited claim rate (`null` for retrieval-only runs)
- provider failure rate, timeout rate, zero-result rate
- variant success/error rate

## Exit codes

| Code | Meaning |
|---:|---|
| 0 | Completed |
| 1 | Quality regression against `--baseline` |
| 2 | Infrastructure failure or `--max-unver-rate` exceeded |
| 3 | Manifest/schema/config mismatch |

## Reproducibility rules

- Do not edit `qrels.json` or `splits.json` in place; publish a new dataset version and manifest.
- Report dataset hash, config hash, split, repeat count, UTC window and cache policy with every result.
- `UNVER` is not `FAIL`; infrastructure and missing configuration are reported separately.
- Oracle configurations must use `--config` and must never be mixed into the default leaderboard.
