import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  createSecurityProvider,
  DEFAULT_SECURITY_PROVIDER_ID,
} from '../../dist/src/providers/security/index.js'
import { stableId } from '../../dist/src/util.js'

const kevFixture = {
  title: 'CISA Catalog of Known Exploited Vulnerabilities',
  catalogVersion: '2026.11.30',
  dateReleased: '2026-11-30T19:44:39.2733Z',
  count: 2,
  vulnerabilities: [
    {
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
      notes: 'https://security.paloaltonetworks.com/CVE-2024-3400 ; https://nvd.nist.gov/vuln/detail/CVE-2024-3400',
      cwes: ['CWE-77'],
    },
    {
      cveID: 'CVE-2023-45678',
      vendorProject: 'Acme',
      product: 'Router',
      vulnerabilityName: 'Acme Router Authentication Bypass',
      dateAdded: '2023-10-01',
      shortDescription: 'Acme Router allows an unauthenticated authentication bypass.',
      requiredAction: 'Upgrade the router firmware.',
      dueDate: '2023-10-15',
      knownRansomwareCampaignUse: 'Unknown',
      notes: '',
      cwes: [],
    },
  ],
}

const nvdFixture = {
  resultsPerPage: 1,
  totalResults: 1,
  vulnerabilities: [
    {
      cve: {
        id: 'CVE-2024-3400',
        published: '2024-04-12T08:15:06.230',
        lastModified: '2026-06-17T07:44:11.533',
        vulnStatus: 'Analyzed',
        descriptions: [
          { lang: 'es', value: 'Descripción en español.' },
          { lang: 'en', value: 'NVD English description with source detail.' },
        ],
        metrics: {
          cvssMetricV31: [
            {
              source: 'psirt@example.com',
              type: 'Secondary',
              cvssData: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL' },
            },
            {
              source: 'nvd@nist.gov',
              type: 'Primary',
              cvssData: {
                version: '3.1',
                baseScore: 10,
                baseSeverity: 'CRITICAL',
                vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H',
              },
            },
          ],
        },
        references: [
          { url: 'https://example.com/advisory', source: 'nvd@nist.gov', tags: ['Vendor Advisory'] },
          { url: 'https://example.com/advisory', source: 'other', tags: ['Exploit'] },
          { url: 'not-a-url', source: 'nvd@nist.gov', tags: ['Ignored'] },
        ],
        weaknesses: [
          { description: [{ lang: 'en', value: 'CWE-77' }] },
        ],
        cisaExploitAdd: '2024-04-12',
        cisaActionDue: '2024-04-19',
        cisaRequiredAction: 'NVD CISA action.',
        cisaVulnerabilityName: 'NVD CISA title',
      },
    },
  ],
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

async function startServer(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  return `http://127.0.0.1:${address.port}`
}

function makeContext(overrides = {}) {
  return {
    signal: overrides.signal ?? new AbortController().signal,
    now: overrides.now ?? new Date('2026-11-30T00:00:00Z'),
    requestId: overrides.requestId ?? 'security-test',
    config: overrides.config ?? {},
  }
}

function providerFor(baseUrl, overrides = {}) {
  return createSecurityProvider({
    kevUrl: `${baseUrl}/kev`,
    nvdUrl: `${baseUrl}/nvd`,
    timeoutMs: 500,
    ...overrides,
  })
}

test('KEV catalog search returns CVE-2024-3400 with knownExploited true', async t => {
  const baseUrl = await startServer(t, (_request, response) => sendJson(response, 200, kevFixture))
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'PAN-OS' }, makeContext())

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.provider, DEFAULT_SECURITY_PROVIDER_ID)
  assert.equal(item.kind, 'security')
  assert.equal(item.id, stableId('security', 'cve:CVE-2024-3400'))
  assert.equal(item.title, 'Palo Alto Networks PAN-OS Command Injection Vulnerability')
  assert.equal(item.url, 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400')
  assert.match(item.snippet, /command injection/)
  assert.equal(typeof item.score, 'number')
  assert.equal(item.metadata.cveId, 'CVE-2024-3400')
  assert.equal(item.metadata.knownExploited, true)
  assert.equal(item.metadata.vendor, 'Palo Alto Networks')
  assert.equal(item.metadata.product, 'PAN-OS')
  assert.deepEqual(item.metadata.sources, ['cisa-kev'])
  assert.equal(item.citations[0].quote, kevFixture.vulnerabilities[0].shortDescription)
})

