#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  canonicalUrl,
  createArxivProvider,
  createDocsProvider,
  createGithubProvider,
  createKnowledgeProvider,
  createNewsProvider,
  createNpmProvider,
  createSecurityProvider,
  createSiteProvider,
  dedupeEvidence,
  evidenceKey,
} from '../dist/src/index.js'

const ROOT = resolve(import.meta.dirname, '..')
const BENCHMARK = resolve(ROOT, 'benchmark/v0.3')
const FACTORIES = {
  github: createGithubProvider,
  npm: createNpmProvider,
  arxiv: createArxivProvider,
  docs: createDocsProvider,
  security: createSecurityProvider,
  news: createNewsProvider,
  site: createSiteProvider,
  knowledge: createKnowledgeProvider,
}
const CONFIG_CODES = new Set([
  'docs_not_configured', 'no_feeds', 'site_allowlist_required', 'knowledge_invalid_config',
  'github_invalid_config', 'npm_invalid_config', 'arxiv_invalid_config',
])

class BenchmarkError extends Error {
  constructor(exitCode, message) {
    super(message)
    this.name = 'BenchmarkError'
    this.exitCode = exitCode
  }
}

function argValue(argv, name, fallback = undefined) {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}
function hasArg(argv, name) { return argv.includes(name) }

function parseArgs(argv) {
  const track = argValue(argv, '--track', 'offline')
  if (!['offline', 'live', 'demo'].includes(track)) throw new BenchmarkError(3, '--track must be offline, live, or demo')
  const mode = argValue(argv, '--mode', 'both')
  if (!['base', 'enhanced', 'both'].includes(mode)) throw new BenchmarkError(3, '--mode must be base, enhanced, or both')
  const k = (argValue(argv, '--k', '1,3,5,10,20')).split(',').map(value => Number(value.trim()))
  if (k.some(value => !Number.isInteger(value) || value < 1)) throw new BenchmarkError(3, '--k must contain positive integers')
  const repeat = Number(argValue(argv, '--repeat', '1'))
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new BenchmarkError(3, '--repeat must be between 1 and 20')
  return {
    selfTest: hasArg(argv, '--self-test'),
    replay: argValue(argv, '--replay'),
    out: argValue(argv, '--out'),
    input: argValue(argv, '--input'),
    baseline: argValue(argv, '--baseline'),
    track,
    mode,
    repeat,
    ablation: argValue(argv, '--ablation', 'none'),
    split: argValue(argv, '--split', 'all'),
    config: argValue(argv, '--config'),
    provider: argValue(argv, '--provider'),
    limit: Number(argValue(argv, '--limit', '0')) || 0,
    timeoutMs: Number(argValue(argv, '--timeout-ms', '20000')) || 20_000,
    maxVariants: Number(argValue(argv, '--max-variants', '4')) || 4,
    maxUnverRate: argValue(argv, '--max-unver-rate') === undefined ? undefined : Number(argValue(argv, '--max-unver-rate')),
    k: [...new Set(k)].sort((a, b) => a - b),
  }
}

async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')) }
async function sha256(path) { return createHash('sha256').update(await readFile(path)).digest('hex') }

function deepMerge(base, override) {
  const output = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)
      && output[key] !== null && typeof output[key] === 'object' && !Array.isArray(output[key])) {
      output[key] = deepMerge(output[key], value)
    } else {
      output[key] = value
    }
  }
  return output
}

