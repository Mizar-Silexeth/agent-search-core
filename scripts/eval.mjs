#!/usr/bin/env node
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  createArxivProvider,
  createDocsProvider,
  createGithubProvider,
  createKnowledgeProvider,
  createNewsProvider,
  createNpmProvider,
  createSecurityProvider,
  createSiteProvider,
} from '../dist/src/index.js'

const root = resolve(import.meta.dirname, '..')
const live = process.argv.includes('--live')
const cases = JSON.parse(await readFile(resolve(root, 'fixtures/eval-cases.json'), 'utf8')).cases
const liveConfigs = live
  ? JSON.parse(await readFile(resolve(root, 'fixtures/provider-config.json'), 'utf8'))
  : {}

const factories = {
  github: createGithubProvider,
  npm: createNpmProvider,
  arxiv: createArxivProvider,
  docs: createDocsProvider,
  security: createSecurityProvider,
  news: createNewsProvider,
  site: createSiteProvider,
  knowledge: createKnowledgeProvider,
}

const CONFIG_OR_PREREQUISITE_CODES = new Set([
  'docs_not_configured',
  'no_feeds',
  'site_allowlist_required',
  'knowledge_invalid_config',
  'github_invalid_config',
  'npm_invalid_config',
  'arxiv_invalid_config',
])

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

function sendXml(response, value) {
  response.writeHead(200, { 'content-type': 'application/xml' })
  response.end(value)
}

function sendHtml(response, value) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(value)
}

function githubRepositories() {
  return {
    total_count: 1,
    incomplete_results: false,
    items: [{
      id: 1,
      name: 'sqlite-vec',
      full_name: 'asg017/sqlite-vec',
      html_url: 'https://github.com/asg017/sqlite-vec',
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
    }],
  }
}

function npmSearch() {
  return {
    objects: [{
      package: {
        name: '@linxin666/dsh-client-ui-task-board',
        version: '0.1.8',
        description: 'Task board UI client for DSH.',
        keywords: ['dsh', 'task-board', 'ui'],
        date: '2026-11-20T12:00:00.000Z',
        links: {
          npm: 'https://www.npmjs.com/package/@linxin666/dsh-client-ui-task-board',
          homepage: 'https://example.test/task-board',
          repository: 'git+https://github.com/example/task-board.git',
        },
        publisher: { username: 'linxin666' },
        maintainers: [{ username: 'linxin666' }],
      },
      score: { final: 0.91, detail: { quality: 0.9, popularity: 0.8, maintenance: 1 } },
      searchScore: 100000.5,
    }],
    total: 1,
  }
}

function arxivAtom() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <id>https://arxiv.org/api/local-fixture</id>
  <title>arXiv Query: Beyond Goldfish Memory</title>
  <updated>2026-11-30T00:00:00Z</updated>
  <opensearch:totalResults>1</opensearch:totalResults>
  <entry>
    <id>http://arxiv.org/abs/2107.07567v1</id>
    <title>Beyond Goldfish Memory: Long-Term Open-Domain Conversation</title>
    <updated>2021-07-15T19:01:08Z</updated>
    <link href="https://arxiv.org/abs/2107.07567v1" rel="alternate" type="text/html"/>
    <link href="https://arxiv.org/pdf/2107.07567v1" rel="related" type="application/pdf" title="pdf"/>
    <summary>A local deterministic fixture for long-term open-domain conversation memory.</summary>
    <category term="cs.CL" scheme="http://arxiv.org/schemas/atom"/>
    <published>2021-07-15T19:01:08Z</published>
    <arxiv:primary_category term="cs.CL"/>
    <author><name>Local Fixture Author</name></author>
  </entry>
