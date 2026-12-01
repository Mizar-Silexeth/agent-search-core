import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCrawler, crawlUrl, parseRobots } from '../dist/src/crawler/index.js'

async function startServer(t, handler) {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(error => {
      if (!response.headersSent) response.writeHead(500)
      response.end(String(error))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  return `http://127.0.0.1:${address.port}`
}

function sendHtml(response, body, status = 200, headers = {}) {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  response.end(body)
}

function sendText(response, body, status = 200, headers = {}) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers })
  response.end(body)
}

function closeCrawler(t, crawler) {
  t.after(() => crawler.close())
}

test('crawler fetches, extracts, follows links, and records stable content hashes', async t => {
  let pageHits = 0
  let childHits = 0
  let robotsHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/robots.txt') {
      robotsHits += 1
      sendText(response, 'User-agent: *\nAllow: /\n')
      return
    }
    if (url.pathname === '/page') {
      pageHits += 1
      sendHtml(response, `<html lang="en"><head><title>Alpha &amp; Beta</title></head><body>
        <nav>navigation noise</nav><main><h1>Alpha guide</h1><p>Deterministic crawler content for testing.</p>
        <a href="/child">Child</a><script>script noise</script></main></body></html>`)
      return
    }
    if (url.pathname === '/child') {
      childHits += 1
      sendHtml(response, '<html><head><title>Child</title></head><body><p>Child page content.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    followLinks: true,
    maxDepth: 1,
  })
  closeCrawler(t, crawler)

  const result = await crawler.crawl([`${base}/page`])
  assert.equal(result.documents.length, 2)
  assert.equal(pageHits, 1)
  assert.equal(childHits, 1)
  assert.equal(robotsHits, 1)
  assert.equal(result.stats.indexed, 2)
  assert.equal(result.stats.fetched, 2)
  const alpha = result.documents.find(document => document.url === `${base}/page`)
  assert.ok(alpha)
  assert.equal(alpha.title, 'Alpha & Beta')
  assert.equal(alpha.language, 'en')
  assert.match(alpha.content, /Deterministic crawler content/)
  assert.doesNotMatch(alpha.content, /navigation noise|script noise/)
  assert.match(alpha.contentHash, /^[0-9a-f]{64}$/)
  assert.equal(alpha.citations.length, 1)
  assert.equal(alpha.content.slice(alpha.citations[0].start, alpha.citations[0].end), alpha.citations[0].quote)
  assert.equal(crawler.stats().indexed, 2)
})

test('module-level crawlUrl supports the CLI/MCP single-URL adapter', async t => {
  const base = await startServer(t, (_request, response) => {
    sendHtml(response, '<html><title>Adapter</title><body>Single URL adapter content.</body></html>')
  })
  const result = await crawlUrl(`${base}/page`, {
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
  })

  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].title, 'Adapter')
})