async function loadConfig(path, seen = new Set()) {
  const absolute = resolve(ROOT, path)
  if (seen.has(absolute)) throw new BenchmarkError(3, `config extends cycle at ${path}`)
  seen.add(absolute)
  let document
  try {
    document = await readJson(absolute)
  } catch (error) {
    throw new BenchmarkError(3, `cannot load config ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const { extends: parent, ...rest } = document
  const base = parent === undefined ? {} : await loadConfig(resolve(dirname(absolute), parent), seen)
  return deepMerge(base, rest)
}

function presetOf(config) {
  return Object.fromEntries(Object.entries(config).filter(([key]) => key.startsWith('_')))
}
function providerConfigOf(config) {
  return Object.fromEntries(Object.keys(FACTORIES).map(provider => [provider, config[provider] ?? {}]))
}

async function verifyManifest() {
  const manifest = await readJson(resolve(BENCHMARK, 'manifest.json'))
  const qrelsHash = await sha256(resolve(BENCHMARK, manifest.dataset.file))
  const splitsHash = await sha256(resolve(BENCHMARK, manifest.splits.file))
  if (qrelsHash !== manifest.dataset.sha256) throw new BenchmarkError(3, 'qrels manifest hash mismatch')
  if (splitsHash !== manifest.splits.sha256) throw new BenchmarkError(3, 'splits manifest hash mismatch')
  return manifest
}

function selectCases(qrels, options) {
  let cases = qrels.cases
  if (options.split !== 'all') {
    const splits = qrels.splitsDocument.splits[options.split]
    if (!Array.isArray(splits)) throw new BenchmarkError(3, `unknown split: ${options.split}`)
    const allowed = new Set(splits)
    cases = cases.filter(item => allowed.has(item.id))
  }
  if (options.provider !== undefined) cases = cases.filter(item => item.provider === options.provider)
  if (options.limit > 0) cases = cases.slice(0, options.limit)
  return cases
}

function contentTokens(value) {
  return (String(value ?? '').toLowerCase().match(/[a-z0-9][a-z0-9._+-]*/g) ?? [])
    .filter(token => token.length >= 3)
}

function queryVariants(query, maximum) {
  const out = []
  const seen = new Set()
  const push = value => {
    const trimmed = value.trim().replace(/\s+/g, ' ')
    if (trimmed === '' || seen.has(trimmed.toLowerCase())) return
    seen.add(trimmed.toLowerCase())
    out.push(trimmed)
  }
  push(query)
  push(query
    .replace(/\b(?:how to|what is|what are|why|best way|guide|tutorial|please)\b/gi, ' ')
    .replace(/(?:为什么|为何|如何|怎么|怎样|什么|哪些|是否|能不能|请)/g, ' '))
  const tokens = query.split(/\s+/).filter(Boolean)
  if (tokens.length > 4) push(tokens.slice(0, 4).join(' '))
  if (tokens.length > 2) push(tokens.slice(0, 2).join(' '))
  const identifier = tokens.filter(token => token.length >= 4 && /[0-9_.\-/]/.test(token) && !/^site:/i.test(token)).sort((a, b) => b.length - a.length)[0]
  if (identifier !== undefined) push(identifier)
  return out.slice(0, Math.max(1, maximum))
}

function projectItem(item) {
  return {
    id: item.id,
    provider: item.provider,
    kind: item.kind,
    title: item.title,
    ...(item.url === undefined ? {} : { url: item.url }),
    ...(item.snippet === undefined ? {} : { snippet: item.snippet }),
    ...(item.content === undefined ? {} : { content: item.content }),
    ...(item.score === undefined ? {} : { score: item.score }),
    citations: item.citations ?? [],
  }
}

function hostMatches(host, domain) { return host === domain || host.endsWith(`.${domain}`) }
function itemText(item) { return `${item.title ?? ''}\n${item.snippet ?? ''}\n${item.content ?? ''}`.toLowerCase() }

function gradeForItem(qrel, item, includeDomain = true) {
  let grade = 0
  const url = item.url === undefined ? undefined : canonicalUrl(item.url)
  for (const label of qrel.relevant ?? []) {
    if (canonicalUrl(label.url) === url) grade = Math.max(grade, label.grade ?? 3)
  }
  for (const label of qrel.relevantUrlIncludes ?? []) {
    if (url !== undefined && url.toLowerCase().includes(label.part.toLowerCase())) grade = Math.max(grade, label.grade ?? 2)
  }
  for (const label of qrel.relevantTitles ?? []) {
    if ((item.title ?? '').toLowerCase().includes(label.title.toLowerCase())) grade = Math.max(grade, label.grade ?? 3)
  }
  const text = itemText(item)
  for (const label of qrel.relevantTextIncludes ?? []) {
    if (text.includes(label.text.toLowerCase())) grade = Math.max(grade, label.grade ?? 3)
  }
  if (url !== undefined && includeDomain) {
    const host = new URL(url).hostname.toLowerCase()
    const terms = qrel.mustTitleTerms ?? []
    const termHit = terms.length === 0 || terms.some(term => text.includes(term.toLowerCase()))
    if (termHit) for (const label of qrel.relevantDomains ?? []) {
      if (hostMatches(host, label.domain.toLowerCase())) grade = Math.max(grade, label.grade ?? 1)
    }
  }
  return grade
}

function qrelIdealGrades(qrel) {
  const grades = []
  const exactHosts = []
  for (const label of qrel.relevant ?? []) {
    grades.push(label.grade ?? 3)
    try { exactHosts.push(new URL(label.url).hostname.toLowerCase()) } catch { /* ignore */ }
  }
  for (const label of qrel.relevantUrlIncludes ?? []) {
    grades.push(label.grade ?? 2)
    try { exactHosts.push(new URL(label.part.startsWith('http') ? label.part : `https://${label.part}`).hostname.toLowerCase()) } catch { /* ignore */ }
  }
  for (const label of qrel.relevantDomains ?? []) {
    if (exactHosts.some(host => hostMatches(host, label.domain.toLowerCase()))) continue
    grades.push(label.grade ?? 1)
  }
  for (const label of qrel.relevantTitles ?? []) grades.push(label.grade ?? 3)
  for (const label of qrel.relevantTextIncludes ?? []) grades.push(label.grade ?? 3)
  return grades.length === 0 ? [1] : grades
}

function classifyStatus(qrel, items, diagnostics, error) {
  const hasItems = items.length > 0
  const hasRelevant = items.some(item => gradeForItem(qrel, item) > 0)
  const hasError = error !== undefined || diagnostics.some(diagnostic => diagnostic.level === 'error')
  if (hasItems) return hasRelevant ? 'PASS' : 'FAIL'
  if (hasError) return 'UNVER'
  if (diagnostics.some(diagnostic => CONFIG_CODES.has(diagnostic.code))) return 'UNVER'
  return hasRelevant ? 'PASS' : 'FAIL'
}

function percentile(values, fraction) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
  return sorted[index]
}

