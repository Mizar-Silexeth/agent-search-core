import type {
  EvidenceCitation,
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchFilters,
  SearchProvider,
  SearchQuery,
} from '../../types.js'
import { stableId } from '../../util.js'
import { fetchJson, HttpJsonError } from './http.js'
import {
  mergeAdvisories,
  normalizeCveId,
  parseKevCatalog,
  parseNvdResponse,
  SecurityParseError,
  type ParsedKevCatalog,
  type ParsedNvdResponse,
} from './parse.js'
import type {
  NormalizedAdvisory,
  ParsedSecurityQuery,
  ResolvedSecurityOptions,
  SecurityProviderOptions,
} from './types.js'

export type { SecurityProviderOptions } from './types.js'

export const DEFAULT_SECURITY_PROVIDER_ID = 'security'

const DEFAULT_KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json'
const DEFAULT_NVD_URL = 'https://services.nvd.nist.gov/rest/json/cves/2.0'
const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

type JsonRecord = Record<string, unknown>

type LoadResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly diagnostic: ProviderDiagnostic }

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.floor(value)
}

function resolveOptions(
  base: SecurityProviderOptions,
  context: SearchContext,
): ResolvedSecurityOptions {
  const nested = isRecord(context.config.security) ? context.config.security : undefined
  const config = nested ?? context.config
  const nvdApiKey = nonEmptyString(base.nvdApiKey)
    ?? nonEmptyString(config.nvdApiKey)
    ?? nonEmptyString(process.env.NVD_API_KEY)

  return {
    kevUrl: nonEmptyString(base.kevUrl) ?? nonEmptyString(config.kevUrl) ?? DEFAULT_KEV_URL,
    nvdUrl: nonEmptyString(base.nvdUrl) ?? nonEmptyString(config.nvdUrl) ?? DEFAULT_NVD_URL,
    timeoutMs: positiveInteger(base.timeoutMs) ?? positiveInteger(config.timeoutMs) ?? DEFAULT_TIMEOUT_MS,
    maxResponseBytes: positiveInteger(base.maxResponseBytes)
      ?? positiveInteger(config.maxResponseBytes)
      ?? DEFAULT_MAX_RESPONSE_BYTES,
    nvdApiKey,
  }
}

function parseQuery(query: SearchQuery): ParsedSecurityQuery {
  const raw = query.text.trim()
  const fields: { cve: string | undefined; vendor: string | undefined; product: string | undefined } = {
    cve: undefined,
    vendor: undefined,
    product: undefined,
  }
  const fieldPattern = /\b(vendor|product|cve)\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/gi
  let freeText = raw
  for (const match of raw.matchAll(fieldPattern)) {
    const key = match[1]?.toLowerCase()
    const value = match[2] ?? match[3] ?? match[4]
    if (key === undefined || value === undefined || value.trim().length === 0) continue
    if (key === 'cve') fields.cve = value.trim()
    if (key === 'vendor') fields.vendor = value.trim()
    if (key === 'product') fields.product = value.trim()
  }
  freeText = freeText.replace(fieldPattern, ' ').trim()

  const metadata = query.filters?.metadata
  if (isRecord(metadata)) {
    fields.cve ??= nonEmptyString(metadata.cve) ?? nonEmptyString(metadata.cveId)
    fields.vendor ??= nonEmptyString(metadata.vendor) ?? nonEmptyString(metadata.vendorProject)
    fields.product ??= nonEmptyString(metadata.product)
  }

  const cve = fields.cve
  const exactCve = cve === undefined ? normalizeCveId(raw) : normalizeCveId(cve)
  const terms = exactCve !== undefined && cve === undefined
    ? []
    : freeText.length === 0
      ? []
      : freeText.split(/\s+/).map(term => term.toLowerCase())

  return {
    raw,
    exactCve,
    cve,
    vendor: fields.vendor,
    product: fields.product,
    terms,
  }
}

