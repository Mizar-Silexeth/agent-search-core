#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { sanitizeHistoryDocument } from './privacy-filter.mjs'

const root = resolve(import.meta.dirname, '..')
const historyPath = resolve(import.meta.dirname, 'qrels/history-queries.json')
const outputPath = resolve(import.meta.dirname, 'qrels.json')
const rawHistoryDocument = JSON.parse(await readFile(historyPath, 'utf8'))
const historyDocument = sanitizeHistoryDocument(rawHistoryDocument)
await writeFile(historyPath, `${JSON.stringify(historyDocument, null, 2)}\n`)
const history = historyDocument.queries

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'from', 'by',
  'how', 'what', 'why', 'when', 'where', 'which', 'who', 'best', 'guide', 'tutorial',
  'site', 'github', 'arxiv', 'npm', 'official', 'original', 'paper', 'query', 'search',
  'www', 'http', 'https', 'com', 'org', 'net', 'io', 'ai', 'dev', 'gov', 'edu',
  'microsoft', 'apple', 'google', 'learn', 'support', 'docs',
])

function canonical(value) {
  try {
    const url = new URL(value)
    url.hash = ''
    url.hostname = url.hostname.toLowerCase()
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref$|source$)/i.test(key)) url.searchParams.delete(key)
    }
    return url.toString()
  } catch {
    return undefined
  }
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function contentTokens(value) {
  const text = String(value ?? '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, match => {
      try { return new URL(match).pathname } catch { return ' ' }
    })
    .replace(/\bsite\s*:\s*/gi, ' ')
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|ai|dev|gov|edu|co|uk|de|fr|jp|kr|cn)\b/gi, ' ')
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9._+-]*/g) ?? [])
    .filter(token => token.length >= 3 && !STOPWORDS.has(token))
}

function strongOverlap(query, result) {
  const queryTokens = new Set(contentTokens(query))
  const titleTokens = new Set(contentTokens(`${result.title ?? ''}\n${result.url ?? ''}`))
  if (queryTokens.size === 0) return false
  let shared = 0
  for (const token of queryTokens) if (titleTokens.has(token)) shared += 1
  return shared >= 2 || (shared === 1 && [...queryTokens].some(token => token.length >= 10 && titleTokens.has(token)))
}

function isRedirectUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase()
    return host === 'search.brave.com' || host.endsWith('.search.brave.com')
      || host === 'news.google.com' || host.endsWith('.news.google.com')
  } catch {
    return true
  }
}

function mustTerms(query) {
  const out = []
  const seen = new Set()
  for (const match of query.matchAll(/"([^"]{3,80})"/g)) {
    const value = match[1].trim()
    if (value !== '' && !seen.has(value.toLowerCase())) {
      seen.add(value.toLowerCase())
      out.push(value)
    }
  }
  for (const token of query.match(/\b(?:[A-Z]{2,}[A-Za-z0-9._+-]*|[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+|\d{4}\.\d{4,5}(?:v\d+)?|CVE-\d{4}-\d{4,})\b/g) ?? []) {
    if (!seen.has(token.toLowerCase())) {
      seen.add(token.toLowerCase())
      out.push(token)
    }
  }
  for (const token of contentTokens(query).sort((a, b) => b.length - a.length).slice(0, 2)) {
    if (!seen.has(token.toLowerCase())) {
      seen.add(token.toLowerCase())
      out.push(token)
    }
  }
  return out.slice(0, 4)
}

function inferProvider(item) {
  const expected = (item.expectedSources ?? []).join(' ').toLowerCase()
  const query = item.query.toLowerCase()
  if (expected.includes('github.com') || query.includes('site:github.com')) return 'github'
  if (expected.includes('arxiv.org')) return 'arxiv'
  if (expected.includes('npmjs.com') || (item.category === 'npm' && !query.includes('site:'))) return 'npm'
  if (item.category === 'news') return 'news'
  if (item.category === 'docs') return 'docs'
  if (item.category === 'site' || query.includes('site:')) return 'site'
  if (expected.includes('nvd.nist.gov') || expected.includes('cisa.gov') || item.category === 'security') return 'security'
  return item.category
}