test('vendor and product filters are combined and limits are honored', async t => {
  const baseUrl = await startServer(t, (_request, response) => sendJson(response, 200, kevFixture))
  const provider = providerFor(baseUrl)

  const matched = await provider.search(
    { text: 'vendor:"Palo Alto Networks" product:"PAN-OS"' },
    makeContext(),
  )
  assert.deepEqual(matched.items.map(item => item.metadata.cveId), ['CVE-2024-3400'])

  const mismatched = await provider.search(
    { text: 'vendor:"Palo Alto Networks" product:Router' },
    makeContext(),
  )
  assert.equal(mismatched.items.length, 0)
  assert.equal(mismatched.diagnostics[0].code, 'no_matches')

  const limited = await provider.search({ text: 'CVE', limit: 1 }, makeContext())
  assert.equal(limited.items.length, 1)
})

test('exact CVE lookup merges NVD severity with KEV exploitation data', async t => {
  const baseUrl = await startServer(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/kev') {
      sendJson(response, 200, kevFixture)
      return
    }
    assert.equal(url.pathname, '/nvd')
    assert.equal(url.searchParams.get('cveId'), 'CVE-2024-3400')
    sendJson(response, 200, nvdFixture)
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search(
    { text: 'cve-2024-3400', filters: { includeContent: true } },
    makeContext(),
  )

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.id, stableId('security', 'cve:CVE-2024-3400'))
  assert.equal(item.metadata.knownExploited, true)
  assert.equal(item.metadata.severity, 'critical')
  assert.equal(item.metadata.severityScore, 10)
  assert.equal(item.metadata.severityVersion, '3.1')
  assert.equal(item.metadata.severitySource, 'nvd@nist.gov')
  assert.equal(item.publishedAt, '2024-04-12T08:15:06.230Z')
  assert.equal(item.metadata.lastModifiedAt, '2026-06-17T07:44:11.533Z')
  assert.equal(item.metadata.dateAdded, '2024-04-12T00:00:00.000Z')
  assert.equal(item.metadata.dueDate, '2024-04-19T00:00:00.000Z')
  assert.deepEqual(item.metadata.sources, ['cisa-kev', 'nvd'])
  assert.equal(item.metadata.references.length, 3)
  assert.deepEqual(item.metadata.references[2].tags.sort(), ['Exploit', 'Vendor Advisory'])
  assert.match(item.content, /Known exploited: yes/)
  assert.match(item.content, /Severity: CRITICAL/)
  assert.equal(item.citations.length, 2)
  assert.equal(item.citations[0].quote, kevFixture.vulnerabilities[0].shortDescription)
  assert.equal(item.citations[1].quote, 'NVD English description with source detail.')
})

test('metadata-only exact CVE query works with empty text', async t => {
  const baseUrl = await startServer(t, (request, response) => {
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname === '/kev') {
      sendJson(response, 200, kevFixture)
    } else {
      sendJson(response, 200, nvdFixture)
    }
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search(
    { text: '', filters: { metadata: { cve: 'CVE-2024-3400' } } },
    makeContext(),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].metadata.cveId, 'CVE-2024-3400')
})

test('empty catalog returns no items plus a useful diagnostic', async t => {
  const baseUrl = await startServer(t, (_request, response) =>
    sendJson(response, 200, { ...kevFixture, count: 0, vulnerabilities: [] }),
  )
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'nothing-matches' }, makeContext())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics.length, 1)
  assert.equal(result.diagnostics[0].code, 'no_matches')
  assert.equal(result.diagnostics[0].level, 'info')
})

