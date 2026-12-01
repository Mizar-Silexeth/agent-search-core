import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHttpServer, main, runEvalFile, runSearch } from '../dist/src/cli.js'
import { fetchPublicDocument } from '../dist/src/mcp/runtime.js'

function captureIo() {
  let stdout = ''
  let stderr = ''
  return {
    io: { stdout: text => { stdout += text }, stderr: text => { stderr += text } },
    get stdout() { return stdout },
    get stderr() { return stderr },
  }
}

test('CLI help lists search, crawl, eval, and serve', async () => {
  const capture = captureIo()
  const code = await main(['--help'], capture.io)
  assert.equal(code, 0)
  assert.match(capture.stdout, /search/)
  assert.match(capture.stdout, /crawl/)
  assert.match(capture.stdout, /eval/)
  assert.match(capture.stdout, /serve/)
})

test('CLI search delegates to an injected orchestrator', async () => {
  const orchestrator = {
    search: async query => ({ query, items: [], diagnostics: [], truncated: false, stats: {} }),
  }
  const result = await runSearch('local query', { limit: 3 }, orchestrator)
  assert.equal(result.query.text, 'local query')
  assert.equal(result.query.limit, 3)
})

test('CLI eval reads qrels and computes metrics', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-search-cli-'))
  const file = path.join(directory, 'qrels.json')
  await writeFile(file, JSON.stringify([{ query: 'q', relevantUrls: ['https://example.com/a'] }]))
  try {
    const orchestrator = {
      search: async () => ({
        items: [{ id: '1', provider: 'mock', kind: 'web', title: 'A', url: 'https://example.com/a', snippet: 'a', score: 1, citations: [], metadata: {} }],
        diagnostics: [], truncated: false, stats: {},
      }),
    }
    const result = await runEvalFile(file, { limit: 8 }, orchestrator)
    assert.equal(result.cases, 1)
    assert.equal(result.metrics.recallAtK, 1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('safe document fetch rejects loopback before any network request', async () => {
  await assert.rejects(fetchPublicDocument('http://127.0.0.1/'), /Blocked non-public address|loopback/i)
})

test('HTTP serve endpoint exposes health and search', async () => {
  const orchestrator = {
    search: async query => ({ query, items: [], diagnostics: [], truncated: false, stats: {} }),
  }
  const server = createHttpServer({ orchestrator })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const health = await fetch(`http://127.0.0.1:${port}/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { ok: true })
    const search = await fetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'x', limit: 2 }),
    })
    assert.equal(search.status, 200)
    const body = await search.json()
    assert.equal(body.query.text, 'x')
    assert.equal(body.query.limit, 2)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