</feed>`
}

function securityKev() {
  return {
    title: 'CISA Catalog of Known Exploited Vulnerabilities',
    catalogVersion: '2026.11.30',
    dateReleased: '2026-11-30T00:00:00Z',
    count: 1,
    vulnerabilities: [{
      cveID: 'CVE-2024-3400',
      vendorProject: 'Palo Alto Networks',
      product: 'PAN-OS',
      vulnerabilityName: 'Palo Alto Networks PAN-OS Command Injection Vulnerability',
      dateAdded: '2024-04-12',
      shortDescription: 'Palo Alto Networks PAN-OS GlobalProtect feature contains a command injection vulnerability.',
      requiredAction: 'Apply mitigations per vendor instructions.',
      dueDate: '2024-04-19',
      knownRansomwareCampaignUse: 'Known',
      forensicTriage: 'No',
      notes: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400',
      cwes: ['CWE-77'],
    }],
  }
}

function securityNvd() {
  return {
    resultsPerPage: 1,
    totalResults: 1,
    vulnerabilities: [{
      cve: {
        id: 'CVE-2024-3400',
        published: '2024-04-12T08:15:06.230',
        lastModified: '2026-06-17T07:44:11.533',
        vulnStatus: 'Analyzed',
        descriptions: [{ lang: 'en', value: 'NVD English description for CVE-2024-3400.' }],
        metrics: {
          cvssMetricV31: [{
            source: 'nvd@nist.gov',
            type: 'Primary',
            cvssData: { version: '3.1', baseScore: 10, baseSeverity: 'CRITICAL' },
          }],
        },
        references: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400', source: 'nvd@nist.gov', tags: ['Vendor Advisory'] }],
        weaknesses: [{ description: [{ lang: 'en', value: 'CWE-77' }] }],
      },
    }],
  }
}

function newsRss() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Mock News Feed</title>
    <link>https://example.test/</link>
    <item>
      <title>Local search release</title>
      <link>https://example.test/local-search-release</link>
      <description>Local search release notes for the deterministic evaluation fixture.</description>
      <pubDate>Mon, 30 Nov 2026 00:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`
}

function docsSitemap(baseURL) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseURL}/docs/guide/install</loc></url>
  <url><loc>${baseURL}/docs/guide/unrelated</loc></url>
</urlset>`
}

function docsInstallHtml() {
  return `<!doctype html><html><head><title>Install Guide</title></head><body><article><h1>Install Guide</h1><p>Install the package locally and verify the deterministic evaluation anchor.</p></article></body></html>`
}

function siteSitemap(baseURL) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseURL}/site/guide/install</loc></url>
  <url><loc>${baseURL}/site/guide/unrelated</loc></url>
</urlset>`
}

function siteInstallHtml() {
  return `<!doctype html><html><head><title>Site Install Guide</title></head><body><main><h1>Site Install Guide</h1><p>Install the site provider fixture and verify the local evaluation anchor.</p></main></body></html>`
}

