import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { createSiteProvider, DEFAULT_SITE_PROVIDER_ID, SITE_PROVIDER_ID } from '../../dist/src/providers/site/index.js'
import { stableId } from '../../dist/src/util.js'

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

function context(config = {}, signal = new AbortController().signal) {
  return { signal, now: new Date(), requestId: 'site-test', config }
}

function sitemap(urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      ${urls.map(url => `<url><loc>${url}</loc></url>`).join('')}
    </urlset>`
}

function sendXml(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/xml; charset=utf-8' })
  response.end(body)
}

function sendHtml(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
  response.end(body)
}

function requiredEvidenceFields(item) {
  for (const field of ['id', 'provider', 'kind', 'title', 'url', 'snippet', 'score', 'citations', 'metadata']) {
    assert.ok(Object.hasOwn(item, field), `missing ${field}`)
  }
}

test('site provider fetches sitemap pages, extracts text, and returns stable evidence', async t => {
  let pageHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`, `${base}/api/config`]))
      return
    }
    if (url.pathname === '/guide/install') {
      pageHits += 1
      sendHtml(response, `<!doctype html><html><head><title>Install &amp; Setup</title>
        <style>body { color: red }</style></head><body>
        <nav>navigation noise</nav><main><h1>Install guide</h1>
        <p>Install the package with npm. Configuration comes later.</p>
        <script>script noise</script></main></body></html>`)
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install', kinds: ['site'], limit: 10 }, context())

  assert.equal(DEFAULT_SITE_PROVIDER_ID, SITE_PROVIDER_ID)
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(pageHits, 1)
  assert.equal(item.provider, 'site')
  assert.equal(item.kind, 'site')
  assert.equal(item.title, 'Install & Setup')
  assert.equal(item.url, `${base}/guide/install`)
  assert.equal(item.id, stableId('site', item.url))
  assert.match(item.content, /Install guide/)
  assert.match(item.content, /Install the package with npm/)
  assert.doesNotMatch(item.content, /navigation noise|script noise|color: red/)
  assert.equal(item.citations.length, 1)
  assert.equal(item.citations[0].quote, item.snippet)
  assert.equal(item.content.slice(item.citations[0].start, item.citations[0].end), item.citations[0].quote)
  assert.equal(item.metadata.contentExtracted, undefined)
  assert.equal(item.metadata.extractor, 'stdlib-html-v1')
  requiredEvidenceFields(item)

  const again = await provider.search({ text: 'install' }, context())
  assert.equal(again.items[0].id, item.id)

  const withoutContent = await provider.search(
    { text: 'install', filters: { includeContent: false } },
    context(),
  )
  assert.equal(withoutContent.items[0].content, undefined)
  assert.equal(withoutContent.items[0].citations.length, 1)
})

test('site provider returns public-IP evidence and blocks evil.example redirects', async t => {
  let evilFetches = 0
  const origin = 'https://93.184.216.34'
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input))
    if (url.hostname === 'evil.example') {
      evilFetches += 1
      throw new Error('evil host must not be fetched')
    }
    if (url.origin === origin && url.pathname === '/sitemap.xml') {
      return new Response(sitemap([
        `${origin}/guide/install`,
        `${origin}/redirect`,
      ]), { status: 200, headers: { 'content-type': 'application/xml' } })
    }
    if (url.origin === origin && url.pathname === '/guide/install') {
      return new Response('<html><head><title>Install</title></head><body><p>Install the documented package.</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    }
    if (url.origin === origin && url.pathname === '/redirect') {
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } })
    }
    throw new Error(`unexpected fetch: ${url.toString()}`)
  })
  const provider = createSiteProvider({
    domains: ['93.184.216.34'],
    sitemaps: [`${origin}/sitemap.xml`],
  })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, `${origin}/guide/install`)
  assert.equal(evilFetches, 0)
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_page_redirect_blocked'))
})