test('crawler obeys robots disallow before requesting the page', async t => {
  let pageHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/robots.txt') {
      sendText(response, 'User-agent: *\nDisallow: /private/\n')
      return
    }
    if (url.pathname === '/private/page') {
      pageHits += 1
      sendHtml(response, '<html><title>Private</title><body>must not be fetched</body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const crawler = createCrawler({ allowInsecureLocalhost: true, perHostDelayMs: 0 })
  closeCrawler(t, crawler)

  const result = await crawler.crawl([`${base}/private/page`])
  assert.equal(pageHits, 0)
  assert.deepEqual(result.documents, [])
  assert.equal(result.items[0]?.state, 'blocked')
  assert.equal(result.stats.blocked, 1)
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_robots_blocked'))
})

test('crawler blocks loopback and private addresses before fetch by default', async t => {
  let fetchCalls = 0
  const fetchImpl = async () => {
    fetchCalls += 1
    return new Response('', { status: 404 })
  }
  const crawler = createCrawler({ fetchImpl, perHostDelayMs: 0 })
  closeCrawler(t, crawler)

  for (const seed of ['http://127.0.0.1/secret', 'http://10.0.0.1/secret', 'http://169.254.169.254/latest/meta-data']) {
    fetchCalls = 0
    const result = await crawler.crawl([seed])
    assert.equal(fetchCalls, 0, seed)
    assert.deepEqual(result.documents, [])
    assert.equal(result.items[0]?.state, 'blocked')
    assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_redirect_blocked'))
  }
})

test('crawler follows in-scope redirects and revalidates private redirect targets', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/robots.txt') {
      sendText(response, 'User-agent: *\nAllow: /\n')
      return
    }
    if (url.pathname === '/start') {
      response.writeHead(302, { location: '/final' })
      response.end()
      return
    }
    if (url.pathname === '/final') {
      sendHtml(response, '<html><title>Final</title><body>Final redirect content.</body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const crawler = createCrawler({ allowInsecureLocalhost: true, perHostDelayMs: 0 })
  closeCrawler(t, crawler)
  const allowed = await crawler.crawl([`${base}/start`])
  assert.equal(allowed.documents.length, 1)
  assert.equal(allowed.documents[0].finalUrl, `${base}/final`)
  assert.equal(allowed.documents[0].metadata.redirected, true)

  const fetched = []
  const guarded = createCrawler({
    perHostDelayMs: 0,
    fetchImpl: async input => {
      const url = new URL(String(input))
      fetched.push(url.toString())
      if (url.origin === 'https://93.184.216.34' && url.pathname === '/robots.txt') {
        return new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } })
      }
      if (url.origin === 'https://93.184.216.34' && url.pathname === '/start') {
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/steal' } })
      }
      throw new Error(`unexpected fetch: ${url.toString()}`)
    },
  })
  closeCrawler(t, guarded)
  const blocked = await guarded.crawl(['https://93.184.216.34/start'])
  assert.deepEqual(fetched, ['https://93.184.216.34/robots.txt', 'https://93.184.216.34/start'])
  assert.deepEqual(blocked.documents, [])
  assert.equal(blocked.items[0]?.state, 'blocked')
  assert.ok(blocked.diagnostics.some(entry => entry.code === 'crawl_redirect_blocked'))
})

test('crawler enforces timeouts without hanging', async t => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => {
      if (!response.destroyed) sendHtml(response, '<html><title>Late</title><body>late</body></html>')
    }, 150)
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    timeoutMs: 20,
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/late`])

  assert.deepEqual(result.documents, [])
  assert.equal(result.items[0]?.state, 'failed')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_timeout'))
})

test('crawler caps response bodies before extraction', async t => {
  const base = await startServer(t, (_request, response) => {
    sendHtml(response, `<html><title>Large</title><body>${'x'.repeat(2_048)}</body></html>`)
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    maxResponseBytes: 1_024,
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/large`])

  assert.deepEqual(result.documents, [])
  assert.equal(result.items[0]?.state, 'failed')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_response_too_large'))
})

