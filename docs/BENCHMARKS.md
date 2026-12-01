# Benchmark snapshot

This snapshot is generated from the deterministic offline fixture run in `benchmark/v0.3/runs/offline-smoke.json`. It verifies the benchmark pipeline and relative behavior; it is not a claim about live-web quality.

| Metric | Base | Enhanced |
|---|---:|---:|
| Cases | 8 | 8 |
| Recall@10 | 1.000 | 1.000 |
| MRR@10 | 1.000 | 1.000 |
| nDCG@10 | 1.000 | 1.000 |
| p50 latency | 3 ms | 2 ms |
| p95 latency | 11 ms | 6 ms |
| Citation precision | 0.667 | 1.000 |
| Citation coverage | 0.500 | 0.500 |
| Provider failure rate | 0.000 | 0.000 |
| Timeout rate | 0.000 | 0.000 |
| Zero-result rate | 0.000 | 0.000 |

## Reproduce

```bash
node scripts/benchmark-v3.mjs --self-test
node scripts/benchmark-v3.mjs --track offline --mode both --limit 8
node scripts/benchmark-v3.mjs --track offline --mode both --ablation matrix
```

## Interpretation

- Both modes pass all eight offline anchor cases.
- Enhanced mode improves citation precision and reduces fixture latency.
- Citation coverage remains 0.5 because some providers intentionally return metadata-only evidence without content quotations.
- Claim metrics are `not_applicable` for retrieval-only runs.
- A full live 138-case run has not been completed; live results must report upstream failures and `UNVER` explicitly.
