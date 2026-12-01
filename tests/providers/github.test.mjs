import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { createGithubProvider, DEFAULT_GITHUB_PROVIDER_ID, GITHUB_PROVIDER_ID } from '../../dist/src/providers/github/index.js'
import { stableId } from '../../dist/src/util.js'

const sqliteVecUrl = 'https://github.com/asg017/sqlite-vec'

function searchContext(overrides = {}) {
  return {
    signal: new AbortController().signal,
    now: new Date('2026-11-30T12:00:00.000Z'),
    requestId: 'github-provider-test',
    config: {},
    ...overrides,
  }
}

async function withMockServer(handler, run) {
  const requests = []
  const server = createServer((request, response) => {
    const record = {
      method: request.method,
      url: new URL(request.url ?? '/', 'http://localhost'),
      headers: request.headers,
    }
    requests.push(record)
    void Promise.resolve()
      .then(() => handler(request, response, record))
      .catch(error => {
        if (!response.headersSent) json(response, 500, { message: String(error) })
        else response.destroy()
      })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  try {
    return await run({ baseUrl: `http://127.0.0.1:${address.port}`, requests })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

function repositoryFixture(overrides = {}) {
  return {
    id: 1,
    name: 'sqlite-vec',
    full_name: 'asg017/sqlite-vec',
    html_url: `${sqliteVecUrl}?utm_source=fixture#readme`,
    description: 'A vector search extension for SQLite.',
    language: 'C',
    stargazers_count: 1234,
    forks_count: 56,
    open_issues_count: 7,
    private: false,
    fork: false,
    archived: false,
    created_at: '2024-01-02T03:04:05Z',
    updated_at: '2026-11-29T00:00:00Z',
    pushed_at: '2026-11-28T00:00:00Z',
    owner: { login: 'asg017' },
    ...overrides,
  }
}

function issueFixture(overrides = {}) {
  return {
    id: 2,
    number: 42,
    title: 'sqlite-vec index recall issue',
    html_url: 'https://github.com/asg017/sqlite-vec/issues/42',
    body: 'The index returns incomplete results for sqlite-vec.',
    state: 'open',
    comments: 3,
    labels: [{ name: 'bug' }, { name: 'search' }],
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-20T00:00:00Z',
    user: { login: 'issue-author' },
    text_matches: [{
      object_url: 'https://api.github.com/repos/asg017/sqlite-vec/issues/comments/7',
      object_type: 'IssueComment',
      property: 'comments',
      fragment: 'A comment mentioning sqlite-vec.',
      matches: [{ text: 'sqlite-vec', indices: [16, 26] }],
    }, {
      object_url: 'https://api.github.com/repos/asg017/sqlite-vec/issues/42',
      object_type: 'Issue',
      property: 'body',
      fragment: 'incomplete results for sqlite-vec',
      matches: [{ text: 'sqlite-vec', indices: [21, 31] }],
    }],
    ...overrides,
  }
}

function codeFixture(overrides = {}) {
  return {
    name: 'vec.cpp',
    path: 'src/vec.cpp',
    sha: 'abc123',
    html_url: 'https://github.com/asg017/sqlite-vec/blob/main/src/vec.cpp',
    repository: {
      full_name: 'asg017/sqlite-vec',
      owner: { login: 'asg017' },
    },
    text_matches: [{
      object_type: 'File',
      property: 'content',
      fragment: 'sqlite_vec_init(&db);',
      matches: [{ text: 'sqlite_vec_init', indices: [0, 15] }],
    }],
    ...overrides,
  }
}

test('unauthenticated repository and issue search normalizes evidence and ranks exact repository first', async () => {
  await withMockServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    if (pathname === '/search/repositories') {
      json(response, 200, {
        total_count: 2,
        incomplete_results: false,
        items: [
          repositoryFixture({
            name: 'sqlite-vec-other',
            full_name: 'example/sqlite-vec-other',
            html_url: 'https://github.com/example/sqlite-vec-other',
            description: 'Another project with a similar name.',
          }),
          repositoryFixture(),
        ],
      })
      return
    }
    if (pathname === '/search/issues') {
      json(response, 200, { total_count: 1, incomplete_results: false, items: [issueFixture()] })
      return
    }
    json(response, 404, { message: 'not found' })
  }, async ({ baseUrl, requests }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    assert.equal(DEFAULT_GITHUB_PROVIDER_ID, GITHUB_PROVIDER_ID)
    const query = { text: 'sqlite-vec', limit: 10, filters: { includeContent: true } }
    const result = await provider.search(query, searchContext())

    assert.equal(requests.length, 2)
    assert.equal(requests.some(request => request.headers.authorization !== undefined), false)
    assert.equal(requests.every(request => request.headers.accept?.includes('application/vnd.github.text-match+json')), true)
    assert.equal(result.items[0]?.url, sqliteVecUrl)
    assert.equal(result.items[0]?.title, 'asg017/sqlite-vec')
    assert.equal(result.items[0]?.provider, GITHUB_PROVIDER_ID)
    assert.equal(result.items[0]?.kind, 'github')
    assert.equal(result.items[0]?.author, undefined)
    assert.equal(result.items[0]?.metadata.owner, 'asg017')
    assert.equal(result.items[0]?.metadata.stars, 1234)
    assert.equal(result.items[0]?.citations[0]?.quote, 'A vector search extension for SQLite.')
    assert.ok(result.items.some(item => item.title === 'sqlite-vec index recall issue'))
    const issue = result.items.find(item => item.title === 'sqlite-vec index recall issue')
    assert.equal(issue?.author, 'issue-author')
    assert.equal(issue?.content, 'The index returns incomplete results for sqlite-vec.')
    assert.equal(issue?.snippet, 'incomplete results for sqlite-vec')
    assert.ok(issue?.citations.some(citation => citation.quote === 'The index returns incomplete results for sqlite-vec.'))
    const textMatch = issue?.citations.find(citation => citation.quote === 'incomplete results for sqlite-vec')
    assert.ok(textMatch)
    assert.equal(textMatch.start, issue.content.indexOf(textMatch.quote))
    assert.equal(textMatch.end, textMatch.start + textMatch.quote.length)
    assert.equal(issue.content.slice(textMatch.start, textMatch.end), textMatch.quote)
    assert.ok(result.diagnostics.some(item => item.code === 'github_code_search_skipped'))

    const firstId = result.items[0]?.id
    assert.equal(firstId, stableId('github', 'repo:asg017/sqlite-vec'))
    const repeated = await provider.search(query, searchContext())
    assert.equal(repeated.items[0]?.id, firstId)
  })
})

test('issue text-match citations are omitted when the fragment is absent from returned content', async () => {
  const missingFragment = 'this fragment is not present in the issue body'
  await withMockServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    if (pathname === '/search/repositories') {
      json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
      return
    }
    if (pathname === '/search/issues') {
      json(response, 200, {
        total_count: 1,
        incomplete_results: false,
        items: [issueFixture({
          text_matches: [{
            object_url: 'https://api.github.com/repos/asg017/sqlite-vec/issues/42',
            object_type: 'Issue',
            property: 'body',
            fragment: missingFragment,
            matches: [],
          }],
        })],
      })
      return
    }
    json(response, 404, { message: 'not found' })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const withContent = await provider.search({
      text: 'sqlite-vec',
      filters: { includeContent: true },
    }, searchContext())
    const issueWithContent = withContent.items[0]
    assert.equal(issueWithContent?.content, 'The index returns incomplete results for sqlite-vec.')
    assert.deepEqual(issueWithContent?.citations.map(citation => citation.quote), [
      'The index returns incomplete results for sqlite-vec.',
    ])

    const withoutContent = await provider.search({ text: 'sqlite-vec' }, searchContext())
    assert.equal(withoutContent.items[0]?.content, undefined)
    assert.deepEqual(withoutContent.items[0]?.citations, [])
  })
})

