import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { createDocsProvider, DOCS_PROVIDER_ID } from '../../dist/src/providers/docs/index.js'
import { stableId } from '../../dist/src/util.js'

async function startServer(t, handler) {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(error => {
      if (!response.headersSent) response.writeHead(500)
      response.end(String(error))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  return `http://127.0.0.1:${address.port}`
}

function context(config = {}, signal = new AbortController().signal) {
  return { signal, now: new Date(), requestId: 'docs-test', config }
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

test('docs provider filters a root sitemap by query and returns stable evidence', async t => {
  let pageHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`, `${base}/api/config`]))
      return
    }
    pageHits += 1
    response.writeHead(404)
    response.end()
  })
  const provider = createDocsProvider({ roots: [base] })
  const result = await provider.search({ text: 'install', kinds: ['docs'], limit: 10 }, context())

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.provider, DOCS_PROVIDER_ID)
  assert.equal(item.kind, 'docs')
  assert.equal(item.title, 'Install')
  assert.equal(item.url, `${base}/guide/install`)
  assert.equal(item.id, stableId(DOCS_PROVIDER_ID, item.url))
  assert.equal(item.content, undefined)
  assert.deepEqual(item.citations, [])
  assert.equal(item.metadata.contentExtracted, false)
  assert.equal(pageHits, 0)

  const again = await provider.search({ text: 'install' }, context())
  assert.equal(again.items[0].id, item.id)
})

test('docs provider optionally fetches and extracts readable text with verbatim citations', async t => {
  let pageHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`, `${base}/api/config`]))
      return
    }
    if (url.pathname === '/guide/install') {
      pageHits += 1
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><html><head><title>Install &amp; Setup</title>
        <style>body { color: red }</style></head><body>
        <nav>navigation noise</nav>
        <main><h1>Install guide</h1><p>Install the package with npm. Configuration comes later.</p>
        <script>script noise</script></main></body></html>`)
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createDocsProvider({ roots: [base], includeContent: true, maxPageFetches: 2 })
  const result = await provider.search({ text: 'install' }, context())
  const item = result.items[0]

  assert.equal(pageHits, 1)
  assert.equal(item.title, 'Install & Setup')
  assert.match(item.content, /Install guide/)
  assert.match(item.content, /Install the package with npm/)
  assert.doesNotMatch(item.content, /navigation noise|script noise|color: red/)
  assert.equal(item.metadata.contentExtracted, true)
  assert.equal(item.citations.length, 1)
  const citation = item.citations[0]
  assert.equal(citation.quote, item.snippet)
  assert.equal(item.content.slice(citation.start, citation.end), citation.quote)
  assert.equal(citation.locator, item.title)
})

test('docs provider excludes hidden element subtrees from extracted text', async t => {
  let pageHits = 0
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`]))
      return
    }
    if (url.pathname === '/guide/install') {
      pageHits += 1
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><html><head><title>Install &amp; Setup</title></head><body>
        <main><h1>Install guide</h1>
        <h2>Visible heading <span hidden>HIDDEN_HEADING_SECRET</span>after hidden span</h2>
        <div hidden><span>HIDDEN_ATTRIBUTE_SECRET</span><div>NESTED_HIDDEN_ATTRIBUTE_SECRET</div></div>
        <section aria-hidden="true"><p>ARIA_HIDDEN_SECRET</p></section>
        <section aria-hidden=true><p>UNQUOTED_ARIA_HIDDEN_SECRET</p></section>
        <p style="display: none">DISPLAY_NONE_SECRET</p>
        <p style=display:none>UNQUOTED_DISPLAY_NONE_SECRET</p>
        <p style="visibility: hidden">VISIBILITY_HIDDEN_SECRET</p>
        <p>Visible install instructions remain.</p>
        <input hidden>
        <p>Visible content after hidden void element remains.</p>
        </main></body></html>`)
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createDocsProvider({ roots: [base], includeContent: true, maxPageFetches: 1 })
  const result = await provider.search({ text: 'install' }, context())
  const item = result.items[0]

  assert.equal(pageHits, 1)
  assert.equal(item.metadata.contentExtracted, true)
  assert.match(item.content, /Visible heading after hidden span/)
  assert.match(item.content, /Visible install instructions remain\./)
  assert.match(item.content, /Visible content after hidden void element remains\./)
  assert.doesNotMatch(item.content, /HIDDEN_HEADING_SECRET|HIDDEN_ATTRIBUTE_SECRET|NESTED_HIDDEN_ATTRIBUTE_SECRET|ARIA_HIDDEN_SECRET|UNQUOTED_ARIA_HIDDEN_SECRET|DISPLAY_NONE_SECRET|UNQUOTED_DISPLAY_NONE_SECRET|VISIBILITY_HIDDEN_SECRET/)
})

test('docs provider follows sitemap indexes, decodes XML, canonicalizes URLs, and enforces scope', async t => {
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, `<?xml version="1.0"?>
        <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sitemap><loc>${base}/sitemap-pages.xml?x=1&amp;y=2</loc></sitemap>
          <sitemap><loc>https://outside.example/sitemap.xml</loc></sitemap>
        </sitemapindex>`)
      return
    }
    if (url.pathname === '/sitemap-pages.xml') {
      sendXml(response, `<?xml version="1.0"?>
        <sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
          <sm:url><sm:loc><![CDATA[${base}/guide/install?utm_source=news&lang=en]]></sm:loc><sm:lastmod>2026-01-02</sm:lastmod></sm:url>
          <sm:url><sm:loc>https://outside.example/guide/install</sm:loc></sm:url>
        </sm:urlset>`)
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createDocsProvider({ sitemaps: [`${base}/sitemap.xml`] })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].url, `${base}/guide/install?lang=en`)
  assert.equal(result.items[0].metadata.lastmod, '2026-01-02')
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_scope_filtered' && entry.metadata?.skipped === 2))
})

test('docs provider returns an empty result with a useful diagnostic when nothing matches', async t => {
  const base = await startServer(t, (_request, response) => {
    sendXml(response, sitemap([`${base}/api/config`]))
  })
  const provider = createDocsProvider({ roots: [base] })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_no_matches'))
})

test('docs provider reports sitemap timeouts without hanging', async t => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => sendXml(response, sitemap([`${base}/guide/install`])), 150)
  })
  const provider = createDocsProvider({ roots: [base], timeoutMs: 20 })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_sitemap_timeout'))
})

test('docs provider honors an external AbortSignal', async t => {
  const base = await startServer(t, (_request, response) => {
    setTimeout(() => sendXml(response, sitemap([`${base}/guide/install`])), 150)
  })
  const controller = new AbortController()
  const provider = createDocsProvider({ roots: [base], timeoutMs: 1_000 })
  const pending = provider.search({ text: 'install' }, context({}, controller.signal))
  setTimeout(() => controller.abort(), 10)
  const result = await pending

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_sitemap_aborted'))
})

test('docs provider reports malformed sitemap XML as a format error', async t => {
  const base = await startServer(t, (_request, response) => {
    sendXml(response, '<html><body>not a sitemap</body></html>')
  })
  const provider = createDocsProvider({ roots: [base] })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_invalid_sitemap'))
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_no_matches'))
})

test('docs provider caps response bodies before parsing', async t => {
  const base = await startServer(t, (_request, response) => {
    const body = 'x'.repeat(2_048)
    response.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(Buffer.byteLength(body)) })
    response.end(body)
  })
  const provider = createDocsProvider({ roots: [base], maxResponseBytes: 1_024 })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_sitemap_response_too_large'))
})

test('docs provider isolates upstream HTTP errors', async t => {
  const base = await startServer(t, (_request, response) => {
    sendXml(response, 'upstream failed', 503)
  })
  const provider = createDocsProvider({ roots: [base] })
  const result = await provider.search({ text: 'install' }, context())

  assert.deepEqual(result.items, [])
  const error = result.diagnostics.find(entry => entry.code === 'docs_sitemap_http_error')
  assert.ok(error)
  assert.equal(error.metadata.status, 503)
})

test('docs provider blocks page redirects outside the configured root', async t => {
  let redirected = false
  const base = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/sitemap.xml') {
      sendXml(response, sitemap([`${base}/guide/install`]))
      return
    }
    if (url.pathname === '/guide/install') {
      redirected = true
      response.writeHead(302, { location: 'https://evil.example/steal' })
      response.end()
      return
    }
    response.writeHead(404)
    response.end()
  })
  const provider = createDocsProvider({ roots: [base], includeContent: true })
  const result = await provider.search({ text: 'install' }, context())

  assert.equal(redirected, true)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].content, undefined)
  assert.ok(result.diagnostics.some(entry => entry.code === 'docs_page_redirect_blocked'))
})

test('docs provider accepts per-search context configuration and keeps required fields', async t => {
  const base = await startServer(t, (_request, response) => {
    sendXml(response, sitemap([`${base}/guide/install`]))
  })
  const provider = createDocsProvider()
  const result = await provider.search({ text: 'install' }, context({ docs: { roots: [base] } }))

  assert.equal(result.items.length, 1)
  for (const field of ['id', 'provider', 'kind', 'title', 'url', 'snippet', 'score', 'citations', 'metadata']) {
    assert.ok(Object.hasOwn(result.items[0], field), `missing ${field}`)
  }
  assert.equal(result.items[0].id, stableId('docs', result.items[0].url))
})