function makeQrel(item) {
  const provider = inferProvider(item)
  if (!['github', 'npm', 'arxiv', 'docs', 'security', 'news', 'site'].includes(provider)) return undefined
  const expectedSources = item.expectedSources ?? []
  const relevant = []
  for (const url of item.expectedUrls ?? []) {
    const normalized = canonical(url)
    if (normalized !== undefined) relevant.push({ url: normalized, grade: 3 })
  }
  const uniqueRelevant = [...new Map(relevant.map(label => [label.url, label])).values()]
  const exactHosts = uniqueRelevant.map(label => {
    try { return new URL(label.url).hostname.toLowerCase() } catch { return '' }
  }).filter(Boolean)
  const relevantDomains = expectedSources
    .map(domain => domain.replace(/^\.+|\.+$/g, ''))
    .filter(domain => !exactHosts.some(host => hostMatches(host, domain)))
    .map(domain => ({ domain, grade: 1 }))

  // Historical search results are candidates only. They never become relevance labels.
  const candidates = []
  for (const result of item.topResults ?? []) {
    const normalized = canonical(result.url)
    if (normalized === undefined || isRedirectUrl(normalized)) continue
    const host = new URL(normalized).hostname.toLowerCase()
    const sourceMatch = expectedSources.length === 0 || expectedSources.some(domain => hostMatches(host, domain.replace(/^\.+|\.+$/g, '')))
    if (!sourceMatch || !strongOverlap(item.query, result)) continue
    candidates.push({
      url: normalized,
      suggestedGrade: item.topResultsScope === 'call' ? 1 : 2,
      scope: item.topResultsScope ?? 'query',
      scored: false,
    })
  }
  const uniqueCandidates = [...new Map(candidates.map(candidate => [candidate.url, candidate])).values()]
  if (uniqueRelevant.length === 0 && relevantDomains.length === 0) return undefined
  const terms = mustTerms(item.query)
  return {
    id: `Q-${item.id}`,
    query: item.query,
    provider,
    relevant: uniqueRelevant,
    relevantDomains,
    relevantUrlIncludes: [],
    ...(uniqueCandidates.length === 0 ? {} : { candidates: uniqueCandidates }),
    ...(terms.length === 0 ? {} : { mustTitleTerms: terms }),
    source: {
      type: 'dsh_history',
      file: 'eval/qrels/history-queries.json',
      id: item.id,
      time: item.time,
      evidenceStrength: item.evidenceStrength,
      expectedSourceBasis: item.expectedSourceBasis,
    },
    annotation: {
      method: uniqueRelevant.length > 0 ? 'dsh_history_expected_url' : 'dsh_history_expected_domain',
      confidence: uniqueRelevant.length > 0 || item.evidenceStrength >= 3 ? 'high' : 'medium',
      note: uniqueRelevant.length > 0
        ? 'Exact URL appears literally in the query. Historical topResults are retained only as unscored candidates.'
        : 'Domain-level qrel comes from explicit query constraints or follow-up evidence; historical topResults are unscored candidates.',
    },
  }
}

const qrels = history.map(makeQrel).filter(item => item !== undefined)
const localKnowledgeAnchors = [
  {
    id: 'Q-security-cve-2024-3400', query: 'CVE-2024-3400', provider: 'security',
    relevant: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/security.test.mjs', line: 265 },
  },
  {
    id: 'Q-security-pan-os', query: 'PAN-OS', provider: 'security',
    relevant: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/security.test.mjs', line: 141 },
  },
  {
    id: 'Q-security-vendor-product', query: 'vendor:"Palo Alto Networks" product:"PAN-OS"', provider: 'security',
    relevant: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/security.test.mjs', line: 165 },
  },
  {
    id: 'Q-security-cve-lowercase', query: 'cve-2024-3400', provider: 'security',
    relevant: [{ url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-3400', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/security.test.mjs', line: 195 },
  },
  {
    id: 'Q-local-knowledge-rollback', query: 'rollback', provider: 'knowledge',
    relevantTitles: [{ title: 'Rollback', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/knowledge.test.mjs', line: 69 },
  },
  {
    id: 'Q-local-knowledge-roll-prefix', query: 'roll', provider: 'knowledge',
    relevantTitles: [{ title: 'Rollback', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/knowledge.test.mjs', line: 113 },
  },
  {
    id: 'Q-local-knowledge-cjk', query: '回滚', provider: 'knowledge',
    relevantTitles: [{ title: '回滚', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/knowledge.test.mjs', line: 158 },
  },
  {
    id: 'Q-local-knowledge-diacritic', query: 'cafe', provider: 'knowledge',
    relevantTitles: [{ title: 'Café', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/knowledge.test.mjs', line: 308 },
  },
  {
    id: 'Q-local-knowledge-fenced', query: 'fencedcanarytoken', provider: 'knowledge',
    relevantTextIncludes: [{ text: 'fencedcanarytoken', grade: 3 }],
    source: { type: 'provider_test_anchor', file: 'tests/providers/knowledge.test.mjs', line: 292 },
  },
]
for (const item of localKnowledgeAnchors) {
  qrels.push({
    ...item,
    relevant: item.relevant ?? [],
    relevantDomains: item.relevantDomains ?? [],
    relevantUrlIncludes: item.relevantUrlIncludes ?? [],
    annotation: {
      method: 'provider_test_anchor',
      confidence: 'high',
      note: item.provider === 'knowledge'
        ? 'Local knowledge query and anchor are taken from an existing provider test and reproduced under eval/knowledge.'
        : 'Security query and anchor are taken from an existing provider test fixture and reproduced by the security provider contract.',
    },
  })
}
const seen = new Set()
const unique = qrels.filter(item => {
  const key = `${item.provider}\u0000${item.query.toLowerCase()}`
  if (seen.has(key)) return false
  seen.add(key)
  return true
})

const byProvider = {}
const byMethod = {}
for (const item of unique) {
  byProvider[item.provider] = (byProvider[item.provider] ?? 0) + 1
  byMethod[item.annotation.method] = (byMethod[item.annotation.method] ?? 0) + 1
}

if (unique.length < 100) throw new Error(`qrels count ${unique.length} is below the required 100`)

const document = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  description: 'Real web_search queries mined from DSH session history. Only literal query URLs and explicit expected domains are relevance labels; historical topResults are unscored candidates and call-scoped candidates are downgraded.',
  grading: {
    exactUrl: 3,
    urlIncludes: 2,
    domain: 1,
    title: 3,
    textIncludes: 3,
    candidate: 0,
  },
  stats: { total: unique.length, byProvider, byMethod },
  cases: unique,
}

await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`)
console.log(`wrote ${unique.length} qrels to ${outputPath}`)
console.log(JSON.stringify(document.stats, null, 2))