test('empty upstream results are valid and produce useful diagnostics', async () => {
  await withMockServer((_request, response) => {
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const result = await provider.search({ text: 'nothing-matches' }, searchContext())
    assert.deepEqual(result.items, [])
    assert.ok(result.diagnostics.some(item => item.code === 'github_empty_results'))
    assert.ok(result.diagnostics.some(item => item.code === 'github_code_search_skipped'))
    assert.equal(result.diagnostics.some(item => item.level === 'error'), false)
  })
})

test('token enables authenticated code search, filter qualifiers, content, and citations', async () => {
  await withMockServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/search/repositories') {
      assert.equal(request.headers.authorization, 'Bearer test-token')
      assert.match(url.searchParams.get('q') ?? '', /language:TypeScript/)
      assert.match(url.searchParams.get('q') ?? '', /pushed:>=2026-01-01/)
      assert.match(url.searchParams.get('q') ?? '', /pushed:<=2026-11-30/)
      json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
      return
    }
    if (url.pathname === '/search/issues') {
      assert.equal(request.headers.authorization, 'Bearer test-token')
      assert.match(url.searchParams.get('q') ?? '', /updated:>=2026-01-01/)
      json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
      return
    }
    if (url.pathname === '/search/code') {
      assert.equal(request.headers.authorization, 'Bearer test-token')
      assert.equal(url.searchParams.get('q'), 'sqlite-vec language:TypeScript')
      json(response, 200, { total_count: 1, incomplete_results: false, items: [codeFixture()] })
      return
    }
    json(response, 404, { message: 'not found' })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: 'test-token' })
    const result = await provider.search({
      text: 'sqlite-vec',
      filters: {
        languages: ['TypeScript'],
        since: '2026-01-01',
        until: '2026-11-30',
        includeContent: true,
      },
    }, searchContext())

    assert.equal(result.items.length, 1)
    const item = result.items[0]
    assert.equal(item?.url, 'https://github.com/asg017/sqlite-vec/blob/main/src/vec.cpp')
    assert.equal(item?.metadata.resourceType, 'code')
    assert.equal(item?.author, undefined)
    assert.equal(item?.metadata.repositoryOwner, 'asg017')
    assert.equal(item?.content, 'sqlite_vec_init(&db);')
    assert.equal(item?.citations[0]?.quote, 'sqlite_vec_init(&db);')
    assert.equal(item?.citations[0]?.locator, 'src/vec.cpp:content text match')
    assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 'github_code_date_filter_unsupported'))
    assert.equal(result.diagnostics.some(diagnostic => diagnostic.code === 'github_code_search_skipped'), false)
  })
})

