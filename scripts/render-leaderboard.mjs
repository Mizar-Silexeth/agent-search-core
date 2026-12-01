#!/usr/bin/env node
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

function argValue(argv, name, fallback = undefined) {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatMetric(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '—'
}

function formatPercent(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—'
}

function formatMs(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)} ms` : '—'
}

function entryOrder(key) {
  if (key === 'base') return 0
  if (key === 'enhanced') return 1
  return 2
}

function normalizeEntry(key, value) {
  const at10 = value.retrieval?.['@10'] ?? {}
  return {
    key,
    total: value.total ?? null,
    pass: value.pass ?? null,
    fail: value.fail ?? null,
    unver: value.unver ?? null,
    recall10: at10.recall ?? null,
    mrr10: at10.mrr ?? null,
    ndcg10: at10.ndcg ?? null,
    latency: {
      p50Ms: value.latency?.p50Ms ?? null,
      p95Ms: value.latency?.p95Ms ?? null,
      p99Ms: value.latency?.p99Ms ?? null,
    },
    citation: {
      precision: value.citation?.precision ?? null,
      coverage: value.citation?.coverage ?? null,
      total: value.citation?.total ?? null,
      valid: value.citation?.valid ?? null,
    },
    claims: {
      unsupportedRate: value.claims?.unsupportedRate ?? null,
      uncitedRate: value.claims?.uncitedRate ?? null,
    },
    reliability: {
      providerFailureRate: value.reliability?.providerFailureRate ?? null,
      timeoutRate: value.reliability?.timeoutRate ?? null,
      zeroResultRate: value.reliability?.zeroResultRate ?? null,
    },
    stability: {
      variantSuccessRate: value.stability?.variantSuccessRate ?? null,
      variantErrorRate: value.stability?.variantErrorRate ?? null,
    },
  }
}

function normalizeDemo(summary) {
  return {
    requests: summary.total ?? null,
    authFailureRate: summary.authFailureRate ?? null,
    rateLimitRate: summary.rateLimitRate ?? null,
    serverErrorRate: summary.serverErrorRate ?? null,
    latency: {
      p50Ms: summary.latency?.p50Ms ?? null,
      p95Ms: summary.latency?.p95Ms ?? null,
      p99Ms: summary.latency?.p99Ms ?? null,
    },
    citation: {
      precision: summary.citation?.precision ?? null,
      coverage: summary.citation?.coverage ?? null,
    },
    claims: {
      unsupportedRate: summary.claims?.unsupportedRate ?? null,
      uncitedRate: summary.claims?.uncitedRate ?? null,
    },
    reliability: {
      providerFailureRate: summary.reliability?.providerFailureRate ?? null,
    },
  }
}

export function buildLeaderboardData(runFiles) {
  const runs = runFiles.map(({ file, document }) => {
    const entries = Object.entries(document.summary ?? {})
      .filter(([, value]) => value !== null && typeof value === 'object' && value.retrieval !== undefined)
      .map(([key, value]) => normalizeEntry(key, value))
      .sort((left, right) => entryOrder(left.key) - entryOrder(right.key) || left.key.localeCompare(right.key))
    const isDemo = document.track === 'demo' || (entries.length === 0 && document.summary?.latency !== undefined)
    return {
      file,
      runId: document.runId ?? file,
      track: document.track ?? 'unknown',
      generatedAt: document.generatedAt ?? null,
      datasetSha256: document.dataset?.sha256 ?? null,
      options: document.options ?? {},
      entries,
      ...(isDemo ? { demo: normalizeDemo(document.summary ?? {}) } : {}),
    }
  }).sort((left, right) => left.file.localeCompare(right.file))
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    runCount: runs.length,
    runs,
  }
}

function renderEntryRows(data) {
  return data.runs.flatMap(run => run.entries.map(entry => `
      <tr>
        <td><code>${escapeHtml(run.file)}</code><br><span class="muted">${escapeHtml(run.track)} · ${escapeHtml(run.runId)}</span></td>
        <td><span class="badge ${entry.key === 'enhanced' ? 'badge-enhanced' : 'badge-base'}">${escapeHtml(entry.key)}</span></td>
        <td>${entry.pass ?? '—'} / ${entry.fail ?? '—'} / ${entry.unver ?? '—'}</td>
        <td>${formatMetric(entry.recall10)}</td>
        <td>${formatMetric(entry.mrr10)}</td>
        <td><strong>${formatMetric(entry.ndcg10)}</strong></td>
        <td>${formatMs(entry.latency.p50Ms)}</td>
        <td>${formatMs(entry.latency.p95Ms)}</td>
        <td>${formatMs(entry.latency.p99Ms)}</td>
        <td>${formatPercent(entry.citation.precision)} / ${formatPercent(entry.citation.coverage)}</td>
        <td>${formatPercent(entry.reliability.providerFailureRate)}</td>
        <td>${formatPercent(entry.reliability.timeoutRate)}</td>
        <td>${formatPercent(entry.reliability.zeroResultRate)}</td>
      </tr>`)).join('')
}

function renderDemoCards(data) {
  const runs = data.runs.filter(run => run.demo !== undefined)
  if (runs.length === 0) return ''
  return `
  <section>
    <h2>Online demo windows</h2>
    <div class="cards">
      ${runs.map(run => `
        <article class="card">
          <h3>${escapeHtml(run.file)}</h3>
          <p class="muted">${escapeHtml(run.runId)}</p>
          <dl>
            <dt>Requests</dt><dd>${run.demo.requests ?? '—'}</dd>
            <dt>p50 / p95 / p99</dt><dd>${formatMs(run.demo.latency.p50Ms)} / ${formatMs(run.demo.latency.p95Ms)} / ${formatMs(run.demo.latency.p99Ms)}</dd>
            <dt>401 / 429 / 5xx</dt><dd>${formatPercent(run.demo.authFailureRate)} / ${formatPercent(run.demo.rateLimitRate)} / ${formatPercent(run.demo.serverErrorRate)}</dd>
            <dt>Citation precision / coverage</dt><dd>${formatPercent(run.demo.citation.precision)} / ${formatPercent(run.demo.citation.coverage)}</dd>
            <dt>Unsupported / uncited claims</dt><dd>${formatPercent(run.demo.claims.unsupportedRate)} / ${formatPercent(run.demo.claims.uncitedRate)}</dd>
            <dt>Provider failure</dt><dd>${formatPercent(run.demo.reliability.providerFailureRate)}</dd>
          </dl>
        </article>`).join('')}
    </div>
  </section>`
}

export function renderHtml(data) {
  const datasetHashes = [...new Set(data.runs.map(run => run.datasetSha256).filter(Boolean))]
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>agent-search-core benchmark leaderboard</title>
  <style>
    :root { color-scheme: light dark; --bg:#0b1020; --panel:#151c31; --text:#e8edf7; --muted:#9aa7bd; --line:#2a3550; --accent:#7dd3fc; --good:#86efac; --warn:#fde68a; }
    * { box-sizing:border-box; }
    body { margin:0; background:var(--bg); color:var(--text); font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
    main { max-width:1500px; margin:0 auto; padding:32px 20px 64px; }
    h1 { margin:0 0 8px; font-size:30px; letter-spacing:-0.02em; }
    h2 { margin:32px 0 12px; font-size:20px; }
    h3 { margin:0 0 4px; font-size:16px; }
    p { margin:6px 0; }
    .muted { color:var(--muted); font-size:12px; }
    .summary { display:flex; flex-wrap:wrap; gap:12px; margin:20px 0; }
    .pill { border:1px solid var(--line); background:var(--panel); border-radius:999px; padding:7px 12px; }
    .table-wrap { overflow:auto; border:1px solid var(--line); border-radius:12px; }
    table { width:100%; border-collapse:collapse; min-width:1180px; }
    th,td { padding:10px 12px; border-bottom:1px solid var(--line); text-align:right; vertical-align:top; white-space:nowrap; }
    th:first-child,td:first-child,th:nth-child(2),td:nth-child(2) { text-align:left; }
    th { position:sticky; top:0; background:#101727; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:0.04em; }
    tr:last-child td { border-bottom:0; }
    code { font-size:12px; }
    .badge { display:inline-block; border-radius:999px; padding:2px 9px; font-size:12px; font-weight:650; }
    .badge-base { background:#1e293b; color:#cbd5e1; }
    .badge-enhanced { background:#164e63; color:#a5f3fc; }
    .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:14px; }
    .card { border:1px solid var(--line); background:var(--panel); border-radius:12px; padding:16px; }
    dl { display:grid; grid-template-columns:1fr auto; gap:6px 14px; margin:14px 0 0; }
    dt { color:var(--muted); }
    dd { margin:0; text-align:right; }
    a { color:var(--accent); }
    footer { margin-top:32px; color:var(--muted); font-size:12px; }
    @media (prefers-color-scheme: light) {
      :root { --bg:#f6f8fc; --panel:#fff; --text:#172033; --muted:#5b6b82; --line:#d9e1ee; --accent:#0369a1; }
      th { background:#eef2f8; }
      .badge-base { background:#e2e8f0; color:#334155; }
      .badge-enhanced { background:#cffafe; color:#155e75; }
    }
  </style>
</head>
<body>
<main>
  <h1>agent-search-core benchmark leaderboard</h1>
  <p class="muted">Generated ${escapeHtml(data.generatedAt)} · ${data.runCount} run(s) · metrics at K=10</p>
  <div class="summary">
    <span class="pill">Dataset hashes: ${datasetHashes.length === 0 ? '—' : datasetHashes.map(hash => `<code>${escapeHtml(hash.slice(0, 12))}</code>`).join(', ')}</span>
    <span class="pill"><a href="data.json">data.json</a></span>
  </div>
  <section>
    <h2>Retrieval runs</h2>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Run</th><th>Mode</th><th>P / F / U</th><th>Recall@10</th><th>MRR@10</th><th>nDCG@10</th>
          <th>p50</th><th>p95</th><th>p99</th><th>Citation P / C</th><th>Provider fail</th><th>Timeout</th><th>Zero result</th>
        </tr></thead>
        <tbody>${renderEntryRows(data) || '<tr><td colspan="13">No retrieval runs found.</td></tr>'}</tbody>
      </table>
    </div>
  </section>
  ${renderDemoCards(data)}
  <footer>Ranking rule: nDCG@10, then Recall@10, lower p95, lower provider failure, lower UNVER. Static output; no external assets.</footer>
</main>
</body>
</html>`
}

