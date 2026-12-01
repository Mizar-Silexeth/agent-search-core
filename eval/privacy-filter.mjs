const SENSITIVE_PATTERNS = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\b(?:api[_-]?key|password|passwd|secret|token|credential|private[_-]?key)\s*[:=]/i,
  /(?:\/Users\/|\/home\/|[A-Za-z]:\\)/,
  /\bsession-[a-z0-9-]{8,}\b/i,
  /\bcall_[a-z0-9_-]{8,}\b/i,
]

const ALLOWED_QUERY_FIELDS = new Set([
  'id', 'query', 'category', 'tags', 'time', 'resultIsError',
  'expectedSources', 'expectedUrls', 'expectedSourceBasis',
  'topResults', 'topResultsScope', 'evidenceStrength',
])

function containsSensitive(value) {
  if (typeof value !== 'string') return false
  return SENSITIVE_PATTERNS.some(pattern => pattern.test(value))
}

function sanitizeTopResults(value) {
  if (!Array.isArray(value)) return []
  return value.flatMap(result => {
    if (result === null || typeof result !== 'object' || Array.isArray(result)) return []
    const url = typeof result.url === 'string' ? result.url : ''
    const title = typeof result.title === 'string' ? result.title : ''
    const snippet = typeof result.snippet === 'string' ? result.snippet.slice(0, 500) : ''
    if (containsSensitive(url) || containsSensitive(title) || containsSensitive(snippet)) return []
    return [{ ...(title === '' ? {} : { title }), ...(url === '' ? {} : { url }), ...(snippet === '' ? {} : { snippet }) }]
  })
}

export function sanitizeHistoryDocument(document) {
  const source = document.source ?? {}
  const sanitizedSource = {
    method: typeof source.method === 'string' ? source.method : 'DSH web_search history extraction',
    ...(Number.isInteger(source.filesScanned) ? { filesScanned: source.filesScanned } : {}),
    ...(Number.isInteger(source.rawQueryOccurrences) ? { rawQueryOccurrences: source.rawQueryOccurrences } : {}),
    ...(Number.isInteger(source.uniqueAfterDedupAndPrivacyFilter) ? { uniqueAfterDedupAndPrivacyFilter: source.uniqueAfterDedupAndPrivacyFilter } : {}),
  }
  const queries = (Array.isArray(document.queries) ? document.queries : []).flatMap(item => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return []
    const query = typeof item.query === 'string' ? item.query : ''
    if (query === '' || containsSensitive(query)) return []
    const expectedSources = Array.isArray(item.expectedSources)
      ? item.expectedSources.filter(value => typeof value === 'string' && !containsSensitive(value))
      : []
    const expectedUrls = Array.isArray(item.expectedUrls)
      ? item.expectedUrls.filter(value => typeof value === 'string' && !containsSensitive(value))
      : []
    const basis = typeof item.expectedSourceBasis === 'string' && !containsSensitive(item.expectedSourceBasis)
      ? item.expectedSourceBasis
      : ''
    const clean = {}
    for (const [key, value] of Object.entries(item)) {
      if (!ALLOWED_QUERY_FIELDS.has(key)) continue
      if (key === 'expectedSources') clean[key] = expectedSources
      else if (key === 'expectedUrls') clean[key] = expectedUrls
      else if (key === 'expectedSourceBasis') clean[key] = basis
      else if (key === 'topResults') clean[key] = sanitizeTopResults(value)
      else clean[key] = value
    }
    return [clean]
  })
  return {
    ...document,
    source: sanitizedSource,
    queries,
    counts: {
      ...(document.counts ?? {}),
      selected: queries.length,
    },
  }
}