function citationStats(items) {
  let total = 0
  let valid = 0
  let evidenceWithCitation = 0
  for (const item of items) {
    const content = item.content ?? ''
    let itemValid = 0
    for (const citation of item.citations ?? []) {
      total += 1
      if (citation.quote.length === 0) continue
      if (citation.start !== undefined || citation.end !== undefined) {
        if (!Number.isInteger(citation.start) || !Number.isInteger(citation.end)) continue
        if (citation.start < 0 || citation.end < citation.start || citation.end > content.length) continue
        if (content.slice(citation.start, citation.end) !== citation.quote) continue
      } else if (!content.includes(citation.quote)) {
        continue
      }
      valid += 1
      itemValid += 1
    }
    if (itemValid > 0) evidenceWithCitation += 1
  }
  return {
    precision: total === 0 ? null : valid / total,
    coverage: items.length === 0 ? null : evidenceWithCitation / items.length,
    total,
    valid,
  }
}

function retrievalMetrics(rows, k) {
  const evaluated = rows.filter(row => row.status !== 'UNVER')
  if (evaluated.length === 0) return { evaluated: 0, recall: null, mrr: null, ndcg: null }
  let hits = 0
  let rr = 0
  let ndcg = 0
  for (const row of evaluated) {
    let domainUsed = false
    const grades = row.items.slice(0, k).map(item => {
      const exact = gradeForItem(row.qrel, item, false)
      if (exact > 0) return exact
      if (domainUsed) return 0
      const domain = gradeForItem({ ...row.qrel, relevant: [], relevantUrlIncludes: [], relevantTitles: [], relevantTextIncludes: [] }, item, true)
      if (domain > 0) domainUsed = true
      return domain
    })
    const first = grades.findIndex(grade => grade > 0)
    if (first >= 0) { hits += 1; rr += 1 / (first + 1) }
    const dcg = grades.reduce((sum, grade, index) => sum + (grade > 0 ? (2 ** grade - 1) / Math.log2(index + 2) : 0), 0)
    const ideal = [...row.qrelGrades].sort((a, b) => b - a).slice(0, k)
    const idcg = ideal.reduce((sum, grade, index) => sum + (grade > 0 ? (2 ** grade - 1) / Math.log2(index + 2) : 0), 0)
    ndcg += idcg === 0 ? 0 : dcg / idcg
  }
  return { evaluated: evaluated.length, recall: hits / evaluated.length, mrr: rr / evaluated.length, ndcg: ndcg / evaluated.length }
}