test('timeout aborts upstream requests and returns timeout diagnostics', async () => {
  await withMockServer(() => {
    // Intentionally never respond.
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '', timeoutMs: 20 })
    const result = await provider.search({ text: 'sqlite-vec' }, searchContext())
    assert.deepEqual(result.items, [])
    assert.equal(result.diagnostics.some(item => item.code === 'github_timeout'), true)
    assert.equal(result.diagnostics.some(item => item.level === 'error'), true)
  })
})

test('caller abort is reported separately from timeout', async () => {
  await withMockServer(() => {
    // Intentionally never respond.
  }, async ({ baseUrl }) => {
    const controller = new AbortController()
    controller.abort()
    const provider = createGithubProvider({ baseUrl, token: '', timeoutMs: 1_000 })
    const result = await provider.search({ text: 'sqlite-vec' }, searchContext({ signal: controller.signal }))
    assert.deepEqual(result.items, [])
    assert.equal(result.diagnostics.some(item => item.code === 'github_aborted'), true)
  })
})

test('upstream HTTP errors are isolated to the failing endpoint', async () => {
  await withMockServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    if (pathname === '/search/repositories') {
      response.writeHead(503, { 'content-type': 'application/json', 'retry-after': '2' })
      response.end(JSON.stringify({ message: 'temporarily unavailable' }))
      return
    }
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const result = await provider.search({ text: 'sqlite-vec' }, searchContext())
    assert.deepEqual(result.items, [])
    const failure = result.diagnostics.find(item => item.code === 'github_http_503')
    assert.ok(failure)
    assert.equal(failure.metadata?.status, 503)
    assert.equal(failure.metadata?.retryAfter, '2')
    assert.match(failure.message, /temporarily unavailable/)
  })
})

