# Public leaderboard rules

Regenerate the static page from `benchmark/v0.3/runs/*.json`:

```bash
node scripts/render-leaderboard.mjs
node scripts/render-leaderboard.mjs --self-test
```

The generator writes `data.json` and `index.html` in this directory. It uses only Node standard-library modules and embeds all CSS, so the page has no external assets.

The leaderboard compares evidence retrieval quality, not marketing claims.

## Eligibility

A submission must include:

- benchmark manifest SHA-256;
- split name (`dev` or `public-test`);
- base/enhanced mode and config SHA-256;
- repeat count and UTC run window;
- Recall@K, MRR@10, nDCG@10;
- p50/p95 latency;
- citation precision/coverage when applicable;
- provider failure rate and UNVER count;
- raw run JSON produced by `scripts/benchmark-v3.mjs`.

## Ranking

Primary sort: `nDCG@10` on `public-test`.

Tie-breakers:

1. Recall@10;
2. lower p95 latency;
3. lower provider failure rate;
4. lower UNVER rate.

## Fairness

- No qrel-derived provider roots/domains in the default track.
- No silent qrels edits; hash mismatch invalidates a submission.
- Live runs use at least three repetitions; best-only runs are rejected.
- Oracle configurations are listed separately and never ranked with default fixed-config runs.
- Unsupported claim rate is only ranked on answer-generation tracks; retrieval-only submissions report `not_applicable`.