function diagnosticFromError(
  error: unknown,
  source: string,
  url: string,
  started: number,
): ProviderDiagnostic {
  const durationMs = Date.now() - started
  if (error instanceof HttpJsonError) {
    return {
      level: 'error',
      code: error.code,
      message: error.message,
      provider: DEFAULT_SECURITY_PROVIDER_ID,
      durationMs,
      metadata: {
        source,
        url,
        retryable: error.retryable,
        ...(error.status === undefined ? {} : { status: error.status }),
      },
    }
  }
  if (error instanceof SecurityParseError) {
    return {
      level: 'error',
      code: error.code,
      message: error.message,
      provider: DEFAULT_SECURITY_PROVIDER_ID,
      durationMs,
      metadata: { source, url },
    }
  }
  return {
    level: 'error',
    code: 'unexpected_error',
    message: error instanceof Error ? error.message : String(error),
    provider: DEFAULT_SECURITY_PROVIDER_ID,
    durationMs,
    metadata: { source, url },
  }
}

function skippedDiagnostic(source: string, skipped: number): ProviderDiagnostic {
  return {
    level: 'warn',
    code: 'records_skipped',
    message: `Skipped ${skipped} malformed ${source} record(s)`,
    provider: DEFAULT_SECURITY_PROVIDER_ID,
    metadata: { source, skipped },
  }
}

async function loadKevCatalog(
  options: ResolvedSecurityOptions,
  context: SearchContext,
): Promise<LoadResult<ParsedKevCatalog>> {
  const started = Date.now()
  try {
    const payload = await fetchJson(options.kevUrl, {
      signal: context.signal,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: options.maxResponseBytes,
    })
    return { ok: true, value: parseKevCatalog(payload) }
  } catch (error) {
    return { ok: false, diagnostic: diagnosticFromError(error, 'cisa-kev', options.kevUrl, started) }
  }
}

async function loadNvdCve(
  cveId: string,
  options: ResolvedSecurityOptions,
  context: SearchContext,
): Promise<LoadResult<ParsedNvdResponse>> {
  const started = Date.now()
  let requestUrl = options.nvdUrl
  try {
    const url = new URL(options.nvdUrl)
    url.searchParams.set('cveId', cveId)
    requestUrl = url.toString()
    const payload = await fetchJson(requestUrl, {
      signal: context.signal,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: options.maxResponseBytes,
      headers: options.nvdApiKey === undefined ? {} : { apiKey: options.nvdApiKey },
    })
    return { ok: true, value: parseNvdResponse(payload) }
  } catch (error) {
    return { ok: false, diagnostic: diagnosticFromError(error, 'nvd', requestUrl, started) }
  }
}

function normalized(value: string): string {
  return value.toLowerCase()
}

function advisoryHaystack(advisory: NormalizedAdvisory): string {
  return normalized([
    advisory.cveId,
    advisory.title ?? '',
    advisory.vendor ?? '',
    advisory.product ?? '',
    ...advisory.vendors,
    ...advisory.products,
    advisory.description ?? '',
    advisory.notes ?? '',
    ...advisory.cwes,
    ...advisory.weaknesses,
  ].join(' '))
}

function matchesQuery(advisory: NormalizedAdvisory, query: ParsedSecurityQuery): boolean {
  if (query.cve !== undefined && !advisory.cveId.toLowerCase().includes(query.cve.toLowerCase())) {
    return false
  }
  if (query.vendor !== undefined) {
    const vendor = normalized(query.vendor)
    const vendors = normalized([advisory.vendor ?? '', ...advisory.vendors].join(' '))
    if (!vendors.includes(vendor)) return false
  }
  if (query.product !== undefined) {
    const product = normalized(query.product)
    const products = normalized([advisory.product ?? '', ...advisory.products].join(' '))
    if (!products.includes(product)) return false
  }
  const haystack = advisoryHaystack(advisory)
  return query.terms.every(term => haystack.includes(term))
}

function matchesDateFilters(
  advisory: NormalizedAdvisory,
  filters: SearchFilters | undefined,
  now: Date,
): boolean {
  if (filters === undefined) return true
  const rawDate = advisory.publishedAt ?? advisory.dateAdded
  const timestamp = rawDate === undefined ? Number.NaN : Date.parse(rawDate)
  const hasDate = Number.isFinite(timestamp)
  const since = filters.since === undefined ? Number.NaN : Date.parse(filters.since)
  const until = filters.until === undefined ? Number.NaN : Date.parse(filters.until)
  const maxAgeDays = filters.maxAgeDays

  if (Number.isFinite(since) && (!hasDate || timestamp < since)) return false
  if (Number.isFinite(until) && (!hasDate || timestamp > until)) return false
  if (maxAgeDays !== undefined && Number.isFinite(maxAgeDays)) {
    if (!hasDate) return false
    const ageDays = (now.getTime() - timestamp) / 86_400_000
    if (ageDays > maxAgeDays) return false
  }
  return true
}