test('exact lookup keeps NVD evidence when KEV fails', async t => {
  const baseUrl = await startServer(t, (request, response) => {
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname === '/kev') {
      response.writeHead(503, { 'content-type': 'text/plain' })
      response.end('unavailable')
      return
    }
    sendJson(response, 200, nvdFixture)
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'CVE-2024-3400' }, makeContext())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].metadata.sources[0], 'nvd')
  assert.equal(result.items[0].metadata.knownExploited, true)
  assert.ok(result.diagnostics.some(diagnostic =>
    diagnostic.code === 'http_error'
    && diagnostic.metadata?.status === 503
    && diagnostic.metadata?.retryable === true,
  ))
})

test('catalog upstream errors are isolated and diagnosed', async t => {
  const baseUrl = await startServer(t, (_request, response) => {
    response.writeHead(429, { 'content-type': 'text/plain' })
    response.end('rate limited')
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'PAN-OS' }, makeContext())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'http_error')
  assert.equal(result.diagnostics[0].metadata.status, 429)
  assert.equal(result.diagnostics[0].metadata.retryable, true)
})

test('timeout is enforced and reported', async t => {
  const baseUrl = await startServer(t, (_request, response) => {
    setTimeout(() => sendJson(response, 200, kevFixture), 200)
  })
  const provider = providerFor(baseUrl, { timeoutMs: 20 })

  const started = Date.now()
  const result = await provider.search({ text: 'PAN-OS' }, makeContext())
  const elapsed = Date.now() - started

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'timeout')
  assert.ok(elapsed < 150)
})

test('caller abort prevents network work', async t => {
  let hits = 0
  const baseUrl = await startServer(t, (_request, response) => {
    hits += 1
    sendJson(response, 200, kevFixture)
  })
  const provider = providerFor(baseUrl)
  const controller = new AbortController()
  controller.abort()

  const result = await provider.search({ text: 'PAN-OS' }, makeContext({ signal: controller.signal }))

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'aborted')
  assert.equal(hits, 0)
})

test('malformed JSON is diagnosed without throwing', async t => {
  const baseUrl = await startServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{not json')
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'PAN-OS' }, makeContext())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'invalid_json')
})

test('malformed KEV records are skipped while valid records remain searchable', async t => {
  const fixture = {
    ...kevFixture,
    vulnerabilities: [
      ...kevFixture.vulnerabilities,
      { cveID: 'not-a-cve', vendorProject: 'Broken' },
      null,
    ],
  }
  const baseUrl = await startServer(t, (_request, response) => sendJson(response, 200, fixture))
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'CVE' }, makeContext())

  assert.equal(result.items.length, 2)
  assert.ok(result.diagnostics.some(diagnostic =>
    diagnostic.code === 'records_skipped' && diagnostic.metadata?.skipped === 2,
  ))
})

test('oversized responses are rejected before JSON parsing', async t => {
  const baseUrl = await startServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ padding: 'x'.repeat(512) }))
  })
  const provider = providerFor(baseUrl, { maxResponseBytes: 128 })

  const result = await provider.search({ text: 'PAN-OS' }, makeContext())

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'response_too_large')
})