test('site provider returns an empty result with a useful diagnostic when no page matches', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/api/config`]))
      return
    }
    if (url.pathname === '/api/config') {
      sendHtml(response, '<html><head><title>Configuration</title></head><body><p>Configuration reference only.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_no_results'))
})

test('site provider follows sitemap indexes, decodes XML, and filters URL scope', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/docs/sitemap.xml') {
      sendXml(response, `<?xml version="1.0"?>
        <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sitemap><loc>${base}/docs/pages.xml</loc></sitemap>
          <sitemap><loc>https://outside.example/sitemap.xml</loc></sitemap>
        </sitemapindex>`)
      return
    }
    if (url.pathname === '/docs/pages.xml') {
      sendXml(response, `<?xml version="1.0"?>
        <sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sm:url><sm:loc><![CDATA[${base}/docs/install?utm_source=news&lang=en]]></sm:loc><sm:lastmod>2026-01-02</sm:lastmod></sm:url>
          <sm:url><sm:loc>${base}/private/install</sm:loc></sm:url>
        </sm:urlset>`)
      return
    }
    if (url.pathname === '/docs/install') {
      sendHtml(response, '<html><head><title>Install</title></head><body><p>Install this documented package.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({
    allowInsecureLocalhost: true,
    urls: [`${base}/docs/`],
    sitemaps: [`${base}/docs/sitemap.xml`],
  })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, `${base}/docs/install?lang=en`)
  assert.equal(result.items[0].metadata.lastmod, '2026-01-02')
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_scope_filtered' && entry.metadata?.skipped === 2))
})

test('site provider discovers sitemaps declared in robots.txt', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, 'not found', 404)
      return
    }
    if (url.pathname === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(`User-agent: *\nAllow: /\nSitemap: ${base}/custom.xml\n`)
      return
    }
    if (url.pathname === '/custom.xml') {
      sendXml(response, sitemap([`${base}/docs/install`]))
      return
    }
    if (url.pathname === '/docs/') {
      sendHtml(response, '<html><head><title>Docs home</title></head><body><p>Documentation home.</p></body></html>')
      return
    }
    if (url.pathname === '/docs/install') {
      sendHtml(response, '<html><head><title>Install</title></head><body><p>Install the library.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, urls: [`${base}/docs/`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, `${base}/docs/install`)
})

test('site provider blocks redirects outside the allowlist before following them', async t => {
  let redirectHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`]))
      return
    }
    if (url.pathname === '/guide/install') {
      redirectHits += 1
      response.writeHead(302, { location: 'https://evil.example/steal' })
      response.end()
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(redirectHits, 1)
  assert.deepEqual(result.items, [])
  const blocked = result.diagnostics.find(entry => entry.code === 'site_page_redirect_blocked')
  assert.ok(blocked)
  assert.equal(blocked.metadata.redirectTo, 'https://evil.example/steal')
})

test('site provider follows redirects that remain inside the allowlist', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/old-install`]))
      return
    }
    if (url.pathname === '/old-install') {
      response.writeHead(302, { location: '/new-install' })
      response.end()
      return
    }
    if (url.pathname === '/new-install') {
      sendHtml(response, '<html><head><title>Install</title></head><body><p>Install after redirect.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, `${base}/new-install`)
  assert.equal(result.items[0].metadata.redirected, true)
  assert.deepEqual(result.items[0].metadata.redirectChain, [`${base}/old-install`, `${base}/new-install`])
})

test('site provider reports sitemap timeouts without hanging', async t => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => {
      if (!response.destroyed) sendXml(response, sitemap([`${base}/guide/install`]))
    }, 150)
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`], timeoutMs: 20 })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_sitemap_timeout'))
})

test('site provider honors an external AbortSignal', async t => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => {
      if (!response.destroyed) sendXml(response, sitemap([`${base}/guide/install`]))
    }, 150)
  })
  const controller = new AbortController()
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`], timeoutMs: 1_000 })
  const pending = provider.search({ text: 'install' }, context({}, controller.signal))
  setTimeout(() => controller.abort(), 10)
  const result = await pending

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_sitemap_aborted'))
})

test('site provider reports malformed sitemap XML as a format error', async t => {
  const base = await startServer(t, (_request, response) => {
    sendXml(response, '<urlset><url><loc>https://docs.example.com/install</url></urlset>')
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_sitemap_invalid'))
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_no_results'))
})

test('site provider caps response bodies before parsing', async t => {
  const base = await startServer(t, (_request, response) => {
    const body = 'x'.repeat(2_048)
    response.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(Buffer.byteLength(body)) })
    response.end(body)
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`], maxResponseBytes: 1_024 })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_sitemap_response_too_large'))
})