export function runSelfTest() {
  const summary = {
    base: {
      total: 2, pass: 1, fail: 1, unver: 0,
      retrieval: { '@10': { evaluated: 2, recall: 0.5, mrr: 0.5, ndcg: 0.4 } },
      latency: { p50Ms: 10, p95Ms: 20, p99Ms: 30 },
      citation: { precision: 0.8, coverage: 0.5, total: 5, valid: 4 },
      claims: { unsupportedRate: null, uncitedRate: null },
      reliability: { providerFailureRate: 0.1, timeoutRate: 0.2, zeroResultRate: 0.3 },
      stability: { variantSuccessRate: 1, variantErrorRate: 0 },
    },
    enhanced: {
      total: 2, pass: 2, fail: 0, unver: 0,
      retrieval: { '@10': { evaluated: 2, recall: 0.75, mrr: 0.75, ndcg: 0.7 } },
      latency: { p50Ms: 12, p95Ms: 24, p99Ms: 36 },
      citation: { precision: 0.9, coverage: 0.75, total: 5, valid: 4 },
      claims: { unsupportedRate: null, uncitedRate: null },
      reliability: { providerFailureRate: 0, timeoutRate: 0, zeroResultRate: 0 },
      stability: { variantSuccessRate: 1, variantErrorRate: 0 },
    },
  }
  const data = buildLeaderboardData([{ file: 'self-test.json', document: { runId: '<script>alert(1)</script>', track: 'offline', dataset: { sha256: 'abc123' }, options: { mode: 'both' }, summary } }])
  if (data.runCount !== 1 || data.runs[0].entries.length !== 2) throw new Error('leaderboard self-test failed: data shape')
  const html = renderHtml(data)
  if (!html.includes('Recall@10') || !html.includes('0.700') || !html.includes('badge-enhanced')) throw new Error('leaderboard self-test failed: rendered metrics')
  if (html.includes('<script>alert(1)</script>')) throw new Error('leaderboard self-test failed: HTML escaping')
  return { selfTest: 'PASS', runs: data.runCount, entries: data.runs[0].entries.length, escaped: true }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) {
    console.log(JSON.stringify(runSelfTest(), null, 2))
    return
  }
  const runsDir = resolve(ROOT, argValue(argv, '--runs', 'benchmark/v0.3/runs'))
  const outDir = resolve(ROOT, argValue(argv, '--out', 'benchmark/v0.3/leaderboard'))
  const files = (await readdir(runsDir)).filter(file => file.endsWith('.json')).sort()
  if (files.length === 0) throw new Error(`no run JSON files found in ${runsDir}`)
  const runFiles = []
  for (const file of files) {
    const document = JSON.parse(await readFile(join(runsDir, file), 'utf8'))
    runFiles.push({ file, document })
  }
  const data = buildLeaderboardData(runFiles)
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, 'data.json'), `${JSON.stringify(data, null, 2)}\n`)
  await writeFile(join(outDir, 'index.html'), renderHtml(data))
  console.log(`rendered ${data.runCount} runs to ${outDir}`)
}

if (import.meta.url === new URL(process.argv[1] ?? '', 'file://').href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