function summarizeRows(rows, kValues) {
  const groups = new Map()
  for (const row of rows) {
    const key = row.preset ?? row.mode
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const summary = {}
  for (const [key, group] of groups) {
    const durations = group.map(row => row.durationMs).filter(Number.isFinite)
    const variants = group.reduce((sum, row) => sum + (row.stability?.variants ?? 1), 0)
    const variantFailures = group.reduce((sum, row) => sum + (row.stability?.failed ?? 0), 0)
    const timeoutRows = group.filter(row => (row.diagnostics ?? []).some(diagnostic => /timeout/i.test(diagnostic.code))).length
    const evaluated = group.filter(row => row.status !== 'UNVER')
    const zeroResults = evaluated.filter(row => row.count === 0).length
    const items = group.flatMap(row => row.items ?? [])
    const citation = citationStats(items)
    summary[key] = {
      total: group.length,
      pass: group.filter(row => row.status === 'PASS').length,
      fail: group.filter(row => row.status === 'FAIL').length,
      unver: group.filter(row => row.status === 'UNVER').length,
      retrieval: Object.fromEntries(kValues.map(k => [`@${k}`, retrievalMetrics(group, k)])),
      latency: { p50Ms: percentile(durations, 0.5), p95Ms: percentile(durations, 0.95), p99Ms: percentile(durations, 0.99) },
      citation: { precision: citation.precision, coverage: citation.coverage, total: citation.total, valid: citation.valid },
      claims: { unsupportedRate: null, uncitedRate: null, note: 'not_applicable_for_retrieval_only' },
      reliability: {
        providerFailureRate: variants === 0 ? null : variantFailures / variants,
        timeoutRate: group.length === 0 ? null : timeoutRows / group.length,
        zeroResultRate: evaluated.length === 0 ? null : zeroResults / evaluated.length,
      },
      stability: { variantSuccessRate: variants === 0 ? null : (variants - variantFailures) / variants, variantErrorRate: variants === 0 ? null : variantFailures / variants },
    }
  }
  return summary
}

function fuseResults(results, fusion, dedupe) {
  if (fusion === 'provider') {
    const flattened = results.flatMap(result => result.items)
    return dedupe ? dedupeEvidence(flattened) : flattened
  }
  const fusionScores = new Map()
  const winners = new Map()
  for (const result of results) {
    for (const [index, item] of result.items.entries()) {
      const key = evidenceKey(item)
      fusionScores.set(key, (fusionScores.get(key) ?? 0) + 1 / (60 + index + 1))
      if (!winners.has(key) || item.score > winners.get(key).score) winners.set(key, item)
    }
  }
  const merged = dedupe ? dedupeEvidence([...winners.values()]) : [...winners.values()]
  return merged.sort((left, right) => {
    const delta = (fusionScores.get(evidenceKey(right)) ?? 0) - (fusionScores.get(evidenceKey(left)) ?? 0)
    return delta !== 0 ? delta : right.score - left.score || left.title.localeCompare(right.title)
  })
}

async function searchOnce(factory, config, query, limit, timeoutMs, includeContent) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('benchmark timeout')), timeoutMs)
  const started = performance.now()
  try {
    const provider = factory(config)
    const result = await provider.search(
      { text: query, kinds: [...provider.kinds], limit, ...(includeContent ? { filters: { includeContent: true } } : {}) },
      { signal: controller.signal, now: new Date('2026-12-01T00:00:00Z'), requestId: `benchmark:${query}`, config },
    )
    return { ...result, durationMs: Math.round(performance.now() - started) }
  } catch (error) {
    return { items: [], diagnostics: [], error: error instanceof Error ? error.message : String(error), durationMs: Math.round(performance.now() - started) }
  } finally {
    clearTimeout(timer)
  }
}