async function startMockServer() {
  const requests = []
  let baseURL = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', baseURL)
    requests.push({ method: request.method ?? 'GET', path: url.pathname })
    switch (url.pathname) {
      case '/search/repositories':
        return sendJson(response, 200, githubRepositories())
      case '/search/issues':
        return sendJson(response, 200, { total_count: 0, incomplete_results: false, items: [] })
      case '/-/v1/search':
        return sendJson(response, 200, npmSearch())
      case '/arxiv/query':
        return sendXml(response, arxivAtom())
      case '/security/kev':
        return sendJson(response, 200, securityKev())
      case '/security/nvd':
        return sendJson(response, 200, securityNvd())
      case '/news/rss':
        return sendXml(response, newsRss())
      case '/docs/sitemap.xml':
        return sendXml(response, docsSitemap(baseURL))
      case '/docs/guide/install':
        return sendHtml(response, docsInstallHtml())
      case '/docs/guide/unrelated':
        return sendHtml(response, '<html><body><article><h1>Unrelated</h1><p>This page intentionally does not match install.</p></article></body></html>')
      case '/site/sitemap.xml':
        return sendXml(response, siteSitemap(baseURL))
      case '/site/guide/install':
        return sendHtml(response, siteInstallHtml())
      case '/site/guide/unrelated':
        return sendHtml(response, '<html><body><main><h1>Unrelated</h1><p>This page intentionally does not match the query.</p></main></body></html>')
      default:
        return sendJson(response, 404, { error: 'not_found', path: url.pathname })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('mock server did not expose a TCP address')
  baseURL = `http://127.0.0.1:${address.port}`
  return {
    baseURL,
    requests,
    close: async () => {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

function offlineConfigs(baseURL, knowledgeRoot) {
  return {
    github: { baseUrl: baseURL, token: '', timeoutMs: 2_000 },
    npm: { endpoint: `${baseURL}/-/v1/search`, timeoutMs: 2_000 },
    arxiv: { endpoint: `${baseURL}/arxiv/query`, requestIntervalMs: 0, timeoutMs: 2_000 },
    docs: { roots: [`${baseURL}/docs/`], includeContent: true, timeoutMs: 2_000 },
    security: { kevUrl: `${baseURL}/security/kev`, nvdUrl: `${baseURL}/security/nvd`, timeoutMs: 2_000 },
    news: { feeds: [{ url: `${baseURL}/news/rss`, title: 'Mock News Feed' }], timeoutMs: 2_000 },
    site: {
      sitemaps: [`${baseURL}/site/sitemap.xml`],
      allowInsecureLocalhost: true,
      timeoutMs: 2_000,
    },
    knowledge: { roots: [knowledgeRoot], engine: 'memory' },
  }
}

function normalizeLiveConfigs(configs) {
  const normalized = structuredClone(configs)
  if (Array.isArray(normalized.knowledge?.roots)) {
    normalized.knowledge.roots = normalized.knowledge.roots.map(value => resolve(root, value))
  }
  return normalized
}

function isLiveUnverified(result) {
  if (result.diagnostics.some(diagnostic => diagnostic.level === 'error')) return true
  return result.items.length === 0
    && result.diagnostics.some(diagnostic => CONFIG_OR_PREREQUISITE_CODES.has(diagnostic.code))
}

async function runCase(testCase, mode, configs, mockRequests) {
  const started = Date.now()
  const requestStart = mockRequests.length
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('eval timeout')), mode === 'offline' ? 5_000 : 20_000)
  try {
    const factory = factories[testCase.provider]
    if (factory === undefined) throw new Error(`unsupported provider: ${testCase.provider}`)
    const provider = factory(configs[testCase.provider] ?? {})
    const result = await provider.search(
      { text: testCase.query, kinds: [testCase.provider], limit: 5 },
      { signal: controller.signal, now: new Date('2026-11-30T00:00:00Z'), requestId: testCase.id, config: configs[testCase.provider] ?? {} },
    )
    const expectedUrlIncludes = mode === 'offline' && testCase.offlineExpectedUrlIncludes !== undefined
      ? testCase.offlineExpectedUrlIncludes
      : testCase.expectedUrlIncludes
    const expectedTitleIncludes = testCase.expectedTitleIncludes
    const urlHit = expectedUrlIncludes === undefined || result.items.some(item =>
      expectedUrlIncludes.some(part => (item.url ?? '').toLowerCase().includes(part.toLowerCase())),
    )
    const titleHit = expectedTitleIncludes === undefined || result.items.some(item =>
      expectedTitleIncludes.some(part => item.title.toLowerCase().includes(part.toLowerCase())),
    )
    const anchorHit = urlHit && titleHit
    const status = anchorHit ? 'PASS' : mode === 'live' && isLiveUnverified(result) ? 'UNVER' : 'FAIL'
    return {
      id: testCase.id,
      provider: testCase.provider,
      status,
      count: result.items.length,
      durationMs: Date.now() - started,
      titles: result.items.map(item => item.title),
      urls: result.items.map(item => item.url).filter(Boolean),
      diagnostics: result.diagnostics,
      ...(mode === 'offline' ? { mockRequestCount: mockRequests.length - requestStart } : {}),
      ...(status === 'UNVER' ? { reason: 'missing configuration or upstream failure' } : {}),
    }
  } catch (error) {
    return {
      id: testCase.id,
      provider: testCase.provider,
      status: mode === 'live' ? 'UNVER' : 'FAIL',
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      ...(mode === 'offline' ? { mockRequestCount: mockRequests.length - requestStart } : {}),
      ...(mode === 'live' ? { reason: 'provider threw before an anchor could be evaluated' } : {}),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const rows = []
  let mockServer
  let tempDir
  try {
    let configs = normalizeLiveConfigs(liveConfigs)
    let mockRequests = []
    if (!live) {
      tempDir = await mkdtemp(join(tmpdir(), 'agent-search-core-eval-'))
      const knowledgeRoot = join(tempDir, 'knowledge')
      await mkdir(knowledgeRoot, { recursive: true })
      await copyFile(resolve(root, 'fixtures/knowledge/rollback.md'), join(knowledgeRoot, 'rollback.md'))
      mockServer = await startMockServer()
      mockRequests = mockServer.requests
      configs = offlineConfigs(mockServer.baseURL, knowledgeRoot)
    }

    for (const testCase of cases) {
      rows.push(await runCase(testCase, live ? 'live' : 'offline', configs, mockRequests))
    }
  } finally {
    await mockServer?.close()
    if (tempDir !== undefined) await rm(tempDir, { recursive: true, force: true })
  }

  console.log(JSON.stringify({ mode: live ? 'live' : 'offline', rows }, null, 2))
  const passed = rows.filter(row => row.status === 'PASS').length
  const failed = rows.filter(row => row.status === 'FAIL').length
  const unverified = rows.filter(row => row.status === 'UNVER').length
  console.log(`\n${passed}/${rows.length} passed, ${failed} failed, ${unverified} unverified`)
  if (failed > 0) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