test('crawler deduplicates identical content hashes across URLs', async t => {
  const base = await startServer(t, (request, response) => {
    sendHtml(response, '<html><title>Same</title><body><p>Identical body text.</p></body></html>')
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/a`, `${base}/b`])

  assert.equal(result.documents.length, 1)
  assert.equal(result.stats.indexed, 1)
  assert.equal(result.stats.duplicates, 1)
  assert.equal(result.items.filter(item => item.state === 'duplicate').length, 1)
})

test('crawler supports incremental skip and conditional 304 refresh', async t => {
  let pageHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/robots.txt') {
      sendText(response, 'User-agent: *\nAllow: /\n')
      return
    }
    if (url.pathname === '/page') {
      pageHits += 1
      if (request.headers['if-none-match'] === '"v1"') {
        response.writeHead(304, { etag: '"v1"' })
        response.end()
        return
      }
      sendHtml(response, '<html><title>Incremental</title><body>Incremental body.</body></html>', 200, { etag: '"v1"' })
      return
    }
    response.writeHead(404)
    response.end()
  })
  const crawler = createCrawler({ allowInsecureLocalhost: true, perHostDelayMs: 0, followLinks: false })
  closeCrawler(t, crawler)

  const first = await crawler.crawl([`${base}/page`])
  assert.equal(first.documents.length, 1)
  assert.equal(pageHits, 1)

  const second = await crawler.crawl([`${base}/page`])
  assert.deepEqual(second.documents, [])
  assert.equal(second.items[0]?.state, 'skipped')
  assert.equal(pageHits, 1)

  const refreshed = await crawler.crawl([`${base}/page`], { force: true })
  assert.deepEqual(refreshed.documents, [])
  assert.equal(refreshed.items[0]?.state, 'not-modified')
  assert.equal(refreshed.stats.notModified, 1)
  assert.equal(pageHits, 2)
})

test('crawler rate-limits requests per host', async t => {
  const starts = []
  const base = await startServer(t, (_request, response) => {
    sendHtml(response, '<html><title>rate limit</title><body>rate limit body</body></html>')
  })
  const originalFetch = globalThis.fetch
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 80,
    concurrency: 2,
    respectRobots: false,
    followLinks: false,
    fetchImpl: async (...args) => {
      starts.push(Date.now())
      return originalFetch(...args)
    },
  })
  closeCrawler(t, crawler)
  await crawler.crawl([`${base}/a`, `${base}/b`])

  assert.equal(starts.length, 2)
  assert.ok(starts[1] - starts[0] >= 50, `expected per-host delay, got ${starts[1] - starts[0]}ms`)
})

test('crawler frontier persists across reopen', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-search-crawler-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const dbPath = join(directory, 'frontier.sqlite')
  let hits = 0
  const base = await startServer(t, (_request, response) => {
    hits += 1
    sendHtml(response, '<html><title>Persisted</title><body>Persisted body.</body></html>')
  })
  const first = createCrawler({
    dbPath,
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
  })
  const firstResult = await first.crawl([`${base}/page`])
  first.close()
  assert.equal(firstResult.documents.length, 1)
  assert.equal(hits, 1)

  const second = createCrawler({
    dbPath,
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
  })
  closeCrawler(t, second)
  assert.equal(second.stats().indexed, 1)
  const secondResult = await second.crawl([`${base}/page`])
  assert.deepEqual(secondResult.documents, [])
  assert.equal(secondResult.items[0]?.state, 'skipped')
  assert.equal(hits, 1)
})

test('browser rendering is disabled by default even when a renderer is injected', async t => {
  let rendererCalls = 0
  const base = await startServer(t, (_request, response) => {
    sendHtml(response, '<html><title>Static</title><body>Static fast path.</body></html>')
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    renderer: {
      async render() {
        rendererCalls += 1
        return { html: '<html><title>Browser</title><body>Browser content.</body></html>', finalUrl: `${base}/page` }
      },
    },
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/page`])

  assert.equal(rendererCalls, 0)
  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].metadata.renderer, 'static')
})

test('crawler uses an injected browser renderer when explicitly enabled', async t => {
  let staticHits = 0
  const validated = []
  const base = await startServer(t, (_request, response) => {
    staticHits += 1
    sendHtml(response, '<html><title>Shell</title><body><div id="root"></div></body></html>')
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    render: true,
    renderer: {
      async render(request) {
        validated.push(request.url)
        await request.validateUrl(new URL(request.url))
        return {
          html: '<html><head><title>Rendered</title></head><body><p>JavaScript rendered content.</p></body></html>',
          finalUrl: `${base}/rendered`,
        }
      },
    },
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/page`])

  assert.equal(staticHits, 0)
  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].title, 'Rendered')
  assert.match(result.documents[0].content, /JavaScript rendered content/)
  assert.equal(result.documents[0].metadata.renderer, 'browser')
  assert.deepEqual(validated, [`${base}/page`])
})

test('crawler falls back to static HTTP when browser rendering fails', async t => {
  let staticHits = 0
  const base = await startServer(t, (_request, response) => {
    staticHits += 1
    sendHtml(response, '<html><title>Fallback</title><body>Static fallback content.</body></html>')
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    render: true,
    renderer: {
      async render() {
        throw new Error('browser crashed')
      },
    },
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/page`])

  assert.equal(staticHits, 1)
  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].metadata.renderer, 'static')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_browser_render_failed'))
})

