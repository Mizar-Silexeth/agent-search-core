import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  createNpmProvider,
  DEFAULT_NPM_PROVIDER_ID,
  NPM_PROVIDER_ID,
} from '../../dist/src/providers/npm/index.js'
import { stableId } from '../../dist/src/util.js'

const anchorPackage = {
  name: '@linxin666/dsh-client-ui-task-board',
  version: '0.1.8',
  description: 'Task board UI client for DSH.',
  keywords: ['dsh', 'task-board', 'ui'],
  date: '2026-11-20T12:00:00.000Z',
  links: {
    npm: 'https://www.npmjs.com/package/@linxin666/dsh-client-ui-task-board',
    homepage: 'https://example.test/task-board',
    repository: 'git+https://github.com/example/task-board.git',
    bugs: 'https://github.com/example/task-board/issues',
  },
  publisher: { username: 'linxin666', email: 'publisher@example.test' },
  maintainers: [{ username: 'linxin666' }, { username: 'maintainer-two' }],
}

function searchObject(packageValue, overrides = {}) {
  return {
    package: packageValue,
    score: { final: 0.91, detail: { quality: 0.9, popularity: 0.8, maintenance: 1 } },
    searchScore: 100000.5,
    ...overrides,
  }
}

function context(overrides = {}) {
  return {
    signal: new AbortController().signal,
    now: new Date('2026-11-30T00:00:00.000Z'),
    requestId: 'npm-test',
    config: {},
    ...overrides,
  }
}

