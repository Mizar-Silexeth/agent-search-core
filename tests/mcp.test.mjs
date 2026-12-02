import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { handleRpcMessage } from '../dist/src/mcp/server.js'
import { pinnedLookup, requestPinned } from '../dist/src/mcp/runtime.js'
import { toDshSource } from '../dsh-adapter/index.js'

test('MCP handler exposes four tools and preserves search results', async () => {
  const orchestrator = {
    search: async query => ({ query, items: [], diagnostics: [], truncated: false, stats: {} }),
  }
  const listed = await handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { orchestrator })
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['search', 'fetch', 'research', 'crawl_status'])
  const called = await handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search', arguments: { query: 'x', limit: 2 } } }, { orchestrator })
  assert.equal(called.result.isError, false)
  assert.equal(JSON.parse(called.result.content[0].text).query.text, 'x')
})

test('MCP research tool runs the real planner/retriever research loop', async () => {
  const calls = []
  const orchestrator = {
    search: async query => {
      calls.push(query)
      return {
        items: [{
          id: 'research-smoke',
          provider: 'mock',
          kind: 'web',
          title: 'Alpha beta evidence',
          url: 'https://example.com/alpha-beta',
          snippet: 'alpha beta',
          score: 1,
          citations: [],
          metadata: {},
        }],
        diagnostics: [],
      }
    },
  }
  const response = await handleRpcMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'research', arguments: { query: 'alpha beta', limit: 4, maxRounds: 2 } },
  }, { orchestrator })

  assert.equal(response.result.isError, false)
  const result = JSON.parse(response.result.content[0].text)
  assert.equal(result.query.text, 'alpha beta')
  assert.equal(result.query.limit, 4)
  assert.equal(result.stopReason, 'coverage_target')
  assert.equal(result.rounds.length, 1)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].id, 'research-smoke')
  assert.equal(result.strategy, undefined)
  assert.ok(!result.diagnostics.some(item => item.code === 'research_unavailable'))
  assert.equal(calls.length, 1)
})

test('MCP initialize negotiates a supported protocol version instead of echoing arbitrary input', async () => {
  const orchestrator = { search: async () => ({ items: [], diagnostics: [] }) }
  const unsupported = await handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2099-01-01' } }, { orchestrator })
  assert.equal(unsupported.result.protocolVersion, '2024-11-05')
  const supported = await handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { orchestrator })
  assert.equal(supported.result.protocolVersion, '2025-03-26')
  assert.equal(supported.result.serverInfo.version, '0.3.4')
})

test('MCP fetch rejects loopback through the shared crawler network policy', async () => {
  const orchestrator = { search: async () => ({ items: [], diagnostics: [] }) }
  const response = await handleRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fetch', arguments: { url: 'http://127.0.0.1/' } } }, { orchestrator })
  assert.equal(response.result.isError, true)
  assert.match(response.result.content[0].text, /Blocked non-public address|private|loopback/i)
})

test('pinned HTTP request ends the ClientRequest and reads a successful response', async () => {
  let ended = false
  let responseCallback
  const request = new EventEmitter()
  request.end = () => {
    ended = true
    const response = new EventEmitter()
    response.statusCode = 200
    response.headers = { 'content-type': 'text/plain' }
    response.destroy = () => {}
    responseCallback(response)
    response.emit('data', Buffer.from('ok'))
    response.emit('end')
    return request
  }
  const transport = (_url, _options, callback) => {
    responseCallback = callback
    return request
  }
  const result = await requestPinned(
    new URL('https://example.com/'),
    [{ address: '93.184.216.34', family: 4 }],
    new AbortController().signal,
    1_024,
    transport,
  )
  assert.equal(ended, true)
  assert.equal(result.status, 200)
  assert.equal(Buffer.from(result.body).toString('utf8'), 'ok')
})

test('pinned lookup ignores the requested hostname and returns the validated address', async () => {
  const address = await new Promise((resolve, reject) => {
    pinnedLookup([{ address: '93.184.216.34', family: 4 }])('rebound.invalid', { all: false }, (error, value, family) => {
      if (error) reject(error)
      else resolve({ value, family })
    })
  })
  assert.deepEqual(address, { value: '93.184.216.34', family: 4 })
})

test('DSH adapter maps content to summary and invents stable URNs only for URL-less evidence', () => {
  const withContent = toDshSource({ id: 'a', provider: 'mock', title: 'A', snippet: 'short', content: 'long content' })
  assert.equal(withContent.summary, 'long content')
  assert.equal(withContent.snippet, 'short')
  const withoutUrl = toDshSource({ id: 'a', provider: 'mock', title: 'A', snippet: 'short' })
  assert.equal(withoutUrl.url, 'urn:agent-search-core:mock:a')
  assert.equal(withoutUrl.summary, 'short')
})

test('MCP stdio smoke completes initialize, tools/list, and crawl_status', async () => {
  const child = spawn(process.execPath, ['dist/src/mcp/server.js'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = createInterface({ input: child.stdout })
  const pending = new Map()
  let nextId = 1
  lines.on('line', line => {
    const message = JSON.parse(line)
    const waiter = pending.get(message.id)
    if (waiter !== undefined) { pending.delete(message.id); waiter(message) }
  })
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout waiting for ${method}`)) } }, 5_000).unref()
  })
  try {
    const initialized = await rpc('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(initialized.result.serverInfo.name, 'agent-search-core')
    const tools = await rpc('tools/list')
    assert.equal(tools.result.tools.length, 4)
    const status = await rpc('tools/call', { name: 'crawl_status', arguments: {} })
    assert.equal(status.result.isError, false)
    const parsed = JSON.parse(status.result.content[0].text)
    assert.equal(parsed.available, true)
  } finally {
    child.kill()
    await new Promise(resolve => child.once('exit', resolve))
  }
})
