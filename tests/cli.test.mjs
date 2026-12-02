import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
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
  assert.match(capture.stdout, /mcp/)
  assert.match(capture.stdout, /--api-token/)
})

test('CLI mcp command starts the stdio JSON-RPC server', () => {
  const cli = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url))
  const input = `${JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'cli-test', version: '1.0.0' },
    },
  })}\n`
  const output = execFileSync(process.execPath, [cli, 'mcp'], { input, encoding: 'utf8' })
  const response = JSON.parse(output.trim().split('\n')[0])
  assert.equal(response.id, 1)
  assert.equal(response.result.protocolVersion, '2024-11-05')
  assert.equal(response.result.serverInfo.version, '0.3.4')
})

test('CLI bin executes through an npm-style symlink', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-search-bin-'))
  const link = path.join(directory, 'agent-search')
  const cli = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url))
  await symlink(cli, link)
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [link, '--help'])
    assert.match(stdout, /agent-search — local-first evidence search core/)
    assert.match(stdout, /Usage:/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('CLI serve refuses non-loopback bind without an API token', async () => {
  const capture = captureIo()
  const code = await main(['serve', '--host', '0.0.0.0', '--port', '0'], capture.io)
  assert.equal(code, 1)
  assert.match(capture.stderr, /api-token|AGENT_SEARCH_API_TOKEN/)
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

test('HTTP serve keeps health public and requires Bearer auth for search when configured', async () => {
  const orchestrator = {
    search: async query => ({ query, items: [], diagnostics: [], truncated: false, stats: {} }),
  }
  const server = createHttpServer({ orchestrator, apiToken: 'test-secret' })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const health = await fetch(`http://127.0.0.1:${port}/health`)
    assert.equal(health.status, 200)

    const unauthorized = await fetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'x' }),
    })
    assert.equal(unauthorized.status, 401)
    assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer')

    const wrongToken = await fetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' },
      body: JSON.stringify({ query: 'x' }),
    })
    assert.equal(wrongToken.status, 401)

    const authorized = await fetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-secret' },
      body: JSON.stringify({ query: 'x', limit: 2 }),
    })
    assert.equal(authorized.status, 200)
    const body = await authorized.json()
    assert.equal(body.query.text, 'x')
    assert.equal(body.query.limit, 2)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('HTTP serve rate-limits authenticated API requests but not health', async () => {
  const orchestrator = {
    search: async query => ({ query, items: [], diagnostics: [], truncated: false, stats: {} }),
  }
  const server = createHttpServer({ orchestrator, apiToken: 'test-secret', rateLimitPerMinute: 1, rateLimitWindowMs: 60_000 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    for (let index = 0; index < 3; index += 1) {
      const health = await fetch(`http://127.0.0.1:${port}/health`)
      assert.equal(health.status, 200)
    }
    const request = () => fetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-secret' },
      body: JSON.stringify({ query: 'x' }),
    })
    assert.equal((await request()).status, 200)
    const limited = await request()
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get('retry-after')) >= 1)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('HTTP serve rejects oversized request bodies with 413', async () => {
  const orchestrator = {
    search: async query => ({ query, items: [], diagnostics: [], truncated: false, stats: {} }),
  }
  const server = createHttpServer({ orchestrator, apiToken: 'test-secret', maxBodyBytes: 64 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const response = await fetch(`http://127.0.0.1:${port}/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-secret' },
      body: JSON.stringify({ query: 'x'.repeat(200) }),
    })
    assert.equal(response.status, 413)
    assert.match((await response.json()).error, /exceeds 64 bytes/)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