async function runQrel(qrel, preset, providerConfigs, options, repeatIndex) {
  if (preset._status === 'planned') {
    return {
      id: qrel.id, provider: qrel.provider, query: qrel.query, mode: preset._mode ?? options.mode,
      preset: preset._preset ?? 'planned', repeat: repeatIndex, status: 'UNVER', count: 0,
      durationMs: 0, items: [], diagnostics: [], stability: { variants: 0, succeeded: 0, failed: 0, errorRate: 0 },
      error: 'feature_not_implemented', qrel, qrelGrades: qrelIdealGrades(qrel),
    }
  }
  const factory = FACTORIES[qrel.provider]
  const config = providerConfigs[qrel.provider] ?? {}
  const mode = preset._mode ?? options.mode
  const maxVariants = preset._maxVariants ?? options.maxVariants
  const diagnostics = []
  let items = []
  let error
  let stability = { variants: 1, succeeded: 0, failed: 0, errorRate: 0 }
  const started = performance.now()
  if (mode === 'base') {
    const result = await searchOnce(factory, config, qrel.query, Math.max(...options.k), options.timeoutMs, preset._includeContent === true)
    items = result.items
    diagnostics.push(...result.diagnostics)
    error = result.error
    stability = { variants: 1, succeeded: result.error === undefined ? 1 : 0, failed: result.error === undefined ? 0 : 1, errorRate: result.error === undefined ? 0 : 1 }
  } else {
    const variants = queryVariants(qrel.query, maxVariants)
    const results = []
    for (const variant of variants) {
      const result = await searchOnce(factory, config, variant, Math.max(...options.k), options.timeoutMs, preset._includeContent === true)
      results.push(result)
      diagnostics.push(...result.diagnostics)
    }
    const successful = results.filter(result => result.error === undefined)
    const failed = results.length - successful.length
    stability = { variants: results.length, succeeded: successful.length, failed, errorRate: results.length === 0 ? 0 : failed / results.length }
    if (successful.length > 0) {
      items = fuseResults(successful, preset._fusion ?? 'rrf', preset._dedupe !== false)
      error = undefined
    } else {
      items = []
      error = results.find(result => result.error !== undefined)?.error
    }
  }
  const projected = items.map(projectItem)
  const status = classifyStatus(qrel, projected, diagnostics, error)
  return {
    id: qrel.id, provider: qrel.provider, query: qrel.query, mode, preset: preset._preset ?? mode,
    repeat: repeatIndex, status, count: projected.length, durationMs: Math.round(performance.now() - started),
    items: projected, diagnostics, stability, ...(error === undefined ? {} : { error }), qrel, qrelGrades: qrelIdealGrades(qrel),
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}
function offlineQrel(testCase) {
  return {
    id: testCase.id,
    query: testCase.query,
    provider: testCase.provider,
    relevant: [],
    relevantDomains: [],
    relevantUrlIncludes: (testCase.offlineExpectedUrlIncludes ?? testCase.expectedUrlIncludes ?? []).map(part => ({ part, grade: 3 })),
    relevantTitles: (testCase.expectedTitleIncludes ?? []).map(title => ({ title, grade: 3 })),
    source: { type: 'offline_fixture' },
    annotation: { method: 'offline_fixture', confidence: 'high' },
  }
}

async function startOfflineServer() {
  let baseURL = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', baseURL)
    if (url.pathname === '/search/repositories') return sendJson(response, 200, { total_count: 1, incomplete_results: false, items: [{ name: 'sqlite-vec', full_name: 'asg017/sqlite-vec', html_url: 'https://github.com/asg017/sqlite-vec', description: 'A vector search extension for SQLite.', owner: { login: 'asg017' } }] })
    if (url.pathname === '/search/issues') return sendJson(response, 200, { total_count: 0, incomplete_results: false, items: [] })
    if (url.pathname === '/-/v1/search') return sendJson(response, 200, { objects: [{ package: { name: '@linxin666/dsh-client-ui-task-board', version: '0.1.8', description: 'Task board UI client for DSH.' }, score: { final: 0.91 } }], total: 1 })
    if (url.pathname === '/arxiv/query') {
      response.writeHead(200, { 'content-type': 'application/atom+xml' })
      return response.end(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/2107.07567v1</id><title>Beyond Goldfish Memory: Long-Term Open-Domain Conversation</title><summary>Long-term conversation memory fixture.</summary><published>2021-07-15T19:01:08Z</published><author><name>Fixture Author</name></author></entry></feed>`)
    }
    if (url.pathname === '/security/kev') return sendJson(response, 200, { title: 'KEV', catalogVersion: '2026.12.01', count: 1, vulnerabilities: [{ cveID: 'CVE-2024-3400', vendorProject: 'Palo Alto Networks', product: 'PAN-OS', vulnerabilityName: 'PAN-OS Command Injection', dateAdded: '2024-04-12', shortDescription: 'Command injection vulnerability.', requiredAction: 'Patch.', dueDate: '2024-04-19', notes: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400' }] })
    if (url.pathname === '/security/nvd') return sendJson(response, 200, { totalResults: 1, vulnerabilities: [{ cve: { id: 'CVE-2024-3400', descriptions: [{ lang: 'en', value: 'Command injection vulnerability.' }], references: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400' }] } }] })
    if (url.pathname === '/news/rss') {
      response.writeHead(200, { 'content-type': 'application/rss+xml' })
      return response.end(`<rss version="2.0"><channel><title>Mock News</title><item><title>Local search release</title><link>https://example.test/local-search-release</link><description>Local search release notes.</description><pubDate>Mon, 30 Nov 2026 00:00:00 GMT</pubDate></item></channel></rss>`)
    }
    if (url.pathname === '/docs/sitemap.xml') {
      response.writeHead(200, { 'content-type': 'application/xml' })
      return response.end(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${baseURL}/docs/guide/install</loc></url></urlset>`)
    }
    if (url.pathname === '/docs/guide/install') {
      response.writeHead(200, { 'content-type': 'text/html' })
      return response.end('<html><head><title>Install Guide</title></head><body><article><h1>Install Guide</h1><p>Install the package and verify the fixture.</p></article></body></html>')
    }
    if (url.pathname === '/site/sitemap.xml') {
      response.writeHead(200, { 'content-type': 'application/xml' })
      return response.end(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${baseURL}/site/guide/install</loc></url></urlset>`)
    }
    if (url.pathname === '/site/guide/install') {
      response.writeHead(200, { 'content-type': 'text/html' })
      return response.end('<html><head><title>Site Install Guide</title></head><body><main><h1>Site Install Guide</h1><p>Install the site fixture.</p></main></body></html>')
    }
    return sendJson(response, 404, { error: 'not_found' })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new BenchmarkError(2, 'offline server did not bind')
  baseURL = `http://127.0.0.1:${address.port}`
  return { baseURL, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) } }
}

