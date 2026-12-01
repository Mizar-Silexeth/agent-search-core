import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('official MCP SDK client interoperates over stdio', { timeout: 15_000 }, async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/src/mcp/server.js'],
    cwd: process.cwd(),
    stderr: 'pipe',
  })
  const client = new Client({ name: 'agent-search-core-sdk-interop', version: '1.0.0' })

  try {
    // connect performs the official initialize + initialized handshake. Any
    // JSON-RPC/protocol error rejects here, so reaching the assertions below is
    // itself the no-protocol-error check.
    await client.connect(transport)
    assert.deepEqual(client.getServerVersion(), { name: 'agent-search-core', version: '0.2.0' })

    const listed = await client.listTools()
    assert.deepEqual(listed.tools.map(tool => tool.name), ['search', 'fetch', 'research', 'crawl_status'])

    const search = await client.callTool({
      name: 'search',
      arguments: { query: 'interop', kinds: ['knowledge'], limit: 2 },
    })
    assert.equal(search.isError, false)
    const searchPayload = JSON.parse(search.content[0].text)
    assert.equal(searchPayload.query.text, 'interop')
    assert.deepEqual(searchPayload.query.kinds, ['knowledge'])
    assert.equal(searchPayload.query.limit, 2)
    assert.ok(Array.isArray(searchPayload.items))
    assert.ok(Array.isArray(searchPayload.diagnostics))

    const status = await client.callTool({ name: 'crawl_status', arguments: {} })
    assert.equal(status.isError, false)
    const statusPayload = JSON.parse(status.content[0].text)
    assert.equal(statusPayload.available, true)
    assert.equal(statusPayload.state, 'ready')
  } finally {
    await client.close()
  }
})
