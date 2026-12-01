# v0.2 ablation matrix

## Principle

Every new layer defaults off until a reproducible experiment shows a stable gain. A layer that improves one metric but breaks evidence integrity is rejected.

## Datasets

- `eval/qrels/history-queries.json`: ≥120 real historical queries with provenance.
- `eval/qrels/labeled-set.json`: ≥100 labeled queries with relevant URLs/titles.
- `fixtures/crawler-corpus/`: deterministic crawl/index corpus.
- `fixtures/claims.json`: claim/evidence pairs with support/refute/neutral labels.

## Metrics

| Metric | Meaning |
|---|---|
| Recall@5/10 | Relevant evidence retrieved |
| MRR@10 | First relevant rank |
| nDCG@10 | Graded ranking quality |
| Citation accuracy | Quote/offset/locator verifies |
| Unsupported claim rate | Confident claim without valid evidence |
| p50/p95 latency | Agent responsiveness |
| Output chars/tokens | Context cost |
| Partial-result rate | Useful output under upstream failure |

## Experiments

| ID | Configuration | Question |
|---|---|---|
| A0 | v0.1 providers + RRF | baseline |
| A1 | A0 + deterministic planner | does query planning help? |
| A2 | A1 + LLM planner | does local LLM planning add gain? |
| A3 | A2 + lexical index | does independent index help vertical queries? |
| A4 | A3 + semantic retrieval | do embeddings improve recall? |
| A5 | A4 + cross-encoder rerank | does rerank improve top-k? |
| A6 | A5 + multi-round research | does iteration improve evidence coverage? |
| A7 | A6 + claim citation | are final claims better supported? |

## Decision rule

- Keep a layer only if it improves the primary metric on the labeled set and does not regress citation accuracy.
- Latency increase >20% requires an explicit quality tradeoff record.
- Any fabricated citation/date/author is an automatic reject.
- Live upstream failures are UNVER, not negative algorithm evidence.