test('malformed JSON is reported without throwing', async () => {
  await withMockServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{not-json')
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const result = await provider.search({ text: 'sqlite-vec' }, searchContext())
    assert.deepEqual(result.items, [])
    assert.equal(result.diagnostics.filter(item => item.code === 'github_malformed_response').length, 2)
  })
})

test('response byte limit aborts oversized bodies', async () => {
  await withMockServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    if (pathname === '/search/repositories') {
      json(response, 200, {
        total_count: 1,
        incomplete_results: false,
        items: [repositoryFixture({ description: 'x'.repeat(512) })],
      })
      return
    }
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '', maxResponseBytes: 64 })
    const result = await provider.search({ text: 'sqlite-vec' }, searchContext())
    assert.deepEqual(result.items, [])
    assert.ok(result.diagnostics.some(item => item.code === 'github_response_too_large'))
  })
})

test('malformed items are skipped with a diagnostic while valid items survive', async () => {
  await withMockServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    if (pathname === '/search/repositories') {
      json(response, 200, {
        total_count: 3,
        incomplete_results: true,
        items: [null, { name: 'missing-url' }, repositoryFixture()],
      })
      return
    }
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const result = await provider.search({ text: 'sqlite-vec' }, searchContext())
    assert.equal(result.items.length, 1)
    assert.equal(result.items[0]?.url, sqliteVecUrl)
    assert.ok(result.diagnostics.some(item => item.code === 'github_malformed_items'))
    assert.ok(result.diagnostics.some(item => item.code === 'github_incomplete_results'))
  })
})

test('invalid filters are skipped without discarding valid filters', async () => {
  await withMockServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    assert.match(url.searchParams.get('q') ?? '', /language:TypeScript/)
    assert.doesNotMatch(url.searchParams.get('q') ?? '', /bad lang/)
    assert.doesNotMatch(url.searchParams.get('q') ?? '', /pushed:/)
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const result = await provider.search({
      text: 'sqlite-vec',
      filters: { languages: ['TypeScript', 'bad lang'], since: 'not-a-date' },
    }, searchContext())
    assert.equal(result.diagnostics.filter(item => item.code === 'github_invalid_filter').length, 2)
  })
})

test('maxAgeDays derives date qualifiers from context.now', async () => {
  await withMockServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const query = url.searchParams.get('q') ?? ''
    if (url.pathname === '/search/repositories') assert.match(query, /pushed:>=2026-10-31/)
    if (url.pathname === '/search/issues') assert.match(query, /updated:>=2026-10-31/)
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const result = await provider.search({
      text: 'sqlite-vec',
      filters: { maxAgeDays: 30 },
    }, searchContext())
    assert.deepEqual(result.items, [])
  })
})

test('empty and oversized queries do not issue network requests', async () => {
  await withMockServer((_request, response) => {
    json(response, 200, { total_count: 0, incomplete_results: false, items: [] })
  }, async ({ baseUrl, requests }) => {
    const provider = createGithubProvider({ baseUrl, token: '' })
    const empty = await provider.search({ text: '   ' }, searchContext())
    const oversized = await provider.search({ text: 'x'.repeat(257) }, searchContext())
    assert.equal(requests.length, 0)
    assert.ok(empty.diagnostics.some(item => item.code === 'github_empty_query'))
    assert.ok(oversized.diagnostics.some(item => item.code === 'github_query_too_long'))
  })
})