async function startServer(t, handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('missing server address')
  return `http://127.0.0.1:${address.port}`
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

test('npm provider searches and normalizes the fixture anchor', async t => {
  const requests = []
  const base = await startServer(t, (request, response) => {
    requests.push(new URL(request.url ?? '/', 'http://localhost'))
    sendJson(response, 200, {
      objects: [
        searchObject(anchorPackage),
        searchObject({ name: 'other-package', version: '1.0.0', description: 'Other' }),
      ],
      total: 2,
      time: 'Sun Nov 30 2026 00:00:00 GMT+0000 (UTC)',
    })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search`, timeoutMs: 1_000 })

  const result = await provider.search(
    { text: 'dsh-client-ui-task-board', limit: 5 },
    context(),
  )

  assert.equal(provider.id, NPM_PROVIDER_ID)
  assert.equal(DEFAULT_NPM_PROVIDER_ID, 'npm')
  assert.deepEqual(provider.kinds, ['npm'])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].pathname, '/-/v1/search')
  assert.equal(requests[0].searchParams.get('text'), 'dsh-client-ui-task-board')
  assert.equal(requests[0].searchParams.get('size'), '5')
  assert.equal(result.items.length, 2)

  const item = result.items[0]
  assert.equal(item.title, '@linxin666/dsh-client-ui-task-board')
  assert.equal(item.provider, 'npm')
  assert.equal(item.kind, 'npm')
  assert.equal(item.url, 'https://www.npmjs.com/package/@linxin666/dsh-client-ui-task-board')
  assert.equal(item.snippet, 'Task board UI client for DSH.')
  assert.equal(item.publishedAt, '2026-11-20T12:00:00.000Z')
  assert.equal(item.author, undefined)
  assert.equal(item.score, 0.91)
  assert.equal(item.id, stableId('npm', 'package:@linxin666/dsh-client-ui-task-board'))
  assert.deepEqual(item.citations, [])
  assert.equal(item.metadata.name, '@linxin666/dsh-client-ui-task-board')
  assert.equal(item.metadata.version, '0.1.8')
  assert.deepEqual(item.metadata.keywords, ['dsh', 'task-board', 'ui'])
  assert.deepEqual(item.metadata.publisher, {
    username: 'linxin666',
    email: 'publisher@example.test',
  })
  assert.deepEqual(item.metadata.maintainers, ['linxin666', 'maintainer-two'])
  assert.equal(item.metadata.date, '2026-11-20T12:00:00.000Z')
  assert.equal(
    item.metadata.registryUrl,
    'https://registry.npmjs.org/%40linxin666%2Fdsh-client-ui-task-board',
  )
  assert.equal(item.metadata.homepage, 'https://example.test/task-board')
  assert.equal(item.metadata.repository, 'https://github.com/example/task-board.git')
  assert.equal(item.metadata.bugs, 'https://github.com/example/task-board/issues')
  assert.deepEqual(item.metadata.scoreDetail, { quality: 0.9, popularity: 0.8, maintenance: 1 })
  assert.equal(item.metadata.searchScore, 100000.5)
  assert.deepEqual(result.diagnostics, [])
})

test('npm provider only emits author from an explicit upstream author field', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, {
      objects: [
        searchObject({
          name: 'publisher-only-package',
          publisher: { username: 'publisher-user' },
        }),
        searchObject({
          name: 'authored-package',
          publisher: { username: 'publisher-user' },
          author: { name: 'Actual Author', email: 'author@example.test' },
        }),
        searchObject({
          name: 'string-authored-package',
          author: 'String Author',
        }),
      ],
      total: 3,
    })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: 'author-regression', limit: 3 }, context())

  assert.equal(result.items.length, 3)
  const [publisherOnly, objectAuthor, stringAuthor] = result.items
  assert.equal(publisherOnly.author, undefined)
  assert.deepEqual(publisherOnly.metadata.publisher, { username: 'publisher-user' })
  assert.equal(objectAuthor.author, 'Actual Author')
  assert.deepEqual(objectAuthor.metadata.publisher, { username: 'publisher-user' })
  assert.equal(stringAuthor.author, 'String Author')
})

test('npm provider returns an informational diagnostic for empty results', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, { objects: [], total: 0, time: 'Sun Nov 30 2026 00:00:00 GMT+0000 (UTC)' })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: 'no-such-package' }, context())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics.length, 1)
  assert.equal(result.diagnostics[0].level, 'info')
  assert.equal(result.diagnostics[0].code, 'npm_empty_results')
  assert.deepEqual(result.diagnostics[0].metadata, { total: 0 })
})

test('npm provider enforces its explicit timeout', async t => {
  const base = await startServer(t, (_request, response) => {
    const timer = setTimeout(() => {
      if (!response.destroyed) sendJson(response, 200, { objects: [] })
    }, 200)
    t.after(() => clearTimeout(timer))
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search`, timeoutMs: 20 })

  const result = await provider.search({ text: 'slow' }, context())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_timeout')
  assert.equal(result.diagnostics[0].level, 'error')
  assert.equal(result.diagnostics[0].metadata.retryable, true)
})

test('npm provider honors the caller abort signal', async t => {
  const base = await startServer(t, (_request, response) => {
    const timer = setTimeout(() => {
      if (!response.destroyed) sendJson(response, 200, { objects: [] })
    }, 200)
    t.after(() => clearTimeout(timer))
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search`, timeoutMs: 1_000 })
  const controller = new AbortController()
  const pending = provider.search({ text: 'abort' }, context({ signal: controller.signal }))
  setTimeout(() => controller.abort(), 10)

  const result = await pending

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_aborted')
  assert.equal(result.diagnostics[0].level, 'error')
})

test('npm provider reports upstream HTTP errors', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 503, { error: 'unavailable' })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: 'boom' }, context())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_http_error')
  assert.match(result.diagnostics[0].message, /503/)
  assert.equal(result.diagnostics[0].metadata.retryable, true)
})

test('npm provider reports invalid JSON', async t => {
  const base = await startServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{')
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: 'broken' }, context())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_invalid_json')
})

test('npm provider rejects a malformed response schema', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, { objects: 'not-an-array' })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: 'broken' }, context())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_invalid_response')
})

test('npm provider skips malformed items without dropping valid items', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, {
      objects: [null, { package: { name: 'valid-package', version: '1.0.0' } }],
      total: 2,
    })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: 'valid' }, context())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].title, 'valid-package')
  assert.equal(result.diagnostics[0].code, 'npm_invalid_item')
  assert.equal(result.diagnostics[0].level, 'warn')
})

test('npm provider caps response size before parsing', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, {
      objects: [searchObject({ name: 'large-package', description: 'x'.repeat(500) })],
    })
  })
  const provider = createNpmProvider({
    endpoint: `${base}/-/v1/search`,
    maxResponseBytes: 100,
  })

  const result = await provider.search({ text: 'large' }, context())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_response_too_large')
})

test('npm provider applies date filters and ignores invalid dates', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, {
      objects: [
        searchObject({ name: 'old-package', date: '2025-01-01T00:00:00.000Z' }),
        searchObject({ name: 'new-package', date: '2026-11-01T00:00:00.000Z' }),
        searchObject({ name: 'undated-package', date: 'not-a-date' }),
      ],
      total: 3,
    })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search(
    { text: 'dated', filters: { since: '2026-01-01T00:00:00.000Z' } },
    context(),
  )

  assert.deepEqual(result.items.map(item => item.title), ['new-package'])
  assert.equal(result.diagnostics[0].code, 'npm_filtered_results')
  assert.equal(result.diagnostics[0].metadata.excluded, 2)
})

test('npm provider does not issue a request for an empty query', async t => {
  let requestCount = 0
  const base = await startServer(t, (_request, response) => {
    requestCount += 1
    sendJson(response, 200, { objects: [] })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search({ text: '   ' }, context())

  assert.equal(requestCount, 0)
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'npm_empty_query')
})

test('npm provider clamps the registry size parameter to 250', async t => {
  let requestedSize
  const base = await startServer(t, (request, response) => {
    requestedSize = new URL(request.url ?? '/', 'http://localhost').searchParams.get('size')
    sendJson(response, 200, { objects: [] })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  await provider.search({ text: 'many', limit: 999 }, context())

  assert.equal(requestedSize, '250')
})

test('npm provider combines until and maxAgeDays filters', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, {
      objects: [
        searchObject({ name: 'yesterday', date: '2026-11-29T00:00:00.000Z' }),
        searchObject({ name: 'last-month', date: '2026-11-01T00:00:00.000Z' }),
        searchObject({ name: 'future', date: '2026-12-01T00:00:00.000Z' }),
      ],
      total: 3,
    })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search(
    {
      text: 'dated',
      filters: { until: '2026-11-30T00:00:00.000Z', maxAgeDays: 7 },
    },
    context(),
  )

  assert.deepEqual(result.items.map(item => item.title), ['yesterday'])
  assert.equal(result.diagnostics[0].code, 'npm_filtered_results')
  assert.equal(result.diagnostics[0].metadata.excluded, 2)
})

test('npm provider reports that README content is unavailable when requested', async t => {
  const base = await startServer(t, (_request, response) => {
    sendJson(response, 200, { objects: [searchObject(anchorPackage)], total: 1 })
  })
  const provider = createNpmProvider({ endpoint: `${base}/-/v1/search` })

  const result = await provider.search(
    { text: 'dsh-client-ui-task-board', filters: { includeContent: true } },
    context(),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].content, undefined)
  assert.deepEqual(result.items[0].citations, [])
  assert.equal(result.diagnostics[0].code, 'npm_content_unavailable')
})