function offlineProviderConfigs(baseURL) {
  return {
    github: { baseUrl: baseURL, token: '', timeoutMs: 2_000 },
    npm: { endpoint: `${baseURL}/-/v1/search`, timeoutMs: 2_000 },
    arxiv: { endpoint: `${baseURL}/arxiv/query`, requestIntervalMs: 0, timeoutMs: 2_000 },
    docs: { roots: [`${baseURL}/docs/`], includeContent: true, timeoutMs: 2_000 },
    security: { kevUrl: `${baseURL}/security/kev`, nvdUrl: `${baseURL}/security/nvd`, timeoutMs: 2_000 },
    news: { feeds: [{ url: `${baseURL}/news/rss`, title: 'Mock News' }], timeoutMs: 2_000 },
    site: { sitemaps: [`${baseURL}/site/sitemap.xml`], allowInsecureLocalhost: true, timeoutMs: 2_000 },
    knowledge: { roots: [resolve(BENCHMARK, 'fixtures/knowledge')], engine: 'memory' },
  }
}

async function runOffline(options) {
  const server = await startOfflineServer()
  try {
    const fixture = await readJson(resolve(BENCHMARK, 'fixtures/offline-cases.json'))
    const configs = offlineProviderConfigs(server.baseURL)
    const presets = options.mode === 'both'
      ? [{ _preset: 'base', _mode: 'base', _maxVariants: 1, _fusion: 'provider', _dedupe: false }, { _preset: 'enhanced', _mode: 'enhanced', _maxVariants: options.maxVariants, _fusion: 'rrf', _dedupe: true }]
      : [{ _preset: options.mode, _mode: options.mode, _maxVariants: options.mode === 'base' ? 1 : options.maxVariants, _fusion: options.mode === 'base' ? 'provider' : 'rrf', _dedupe: options.mode === 'enhanced' }]
    const rows = []
    for (let repeat = 0; repeat < options.repeat; repeat += 1) {
      for (const testCase of fixture.cases) {
        if (options.provider !== undefined && testCase.provider !== options.provider) continue
        const qrel = offlineQrel(testCase)
        for (const preset of presets) rows.push(await runQrel(qrel, preset, configs, options, repeat))
      }
    }
    return rows
  } finally {
    await server.close()
  }
}

async function runLive(options, manifest) {
  const qrels = await readJson(resolve(BENCHMARK, 'qrels.json'))
  qrels.splitsDocument = await readJson(resolve(BENCHMARK, 'splits.json'))
  const cases = selectCases(qrels, options)
  let presets = []
  if (options.ablation === 'matrix') {
    const base = await loadConfig(resolve(BENCHMARK, 'configs/base.json'))
    presets.push({ config: base, preset: presetOf(base) })
    const { readdir } = await import('node:fs/promises')
    const files = (await readdir(resolve(BENCHMARK, 'configs/ablations'))).filter(file => file.endsWith('.json')).sort()
    for (const file of files) {
      const config = await loadConfig(resolve(BENCHMARK, 'configs/ablations', file))
      presets.push({ config, preset: presetOf(config) })
    }
  } else if (options.ablation !== 'none') {
    const file = options.ablation.endsWith('.json') ? options.ablation : `${options.ablation}.json`
    const config = await loadConfig(resolve(BENCHMARK, 'configs/ablations', file))
    presets.push({ config, preset: presetOf(config) })
  } else if (options.config !== undefined) {
    const config = await loadConfig(options.config)
    presets.push({ config, preset: presetOf(config) })
  } else if (options.mode === 'both') {
    for (const name of ['base', 'enhanced']) {
      const config = await loadConfig(resolve(BENCHMARK, `configs/${name}.json`))
      presets.push({ config, preset: presetOf(config) })
    }
  } else {
    const config = await loadConfig(resolve(BENCHMARK, `configs/${options.mode}.json`))
    presets.push({ config, preset: presetOf(config) })
  }
  const rows = []
  for (let repeat = 0; repeat < options.repeat; repeat += 1) {
    for (const qrel of cases) {
      for (const entry of presets) rows.push(await runQrel(qrel, entry.preset, providerConfigOf(entry.config), options, repeat))
    }
  }
  return rows
}