function scoreAdvisory(
  advisory: NormalizedAdvisory,
  query: ParsedSecurityQuery,
  now: Date,
): number {
  let score = 1
  if (query.exactCve !== undefined && query.exactCve === advisory.cveId) score += 100
  if (query.cve !== undefined && advisory.cveId.toLowerCase().includes(query.cve.toLowerCase())) score += 40
  if (query.vendor !== undefined) {
    score += normalized(advisory.vendor ?? '') === normalized(query.vendor) ? 30 : 10
  }
  if (query.product !== undefined) {
    score += normalized(advisory.product ?? '') === normalized(query.product) ? 25 : 10
  }
  if (query.terms.length > 0 && matchesQuery(advisory, { ...query, cve: undefined, vendor: undefined, product: undefined })) {
    score += 15
  }
  if (advisory.knownExploited) score += 20
  if (advisory.severity !== undefined) score += advisory.severity.score
  const rawDate = advisory.publishedAt ?? advisory.dateAdded
  if (rawDate !== undefined) {
    const ageDays = Math.max(0, (now.getTime() - Date.parse(rawDate)) / 86_400_000)
    if (Number.isFinite(ageDays)) score += Math.max(0, 5 - ageDays / 365)
  }
  return Math.round(score * 100) / 100
}

function compareAdvisories(
  first: { advisory: NormalizedAdvisory; score: number },
  second: { advisory: NormalizedAdvisory; score: number },
): number {
  if (first.score !== second.score) return second.score - first.score
  if (first.advisory.knownExploited !== second.advisory.knownExploited) {
    return first.advisory.knownExploited ? -1 : 1
  }
  const firstTime = Date.parse(first.advisory.publishedAt ?? first.advisory.dateAdded ?? '')
  const secondTime = Date.parse(second.advisory.publishedAt ?? second.advisory.dateAdded ?? '')
  if (Number.isFinite(firstTime) && Number.isFinite(secondTime) && firstTime !== secondTime) {
    return secondTime - firstTime
  }
  return first.advisory.cveId.localeCompare(second.advisory.cveId)
}

function buildCitations(advisory: NormalizedAdvisory): EvidenceCitation[] {
  const citations: EvidenceCitation[] = []
  if (advisory.kevDescription !== undefined) {
    citations.push({
      quote: advisory.kevDescription,
      locator: `CISA KEV ${advisory.cveId} shortDescription`,
    })
  }
  if (
    advisory.nvdDescription !== undefined
    && advisory.nvdDescription !== advisory.kevDescription
  ) {
    citations.push({
      quote: advisory.nvdDescription,
      locator: `NVD CVE API ${advisory.cveId} descriptions`,
    })
  }
  return citations
}

function buildContent(advisory: NormalizedAdvisory): string {
  const lines = [advisory.cveId]
  if (advisory.title !== undefined) lines.push(`Title: ${advisory.title}`)
  if (advisory.vendor !== undefined) lines.push(`Vendor: ${advisory.vendor}`)
  if (advisory.product !== undefined) lines.push(`Product: ${advisory.product}`)
  if (advisory.severity !== undefined) {
    lines.push(`Severity: ${advisory.severity.label} (${advisory.severity.score}, CVSS ${advisory.severity.version})`)
  }
  if (advisory.publishedAt !== undefined) lines.push(`Published: ${advisory.publishedAt}`)
  if (advisory.lastModifiedAt !== undefined) lines.push(`Last modified: ${advisory.lastModifiedAt}`)
  if (advisory.dateAdded !== undefined) lines.push(`KEV date added: ${advisory.dateAdded}`)
  if (advisory.dueDate !== undefined) lines.push(`KEV due date: ${advisory.dueDate}`)
  lines.push(`Known exploited: ${advisory.knownExploited ? 'yes' : 'no'}`)
  if (advisory.description !== undefined) lines.push(`Description: ${advisory.description}`)
  if (advisory.requiredAction !== undefined) lines.push(`Required action: ${advisory.requiredAction}`)
  if (advisory.references.length > 0) {
    lines.push('References:')
    for (const reference of advisory.references) lines.push(`- ${reference.url}`)
  }
  return lines.join('\n')
}

