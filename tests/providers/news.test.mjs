import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  DEFAULT_NEWS_PROVIDER_ID,
  createNewsProvider,
} from '../../dist/src/providers/news/index.js'
import { stableId } from '../../dist/src/util.js'

const NOW = new Date('2024-01-02T00:00:00.000Z')

function context(config = {}, overrides = {}) {
  return {
    signal: new AbortController().signal,
    now: NOW,
    requestId: 'news-test',
    config,
    ...overrides,
  }
}

async function startServer(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address !== null && typeof address !== 'string')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  })
  return `http://127.0.0.1:${address.port}`
}

function rssFixture() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Mock News Feed</title>
    <link>https://example.com/</link>
    <item>
      <title>TypeScript compiler release</title>
      <link>https://example.com/typescript?utm_source=feed</link>
      <description><![CDATA[<p>New compiler details and performance work.</p>]]></description>
      <pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Sports result</title>
      <link>https://example.com/sports</link>
      <description>A sports story that should not match.</description>
      <pubDate>Mon, 01 Jan 2024 11:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`
}

function atomFixture() {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Mock Atom Feed</title>
  <entry>
    <title>Atom alpha release</title>
    <link href="https://example.com/atom/alpha" rel="alternate"/>
    <updated>2024-01-01T12:00:00Z</updated>
    <summary>Alpha summary.</summary>
    <author><name>Bob</name><email>bob@example.com</email></author>
  </entry>
  <entry>
    <title>Atom beta release</title>
    <link href="https://example.com/atom/beta"/>
    <published>2023-12-31T12:00:00Z</published>
    <summary>Beta summary.</summary>
  </entry>
</feed>`
}

test('RSS fixture returns only the title match and preserves required evidence fields', async (t) => {
  const base = await startServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/rss+xml' })
    response.end(rssFixture())
  })
  const feedUrl = `${base}/rss`
  const provider = createNewsProvider()
  const result = await provider.search(
    { text: 'TypeScript', kinds: ['news'] },
    context({ feeds: [{ url: feedUrl }] }),
  )

  assert.equal(provider.id, DEFAULT_NEWS_PROVIDER_ID)
  assert.deepEqual(provider.kinds, ['news'])
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.provider, 'news')
  assert.equal(item.kind, 'news')
  assert.equal(item.title, 'TypeScript compiler release')
  assert.equal(item.url, 'https://example.com/typescript')
  assert.equal(item.id, stableId('news', item.url))
  assert.equal(item.publishedAt, '2024-01-01T10:00:00.000Z')
  assert.equal(item.metadata.sourceFeed, feedUrl)
  assert.equal(item.metadata.sourceFeedTitle, 'Mock News Feed')
  assert.equal(item.metadata.format, 'rss2')
  assert.match(item.snippet, /compiler details/)
  assert.equal(item.citations.length, 1)
  assert.equal(item.citations[0].quote, item.content.slice(0, item.citations[0].end))
  assert.ok(item.score > 0)
})

test('Atom entries honor inclusive date filters', async (t) => {
  const base = await startServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/atom+xml' })
    response.end(atomFixture())
  })
  const result = await createNewsProvider().search(
    { text: '', filters: { since: '2024-01-01', until: '2024-01-01' } },
    context({ feeds: [`${base}/atom`] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].title, 'Atom alpha release')
  assert.equal(result.items[0].publishedAt, '2024-01-01T12:00:00.000Z')
  assert.equal(result.items[0].metadata.format, 'atom')
  assert.equal(result.items[0].author, 'Bob bob@example.com')

  const maxAge = await createNewsProvider().search(
    { text: '', filters: { maxAgeDays: 1 } },
    context({ feeds: [`${base}/atom`] }),
  )
  assert.deepEqual(maxAge.items.map((item) => item.title), ['Atom alpha release'])
})