function demoSummary(events) {
  const count = events.length
  const durations = events.map(event => event.durationMs).filter(Number.isFinite)
  const status = code => events.filter(event => event.status === code).length
  const providerCalls = events.reduce((sum, event) => sum + (event.providerCalls ?? 1), 0)
  const providerFailures = events.reduce((sum, event) => sum + (event.providerFailures ?? 0), 0)
  const citationTotal = events.reduce((sum, event) => sum + (event.citationTotal ?? 0), 0)
  const citationValid = events.reduce((sum, event) => sum + (event.citationValid ?? 0), 0)
  const claimTotal = events.reduce((sum, event) => sum + (event.claimTotal ?? 0), 0)
  const claimUnsupported = events.reduce((sum, event) => sum + (event.claimUnsupported ?? 0), 0)
  const claimUncited = events.reduce((sum, event) => sum + (event.claimUncited ?? 0), 0)
  return {
    total: count,
    authFailureRate: count === 0 ? null : status(401) / count,
    rateLimitRate: count === 0 ? null : status(429) / count,
    serverErrorRate: count === 0 ? null : events.filter(event => event.status >= 500).length / count,
    latency: { p50Ms: percentile(durations, 0.5), p95Ms: percentile(durations, 0.95), p99Ms: percentile(durations, 0.99) },
    citation: { precision: citationTotal === 0 ? null : citationValid / citationTotal, coverage: count === 0 ? null : events.filter(event => (event.citationValid ?? 0) > 0).length / count },
    claims: { unsupportedRate: claimTotal === 0 ? null : claimUnsupported / claimTotal, uncitedRate: claimTotal === 0 ? null : claimUncited / claimTotal },
    reliability: { providerFailureRate: providerCalls === 0 ? null : providerFailures / providerCalls },
  }
}

async function runDemo(options) {
  const path = resolve(ROOT, options.input ?? resolve(BENCHMARK, 'runs/demo-metrics.jsonl'))
  const text = await readFile(path, 'utf8')
  const events = text.split(/\r?\n/).filter(line => line.trim() !== '').map(line => JSON.parse(line))
  return { summary: demoSummary(events), rows: [] }
}

async function replay(path, options) {
  const document = await readJson(resolve(ROOT, path))
  const sourceRows = Array.isArray(document) ? document : document.rows
  if (!Array.isArray(sourceRows)) throw new BenchmarkError(3, 'replay input must be a run object with rows or an array of rows')
  const rows = sourceRows.map(row => {
    if (row.qrel === undefined) throw new BenchmarkError(3, `replay row ${row.id ?? '<unknown>'} has no qrel`)
    const status = classifyStatus(row.qrel, row.items ?? [], row.diagnostics ?? [], row.error)
    return { ...row, status, qrelGrades: qrelIdealGrades(row.qrel) }
  })
  return rows
}

function selfTest() {
  const qrel = { relevant: [{ url: 'https://example.com/exact', grade: 3 }], relevantDomains: [{ domain: 'example.com', grade: 1 }] }
  const rows = [{ status: 'PASS', qrel, qrelGrades: qrelIdealGrades(qrel), items: [
    { title: 'Other', url: 'https://other.test/', snippet: '' },
    { title: 'Domain', url: 'https://example.com/domain', snippet: '' },
    { title: 'Exact', url: 'https://example.com/exact', snippet: '' },
  ] }]
  const at1 = retrievalMetrics(rows, 1)
  const at3 = retrievalMetrics(rows, 3)
  if (at1.recall !== 0 || at1.mrr !== 0 || at1.ndcg !== 0) throw new BenchmarkError(1, 'metric self-test failed at k=1')
  if (at3.recall !== 1 || Math.abs(at3.mrr - 0.5) > 1e-9) throw new BenchmarkError(1, 'metric self-test failed for recall/mrr')
  const expectedNdcg = ((1 / Math.log2(3)) + (7 / Math.log2(4))) / 7
  if (Math.abs(at3.ndcg - expectedNdcg) > 1e-9) throw new BenchmarkError(1, 'metric self-test failed for nDCG')
  if (classifyStatus(qrel, rows[0].items, [{ level: 'error', code: 'variant_failed' }], undefined) !== 'PASS') throw new BenchmarkError(1, 'enhanced status self-test failed')
  if (classifyStatus(qrel, [], [{ level: 'error', code: 'variant_failed' }], undefined) !== 'UNVER') throw new BenchmarkError(1, 'empty enhanced status self-test failed')
  const citation = citationStats([{ content: 'alpha beta', citations: [{ quote: 'alpha', start: 0, end: 5 }, { quote: 'nope' }] }])
  if (citation.precision !== 0.5 || citation.coverage !== 1) throw new BenchmarkError(1, 'citation self-test failed')
  const demo = demoSummary([{ status: 200, durationMs: 10, providerCalls: 2, providerFailures: 0, citationTotal: 1, citationValid: 1, claimTotal: 2, claimUnsupported: 0, claimUncited: 0 }, { status: 429, durationMs: 20, providerCalls: 1, providerFailures: 1, citationTotal: 0, citationValid: 0, claimTotal: 0, claimUnsupported: 0, claimUncited: 0 }])
  if (demo.authFailureRate !== 0 || demo.rateLimitRate !== 0.5 || demo.reliability.providerFailureRate !== 1 / 3) throw new BenchmarkError(1, 'demo self-test failed')
  return { selfTest: 'PASS', at1, at3, citation, demo }
}