test('site provider isolates upstream HTTP errors', async t => {
  const base = await startServer(t, (_request, response) => {
    sendXml(response, 'upstream failed', 503)
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  const error = result.diagnostics.find(entry => entry.code === 'site_sitemap_http_error')
  assert.ok(error)
  assert.equal(error.metadata.status, 503)
})

test('site provider accepts per-search context configuration', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`]))
      return
    }
    if (url.pathname === '/guide/install') {
      sendHtml(response, '<html><head><title>Install</title></head><body><p>Install from context config.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createSiteProvider({ allowInsecureLocalhost: true })
  const result = await provider.search({ text: 'install' }, context({ site: { sitemaps: [`${base}/sitemap.xml`] } }))

  assert.equal(result.items.length, 1)
  requiredEvidenceFields(result.items[0])
  assert.equal(result.items[0].id, stableId('site', result.items[0].url))
})

test('site provider never lets query.filters.domains create an allowlist', async t => {
  const fetched = []
  t.mock.method(globalThis, 'fetch', async input => {
    fetched.push(String(input))
    return new Response('', { status: 404 })
  })

  for (const domain of ['evil.example', '127.0.0.1']) {
    fetched.length = 0
    const provider = createSiteProvider({ allowInsecureLocalhost: true })
    const result = await provider.search({ text: 'install', filters: { domains: [domain] } }, context())

    assert.deepEqual(fetched, [], `query must not cause a fetch to ${domain}`)
    assert.deepEqual(result.items, [])
    assert.ok(result.diagnostics.some(entry => entry.code === 'site_allowlist_required'))
  }
})

test('site provider allows localhost HTTP only through the operator option', async t => {
  let hits = 0
  const base = await startServer(t, (request, response) => {
    hits += 1
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`]))
      return
    }
    if (url.pathname === '/guide/install') {
      sendHtml(response, '<html><head><title>Install</title></head><body><p>Install from localhost.</p></body></html>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  const localhostSitemap = `${base.replace('127.0.0.1', 'localhost')}/sitemap.xml`

  const blocked = await createSiteProvider({ sitemaps: [localhostSitemap] })
    .search({ text: 'install' }, context())
  assert.equal(hits, 0)
  assert.deepEqual(blocked.items, [])
  assert.ok(blocked.diagnostics.some(entry => entry.code === 'site_sitemap_redirect_blocked'))

  const contextOverride = await createSiteProvider({ sitemaps: [`${base}/sitemap.xml`] })
    .search({ text: 'install' }, context({ site: { allowInsecureLocalhost: true } }))
  assert.equal(hits, 0)
  assert.deepEqual(contextOverride.items, [])
  assert.ok(contextOverride.diagnostics.some(entry => entry.code === 'site_sitemap_redirect_blocked'))

  const allowed = await createSiteProvider({ allowInsecureLocalhost: true, sitemaps: [`${base}/sitemap.xml`] })
    .search({ text: 'install' }, context())
  assert.ok(hits > 0)
  assert.equal(allowed.items.length, 1)
})

test('site provider blocks non-public addresses before fetch', async t => {
  let fetchCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1
    return new Response('', { status: 404 })
  })
  const blockedHosts = [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '100.100.100.200',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.0.0.192',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[fc00::1]',
    '[fe80::1]',
    '[ff02::1]',
  ]

  for (const host of blockedHosts) {
    fetchCalls = 0
    const provider = createSiteProvider({ sitemaps: [`https://${host}/sitemap.xml`] })
    const result = await provider.search({ text: 'install' }, context())

    assert.equal(fetchCalls, 0, `blocked address must not be fetched: ${host}`)
    assert.deepEqual(result.items, [])
    assert.ok(result.diagnostics.some(entry => entry.code === 'site_sitemap_redirect_blocked'), host)
  }
})

test('site provider keeps private and metadata addresses blocked even with localhost test mode', async t => {
  let fetchCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1
    return new Response('', { status: 404 })
  })
  const blockedHosts = ['10.0.0.1', '169.254.169.254', '[fd00::1]']

  for (const host of blockedHosts) {
    fetchCalls = 0
    const provider = createSiteProvider({
      allowInsecureLocalhost: true,
      sitemaps: [`https://${host}/sitemap.xml`],
    })
    const result = await provider.search({ text: 'install' }, context())

    assert.equal(fetchCalls, 0, `localhost test mode must not allow ${host}`)
    assert.deepEqual(result.items, [])
    assert.ok(result.diagnostics.some(entry => entry.code === 'site_sitemap_redirect_blocked'), host)
  }
})

test('site provider revalidates redirect targets against network policy', async t => {
  const origin = 'https://93.184.216.34'
  const fetched = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input))
    fetched.push(url.toString())
    if (url.origin === origin && url.pathname === '/sitemap.xml') {
      return new Response(sitemap([`${origin}/guide/install`]), {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      })
    }
    if (url.origin === origin && url.pathname === '/guide/install') {
      return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/steal' } })
    }
    throw new Error(`unexpected fetch: ${url.toString()}`)
  })
  const provider = createSiteProvider({
    domains: ['93.184.216.34', '127.0.0.1'],
    sitemaps: [`${origin}/sitemap.xml`],
  })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(fetched, [`${origin}/sitemap.xml`, `${origin}/guide/install`])
  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'site_page_redirect_blocked'))
})