function buildMetadata(advisory: NormalizedAdvisory): Readonly<Record<string, unknown>> {
  const metadata: Record<string, unknown> = {
    cveId: advisory.cveId,
    knownExploited: advisory.knownExploited,
    sources: advisory.sources,
    references: advisory.references,
    cwes: advisory.cwes,
    weaknesses: advisory.weaknesses,
    dates: {
      publishedAt: advisory.publishedAt,
      lastModifiedAt: advisory.lastModifiedAt,
      catalogAddedAt: advisory.dateAdded,
      dateAdded: advisory.dateAdded,
      dueDate: advisory.dueDate,
    },
  }
  if (advisory.title !== undefined) metadata.vulnerabilityName = advisory.title
  if (advisory.vendor !== undefined) metadata.vendor = advisory.vendor
  if (advisory.product !== undefined) metadata.product = advisory.product
  if (advisory.vendors.length > 0) metadata.vendors = advisory.vendors
  if (advisory.products.length > 0) metadata.products = advisory.products
  if (advisory.severity !== undefined) {
    metadata.severity = advisory.severity.label.toLowerCase()
    metadata.severityScore = advisory.severity.score
    metadata.severityVersion = advisory.severity.version
    if (advisory.severity.vector !== undefined) metadata.severityVector = advisory.severity.vector
    if (advisory.severity.source !== undefined) metadata.severitySource = advisory.severity.source
    if (advisory.severity.type !== undefined) metadata.severityType = advisory.severity.type
  }
  if (advisory.publishedAt !== undefined) metadata.publishedAt = advisory.publishedAt
  if (advisory.lastModifiedAt !== undefined) metadata.lastModifiedAt = advisory.lastModifiedAt
  if (advisory.dateAdded !== undefined) {
    metadata.catalogAddedAt = advisory.dateAdded
    metadata.dateAdded = advisory.dateAdded
  }
  if (advisory.dueDate !== undefined) metadata.dueDate = advisory.dueDate
  if (advisory.requiredAction !== undefined) metadata.requiredAction = advisory.requiredAction
  if (advisory.knownRansomwareCampaignUse !== undefined) {
    metadata.knownRansomwareCampaignUse = advisory.knownRansomwareCampaignUse
  }
  if (advisory.forensicTriage !== undefined) metadata.forensicTriage = advisory.forensicTriage
  if (advisory.notes !== undefined) metadata.notes = advisory.notes
  if (advisory.vulnStatus !== undefined) metadata.vulnStatus = advisory.vulnStatus
  return metadata
}

function toEvidence(
  advisory: NormalizedAdvisory,
  score: number,
  includeContent: boolean,
): SearchEvidence {
  const description = advisory.description
    ?? advisory.requiredAction
    ?? advisory.title
    ?? advisory.cveId
  const snippet = description.replace(/\s+/g, ' ').trim().slice(0, 600)
  const citations = buildCitations(advisory)
  return {
    id: stableId(DEFAULT_SECURITY_PROVIDER_ID, `cve:${advisory.cveId}`),
    provider: DEFAULT_SECURITY_PROVIDER_ID,
    kind: 'security',
    title: advisory.title ?? advisory.cveId,
    url: `https://nvd.nist.gov/vuln/detail/${advisory.cveId}`,
    snippet,
    score,
    citations,
    metadata: buildMetadata(advisory),
    ...(advisory.publishedAt === undefined ? {} : { publishedAt: advisory.publishedAt }),
    ...(includeContent && citations.length > 0 ? { content: buildContent(advisory) } : {}),
  }
}

function emptyResult(diagnostic: ProviderDiagnostic): ProviderResult {
  return { items: [], diagnostics: [diagnostic] }
}