test('NVD boundary format derives CVSS v2 severity and normalizes references', async t => {
  const fixture = {
    totalResults: 1,
    vulnerabilities: [
      {
        cve: {
          id: 'CVE-2024-3400',
          published: '2024-04-12',
          lastModified: 'invalid-date',
          descriptions: [{ lang: 'en', value: 'Boundary description.' }],
          metrics: {
            cvssMetricV2: [
              {
                source: 'nvd@nist.gov',
                type: 'Primary',
                cvssData: { version: '2.0', baseScore: 5, vectorString: 'AV:N/AC:L/Au:N/C:P/I:P/A:P' },
              },
            ],
          },
          references: [
            { url: 'https://example.com/one', source: 'nvd@nist.gov', tags: ['Vendor Advisory'] },
            { url: 'https://example.com/one', source: 'other', tags: ['Exploit'] },
            { url: 'ftp://example.com/file', tags: ['Ignored'] },
          ],
        },
      },
    ],
  }
  const baseUrl = await startServer(t, (request, response) => {
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname === '/kev') {
      sendJson(response, 200, { ...kevFixture, count: 0, vulnerabilities: [] })
    } else {
      sendJson(response, 200, fixture)
    }
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'CVE-2024-3400' }, makeContext())

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.metadata.severity, 'medium')
  assert.equal(item.metadata.severityScore, 5)
  assert.equal(item.metadata.severityVersion, '2.0')
  assert.equal(item.publishedAt, '2024-04-12T00:00:00.000Z')
  assert.equal(item.metadata.lastModifiedAt, undefined)
  assert.equal(item.metadata.references.length, 1)
  assert.deepEqual(item.metadata.references[0].tags.sort(), ['Exploit', 'Vendor Advisory'])
})

test('date filters exclude advisories outside the requested window', async t => {
  const baseUrl = await startServer(t, (_request, response) => sendJson(response, 200, kevFixture))
  const provider = providerFor(baseUrl)

  const result = await provider.search(
    { text: 'CVE', filters: { since: '2025-01-01T00:00:00Z' } },
    makeContext(),
  )

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0].code, 'no_matches')
})

test('includeContent omits content when no verbatim citation is available', async t => {
  const fixture = {
    totalResults: 1,
    vulnerabilities: [
      {
        cve: {
          id: 'CVE-2024-9999',
          published: '2024-01-02T03:04:05.000',
          descriptions: [],
          references: [],
        },
      },
    ],
  }
  const baseUrl = await startServer(t, (request, response) => {
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname === '/kev') {
      sendJson(response, 200, { ...kevFixture, count: 0, vulnerabilities: [] })
      return
    }
    sendJson(response, 200, fixture)
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search(
    { text: 'CVE-2024-9999', filters: { includeContent: true } },
    makeContext(),
  )

  assert.equal(result.items.length, 1)
  assert.deepEqual(result.items[0].citations, [])
  assert.equal(result.items[0].content, undefined)
})

test('invalid datetime calendar dates are omitted instead of rolled over', async t => {
  const fixture = {
    totalResults: 1,
    vulnerabilities: [
      {
        cve: {
          id: 'CVE-2024-9999',
          published: '2024-02-30T12:00:00',
          lastModified: '2024-02-30T12:00:00',
          descriptions: [{ lang: 'en', value: 'Invalid-date boundary description.' }],
          references: [],
        },
      },
    ],
  }
  const baseUrl = await startServer(t, (request, response) => {
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname === '/kev') {
      sendJson(response, 200, { ...kevFixture, count: 0, vulnerabilities: [] })
      return
    }
    sendJson(response, 200, fixture)
  })
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'CVE-2024-9999' }, makeContext())

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].publishedAt, undefined)
  assert.equal(result.items[0].metadata.publishedAt, undefined)
  assert.equal(result.items[0].metadata.lastModifiedAt, undefined)
  assert.equal(result.items[0].metadata.dates.publishedAt, undefined)
  assert.equal(result.items[0].metadata.dates.lastModifiedAt, undefined)
})

test('KEV dateAdded is catalog metadata and not a publication date', async t => {
  const baseUrl = await startServer(t, (_request, response) => sendJson(response, 200, kevFixture))
  const provider = providerFor(baseUrl)

  const result = await provider.search({ text: 'PAN-OS' }, makeContext())

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.publishedAt, undefined)
  assert.equal(item.metadata.publishedAt, undefined)
  assert.equal(item.metadata.dates.publishedAt, undefined)
  assert.equal(item.metadata.catalogAddedAt, '2024-04-12T00:00:00.000Z')
  assert.equal(item.metadata.dateAdded, '2024-04-12T00:00:00.000Z')
})