test('canonical URL dedupe merges source feeds', async (t) => {
  const base = await startServer(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'application/rss+xml' })
    if (request.url === '/one') {
      response.end(`<rss version="2.0"><channel><title>Feed One</title><item><title>Shared story</title><link>https://example.com/shared?utm_source=one</link><description>First copy.</description></item></channel></rss>`)
      return
    }
    response.end(`<rss version="2.0"><channel><title>Feed Two</title><item><title>Shared story</title><link>https://example.com/shared#section</link><description>A longer second copy of the shared story.</description></item></channel></rss>`)
  })
  const result = await createNewsProvider().search(
    { text: '' },
    context({ feeds: [`${base}/one`, `${base}/two`] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, 'https://example.com/shared')
  assert.equal(result.items[0].content, 'A longer second copy of the shared story.')
  assert.equal(result.items[0].snippet, 'A longer second copy of the shared story.')
  assert.equal(result.items[0].citations.length, 1)
  assert.equal(result.items[0].citations[0].quote, result.items[0].content)
  assert.equal(
    result.items[0].content.slice(result.items[0].citations[0].start, result.items[0].citations[0].end),
    result.items[0].citations[0].quote,
  )
  assert.deepEqual(
    result.items[0].metadata.sourceFeeds.map((feed) => feed.url),
    [`${base}/one`, `${base}/two`],
  )
})

test('empty query matches return an empty result with a useful diagnostic', async (t) => {
  const base = await startServer(t, (_request, response) => response.end(rssFixture()))
  const result = await createNewsProvider().search(
    { text: 'no-such-term' },
    context({ feeds: [`${base}/rss`] }),
  )

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some((entry) => entry.code === 'no_matches'))
})

test('upstream HTTP errors are isolated and reported', async (t) => {
  const base = await startServer(t, (_request, response) => {
    response.writeHead(503, 'Service Unavailable')
    response.end('unavailable')
  })
  const result = await createNewsProvider().search(
    { text: '' },
    context({ feeds: [`${base}/rss`] }),
  )

  assert.deepEqual(result.items, [])
  const failure = result.diagnostics.find((entry) => entry.code === 'http_error')
  assert.ok(failure)
  assert.equal(failure.level, 'error')
  assert.equal(failure.metadata.status, 503)
})

test('feed timeout aborts a slow local response', async (t) => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/rss+xml' })
      response.end(rssFixture())
    }, 200)
  })
  const result = await createNewsProvider({ timeoutMs: 20 }).search(
    { text: '' },
    context({ feeds: [`${base}/slow`] }),
  )

  assert.deepEqual(result.items, [])
  const failure = result.diagnostics.find((entry) => entry.code === 'timeout')
  assert.ok(failure)
  assert.equal(failure.level, 'error')
})

test('external AbortSignal cancels feed fetching', async (t) => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => response.end(rssFixture()), 100)
  })
  const controller = new AbortController()
  const pending = createNewsProvider().search(
    { text: '' },
    context({ feeds: [`${base}/rss`] }, { signal: controller.signal }),
  )
  controller.abort()
  const result = await pending

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some((entry) => entry.code === 'aborted'))
})

test('malformed XML and unsupported feed roots produce diagnostics', async (t) => {
  const base = await startServer(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'application/xml' })
    response.end(request.url === '/malformed' ? '<rss version="2.0"><channel>' : '<html><body>not a feed</body></html>')
  })
  const provider = createNewsProvider()
  const malformed = await provider.search({ text: '' }, context({ feeds: [`${base}/malformed`] }))
  const unsupported = await provider.search({ text: '' }, context({ feeds: [`${base}/html`] }))

  assert.deepEqual(malformed.items, [])
  assert.ok(malformed.diagnostics.some((entry) => entry.code === 'malformed_xml'))
  assert.deepEqual(unsupported.items, [])
  assert.ok(unsupported.diagnostics.some((entry) => entry.code === 'unsupported_feed'))
})

test('streaming response size is capped', async (t) => {
  const base = await startServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/rss+xml' })
    response.write(`<rss version="2.0"><channel><title>${'x'.repeat(2048)}</title></channel></rss>`)
    response.end()
  })
  const result = await createNewsProvider({ maxResponseBytes: 1024 }).search(
    { text: '' },
    context({ feeds: [`${base}/large`] }),
  )

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some((entry) => entry.code === 'response_too_large'))
})

test('redirects are followed while the configured source feed is preserved', async (t) => {
  const base = await startServer(t, (request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/rss' })
      response.end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/rss+xml' })
    response.end(rssFixture())
  })
  const configuredUrl = `${base}/redirect`
  const result = await createNewsProvider().search(
    { text: 'TypeScript' },
    context({ feeds: [configuredUrl] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].metadata.sourceFeed, configuredUrl)
  assert.equal(result.items[0].metadata.feedResponseUrl, `${base}/rss`)
})

test('missing feed configuration is a valid empty provider result', async () => {
  const result = await createNewsProvider().search({ text: '' }, context())
  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some((entry) => entry.code === 'no_feeds'))
})