test('crawler enforces browser timeout and falls back to static HTTP', async t => {
  const base = await startServer(t, (_request, response) => {
    sendHtml(response, '<html><title>Timeout fallback</title><body>Static after browser timeout.</body></html>')
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    render: true,
    browserTimeoutMs: 10,
    renderer: {
      async render() {
        await new Promise(resolve => setTimeout(resolve, 100))
        return { html: '<html><title>Late</title><body>late browser</body></html>', finalUrl: `${base}/page` }
      },
    },
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/page`])

  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].metadata.renderer, 'static')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_browser_render_failed'))
})

test('crawler enforces rendered body limits and falls back to static HTTP', async t => {
  const base = await startServer(t, (_request, response) => {
    sendHtml(response, '<html><title>Small</title><body>small static body</body></html>')
  })
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    render: true,
    maxResponseBytes: 1_024,
    renderer: {
      async render() {
        return { html: `<html><body>${'x'.repeat(2_048)}</body></html>`, finalUrl: `${base}/page` }
      },
    },
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${base}/page`])

  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].metadata.renderer, 'static')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_browser_render_failed'))
})

test('crawler cancels browser rendering without static fallback on external abort', async t => {
  let staticHits = 0
  const base = await startServer(t, (_request, response) => {
    staticHits += 1
    sendHtml(response, '<html><title>Static</title><body>static</body></html>')
  })
  const controller = new AbortController()
  const crawler = createCrawler({
    allowInsecureLocalhost: true,
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    render: true,
    renderer: {
      async render(request) {
        await new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        })
        return { html: '', finalUrl: request.url }
      },
    },
  })
  closeCrawler(t, crawler)
  const pending = crawler.crawl([`${base}/page`], { signal: controller.signal })
  setTimeout(() => controller.abort(new Error('cancel browser')), 10)
  const result = await pending

  assert.equal(staticHits, 0)
  assert.deepEqual(result.documents, [])
  assert.equal(result.items[0]?.state, 'failed')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_aborted'))
})

test('crawler revalidates browser redirect targets against SSRF policy', async t => {
  const fetched = []
  const origin = 'https://93.184.216.34'
  const crawler = createCrawler({
    perHostDelayMs: 0,
    respectRobots: false,
    followLinks: false,
    render: true,
    fetchImpl: async input => {
      const url = new URL(String(input))
      fetched.push(url.toString())
      return new Response('<html><title>Static public</title><body>Public static fallback.</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    },
    renderer: {
      async render(request) {
        await request.validateUrl(new URL('http://127.0.0.1/steal'))
        return { html: '<html><title>Bad</title><body>bad</body></html>', finalUrl: request.url }
      },
    },
  })
  closeCrawler(t, crawler)
  const result = await crawler.crawl([`${origin}/page`])

  assert.deepEqual(fetched, [`${origin}/page`])
  assert.equal(result.documents.length, 1)
  assert.equal(result.documents[0].metadata.renderer, 'static')
  assert.ok(result.diagnostics.some(entry => entry.code === 'crawl_browser_render_failed'))
})

test('robots matcher implements longest match, allow tie-break, wildcard, and end anchor', () => {
  const robots = parseRobots(`User-agent: *
Disallow: /
Allow: /public/
Disallow: /public/private/
Disallow: *.json$
Allow: /public/private/open.json
`, 'agent-search-core-crawler/0.1')

  assert.equal(robots.isAllowed(new URL('https://example.com/public/page')), true)
  assert.equal(robots.isAllowed(new URL('https://example.com/public/private/secret')), false)
  assert.equal(robots.isAllowed(new URL('https://example.com/public/private/open.json')), true)
  assert.equal(robots.isAllowed(new URL('https://example.com/data.json')), false)
  assert.equal(robots.isAllowed(new URL('https://example.com/data.json?x=1')), false)
})
