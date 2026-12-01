import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildLeaderboardData, renderHtml, runSelfTest } from '../scripts/render-leaderboard.mjs'

const root = path.resolve(import.meta.dirname, '..')

function summary(ndcg) {
  return {
    total: 2,
    pass: 2,
    fail: 0,
    unver: 0,
    retrieval: { '@10': { evaluated: 2, recall: 0.8, mrr: 0.7, ndcg } },
    latency: { p50Ms: 10, p95Ms: 20, p99Ms: 30 },
    citation: { precision: 0.9, coverage: 0.75, total: 4, valid: 3 },
    claims: { unsupportedRate: null, uncitedRate: null },
    reliability: { providerFailureRate: 0.1, timeoutRate: 0.2, zeroResultRate: 0.3 },
    stability: { variantSuccessRate: 0.9, variantErrorRate: 0.1 },
  }
}

test('leaderboard renderer self-test passes', () => {
  assert.deepEqual(runSelfTest(), { selfTest: 'PASS', runs: 1, entries: 2, escaped: true })
})

test('leaderboard data exposes base and enhanced metrics plus demo aggregates', () => {
  const data = buildLeaderboardData([
    {
      file: 'offline.json',
      document: {
        runId: 'offline-1',
        track: 'offline',
        dataset: { sha256: 'hash123' },
        options: { mode: 'both' },
        summary: { base: summary(0.4), enhanced: summary(0.7) },
      },
    },
    {
      file: 'demo.json',
      document: {
        runId: 'demo-1',
        track: 'demo',
        summary: {
          total: 4,
          authFailureRate: 0.25,
          rateLimitRate: 0.25,
          serverErrorRate: 0,
          latency: { p50Ms: 2, p95Ms: 240, p99Ms: 240 },
          citation: { precision: 0.5, coverage: 0.25 },
          claims: { unsupportedRate: 0.2, uncitedRate: 0.2 },
          reliability: { providerFailureRate: 0.25 },
        },
      },
    },
  ])
  assert.equal(data.runCount, 2)
  const offline = data.runs.find(run => run.file === 'offline.json')
  const demo = data.runs.find(run => run.file === 'demo.json')
  assert.ok(offline)
  assert.ok(demo)
  assert.deepEqual(offline.entries.map(entry => entry.key), ['base', 'enhanced'])
  assert.equal(offline.entries[1].ndcg10, 0.7)
  assert.equal(offline.entries[1].citation.precision, 0.9)
  assert.equal(demo.demo.requests, 4)
  assert.equal(demo.demo.claims.unsupportedRate, 0.2)
})

test('leaderboard HTML renders required columns and escapes run metadata', () => {
  const data = buildLeaderboardData([{ file: 'x.json', document: { runId: '<script>alert(1)</script>', track: 'offline', summary: { base: summary(0.4), enhanced: summary(0.7) } } }])
  const html = renderHtml(data)
  assert.match(html, /Recall@10/)
  assert.match(html, /MRR@10/)
  assert.match(html, /nDCG@10/)
  assert.match(html, /Citation P \/ C/)
  assert.match(html, /Provider fail/)
  assert.match(html, /0\.700/)
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
})

test('renderer generates data.json and index.html from existing offline run directory', async () => {
  const out = await mkdtemp(path.join(tmpdir(), 'agent-search-leaderboard-'))
  try {
    execFileSync(process.execPath, ['scripts/render-leaderboard.mjs', '--runs', 'benchmark/v0.3/runs', '--out', out], { cwd: root, stdio: 'pipe' })
    const data = JSON.parse(await readFile(path.join(out, 'data.json'), 'utf8'))
    const html = await readFile(path.join(out, 'index.html'), 'utf8')
    assert.ok(data.runCount >= 1)
    const offline = data.runs.find(run => run.file === 'offline-smoke.json')
    assert.ok(offline)
    assert.deepEqual(offline.entries.map(entry => entry.key), ['base', 'enhanced'])
    assert.equal(offline.entries[0].recall10, 1)
    assert.equal(offline.entries[1].ndcg10, 1)
    assert.match(html, /offline-smoke\.json/)
    assert.match(html, /badge-enhanced/)
  } finally {
    await rm(out, { recursive: true, force: true })
  }
})