async function compareBaseline(current, baselinePath, options) {
  if (baselinePath === undefined) return { regression: false }
  const baseline = await baselineSummary(baselinePath)
  const key = options.mode === 'base' ? 'base' : options.mode === 'enhanced' ? 'enhanced' : 'enhanced'
  const currentMetrics = current[key]
  const baselineMetrics = baseline?.[key]
  if (currentMetrics === undefined || baselineMetrics === undefined) return { regression: false, note: 'baseline preset not found' }
  const currentNdcg = currentMetrics.retrieval?.['@10']?.ndcg
  const baselineNdcg = baselineMetrics.retrieval?.['@10']?.ndcg
  const currentRecall = currentMetrics.retrieval?.['@10']?.recall
  const baselineRecall = baselineMetrics.retrieval?.['@10']?.recall
  const regression = (currentNdcg !== null && baselineNdcg !== null && currentNdcg < baselineNdcg - 0.03)
    || (currentRecall !== null && baselineRecall !== null && currentRecall < baselineRecall - 0.01)
  return { regression, currentNdcg, baselineNdcg, currentRecall, baselineRecall }
}

let baselineCache
function baselineSummary(path) {
  if (baselineCache !== undefined) return baselineCache
  baselineCache = readJson(resolve(ROOT, path)).then(document => document.summary ?? document)
  return baselineCache
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const manifest = await verifyManifest()
  if (options.selfTest) {
    const qrels = await readJson(resolve(BENCHMARK, 'qrels.json'))
    const splits = await readJson(resolve(BENCHMARK, 'splits.json'))
    if (qrels.cases.length !== manifest.dataset.count) throw new BenchmarkError(3, 'qrels count mismatch')
    if (splits.counts.dev !== 100 || splits.counts.publicTest !== 38) throw new BenchmarkError(3, 'split count mismatch')
    console.log(JSON.stringify({ ...selfTest(), manifest: 'PASS', qrels: qrels.cases.length, splits: splits.counts }, null, 2))
    return
  }

  let rows
  let track = options.track
  let summary
  if (options.replay !== undefined) {
    track = 'replay'
    rows = await replay(options.replay, options)
    summary = summarizeRows(rows, options.k)
  } else if (track === 'offline') {
    rows = await runOffline(options)
    summary = summarizeRows(rows, options.k)
  } else if (track === 'live') {
    rows = await runLive(options, manifest)
    summary = summarizeRows(rows, options.k)
  } else {
    const demo = await runDemo(options)
    summary = demo.summary
    rows = demo.rows
  }

  const comparison = await compareBaseline(summary, options.baseline, options)
  const output = {
    schemaVersion: 1,
    runId: `${track}-${Date.now()}`,
    track,
    dataset: manifest.dataset,
    options: { mode: options.mode, repeat: options.repeat, ablation: options.ablation, split: options.split, config: options.config, k: options.k, timeoutMs: options.timeoutMs, maxVariants: options.maxVariants },
    summary,
    comparison,
    rows,
  }
  console.log(JSON.stringify(output, null, 2))
  if (options.out !== undefined) {
    const path = resolve(ROOT, options.out)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify(output, null, 2)}\n`)
  }

  const unverRate = rows.length === 0 ? 0 : rows.filter(row => row.status === 'UNVER').length / rows.length
  if (options.maxUnverRate !== undefined && unverRate > options.maxUnverRate) process.exitCode = 2
  else if (comparison.regression === true) process.exitCode = 1
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = error instanceof BenchmarkError ? error.exitCode : 2
})