export function createSecurityProvider(options: SecurityProviderOptions = {}): SearchProvider {
  return {
    id: DEFAULT_SECURITY_PROVIDER_ID,
    kinds: ['security'] as const,
    async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
      const parsedQuery = parseQuery(query)
      if (
        parsedQuery.raw.length === 0
        && parsedQuery.cve === undefined
        && parsedQuery.vendor === undefined
        && parsedQuery.product === undefined
        && parsedQuery.terms.length === 0
      ) {
        return emptyResult({
          level: 'info',
          code: 'empty_query',
          message: 'Security search requires a CVE, vendor, product, or keyword',
          provider: DEFAULT_SECURITY_PROVIDER_ID,
        })
      }
      if (context.signal.aborted) {
        return emptyResult({
          level: 'error',
          code: 'aborted',
          message: 'Security search aborted by caller',
          provider: DEFAULT_SECURITY_PROVIDER_ID,
        })
      }

      const resolved = resolveOptions(options, context)
      const diagnostics: ProviderDiagnostic[] = []
      let advisories: readonly NormalizedAdvisory[] = []

      if (parsedQuery.exactCve !== undefined) {
        const [kevResult, nvdResult] = await Promise.all([
          loadKevCatalog(resolved, context),
          loadNvdCve(parsedQuery.exactCve, resolved, context),
        ])

        if (kevResult.ok) {
          if (kevResult.value.skipped > 0) diagnostics.push(skippedDiagnostic('cisa-kev', kevResult.value.skipped))
        } else {
          diagnostics.push(kevResult.diagnostic)
        }
        if (nvdResult.ok) {
          if (nvdResult.value.skipped > 0) diagnostics.push(skippedDiagnostic('nvd', nvdResult.value.skipped))
        } else {
          diagnostics.push(nvdResult.diagnostic)
        }

        const kevEntry = kevResult.ok
          ? kevResult.value.entries.find(entry => entry.cveId === parsedQuery.exactCve)
          : undefined
        const nvdEntry = nvdResult.ok
          ? nvdResult.value.entries.find(entry => entry.cveId === parsedQuery.exactCve)
          : undefined
        if (kevEntry !== undefined && nvdEntry !== undefined) advisories = [mergeAdvisories(kevEntry, nvdEntry)]
        else if (kevEntry !== undefined) advisories = [kevEntry]
        else if (nvdEntry !== undefined) advisories = [nvdEntry]

        if (nvdEntry === undefined && nvdResult.ok) {
          diagnostics.push({
            level: 'info',
            code: 'cve_not_found_nvd',
            message: `NVD returned no record for ${parsedQuery.exactCve}`,
            provider: DEFAULT_SECURITY_PROVIDER_ID,
            metadata: { cveId: parsedQuery.exactCve, totalResults: nvdResult.value.totalResults },
          })
        }
      } else {
        const kevResult = await loadKevCatalog(resolved, context)
        if (kevResult.ok) {
          if (kevResult.value.skipped > 0) diagnostics.push(skippedDiagnostic('cisa-kev', kevResult.value.skipped))
          advisories = kevResult.value.entries
        } else {
          diagnostics.push(kevResult.diagnostic)
        }
      }

      const matching = advisories
        .filter(advisory => matchesQuery(advisory, parsedQuery))
        .filter(advisory => matchesDateFilters(advisory, query.filters, context.now))
        .map(advisory => ({ advisory, score: scoreAdvisory(advisory, parsedQuery, context.now) }))
        .sort(compareAdvisories)

      const requestedLimit = query.limit
      const parsedLimit = requestedLimit !== undefined && Number.isFinite(requestedLimit)
        ? Math.floor(requestedLimit)
        : DEFAULT_LIMIT
      const limit = Math.max(1, Math.min(MAX_LIMIT, parsedLimit))
      const includeContent = query.filters?.includeContent === true
      const items = matching.slice(0, limit).map(({ advisory, score }) =>
        toEvidence(advisory, score, includeContent),
      )

      if (items.length === 0 && !diagnostics.some(diagnostic => diagnostic.level === 'error')) {
        diagnostics.push({
          level: 'info',
          code: 'no_matches',
          message: `No security advisories matched ${JSON.stringify(parsedQuery.raw)}`,
          provider: DEFAULT_SECURITY_PROVIDER_ID,
          metadata: { query: parsedQuery.raw, candidates: advisories.length },
        })
      }

      return { items, diagnostics }
    },
  }
}
