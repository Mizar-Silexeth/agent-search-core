import type {
  NormalizedAdvisory,
  NormalizedReference,
  NormalizedSeverity,
} from './types.js'

export class SecurityParseError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SecurityParseError'
    this.code = code
  }
}

export interface ParsedKevCatalog {
  readonly entries: readonly NormalizedAdvisory[]
  readonly catalogVersion: string | undefined
  readonly releasedAt: string | undefined
  readonly skipped: number
}

export interface ParsedNvdResponse {
  readonly entries: readonly NormalizedAdvisory[]
  readonly totalResults: number | undefined
  readonly skipped: number
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function readTrimmedString(value: unknown): string | undefined {
  const text = readString(value)
  return text?.trim()
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (month < 1 || month > 12 || day < 1) return false
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= (daysInMonth[month - 1] ?? 0)
}

export function normalizeCveId(value: unknown): string | undefined {
  const text = readTrimmedString(value)
  if (text === undefined) return undefined
  const upper = text.toUpperCase()
  return /^CVE-\d{4}-\d{4,19}$/.test(upper) ? upper : undefined
}

export function normalizeDate(value: unknown): string | undefined {
  const text = readTrimmedString(value)
  if (text === undefined) return undefined

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [yearText, monthText, dayText] = text.split('-')
    const year = Number(yearText)
    const month = Number(monthText)
    const day = Number(dayText)
    if (!isValidCalendarDate(year, month, day)) return undefined
    const date = new Date(0)
    date.setUTCFullYear(year, month - 1, day)
    return date.toISOString()
  }

  const datePrefix = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ]|$)/.exec(text)
  if (datePrefix === null) return undefined
  const year = Number(datePrefix[1])
  const month = Number(datePrefix[2])
  const day = Number(datePrefix[3])
  if (!isValidCalendarDate(year, month, day)) return undefined

  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`
  const timestamp = Date.parse(withZone)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined
}

function normalizeHttpUrl(value: unknown): string | undefined {
  const text = readTrimmedString(value)
  if (text === undefined) return undefined
  try {
    const url = new URL(text)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.hostname = url.hostname.toLowerCase()
    return url.toString()
  } catch {
    return undefined
  }
}

function extractUrls(value: string): string[] {
  const matches = value.match(/https?:\/\/[^\s;<>"']+/gi) ?? []
  const urls: string[] = []
  for (const match of matches) {
    const trimmed = match.replace(/[),.;]+$/g, '')
    const url = normalizeHttpUrl(trimmed)
    if (url !== undefined) urls.push(url)
  }
  return [...new Set(urls)]
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function normalizeReferences(value: unknown): NormalizedReference[] {
  if (!Array.isArray(value)) return []
  const byUrl = new Map<string, { source: string | undefined; tags: string[] }>()

  for (const raw of value) {
    if (!isRecord(raw)) continue
    const url = normalizeHttpUrl(raw.url)
    if (url === undefined) continue
    const source = readTrimmedString(raw.source)
    const tags = readStringArray(raw.tags).map(tag => tag.trim())
    const existing = byUrl.get(url)
    if (existing === undefined) {
      byUrl.set(url, { source, tags: uniqueStrings(tags) })
    } else {
      existing.source ??= source
      existing.tags = uniqueStrings([...existing.tags, ...tags])
    }
  }

  return [...byUrl.entries()].slice(0, 100).map(([url, value]) => ({
    url,
    source: value.source,
    tags: value.tags,
  }))
}

function severityFromScore(score: number): NormalizedSeverity['label'] {
  if (score >= 9) return 'CRITICAL'
  if (score >= 7) return 'HIGH'
  if (score >= 4) return 'MEDIUM'
  if (score > 0) return 'LOW'
  return 'NONE'
}

function normalizeSeverityLabel(value: unknown, score: number): NormalizedSeverity['label'] {
  const label = readTrimmedString(value)?.toUpperCase()
  switch (label) {
    case 'CRITICAL':
    case 'HIGH':
    case 'MEDIUM':
    case 'LOW':
    case 'NONE':
      return label
    default:
      return severityFromScore(score)
  }
}

function selectSeverity(metrics: unknown): NormalizedSeverity | undefined {
  if (!isRecord(metrics)) return undefined
  const metricKeys = ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2'] as const
  const fallbackVersions: Record<(typeof metricKeys)[number], string> = {
    cvssMetricV40: '4.0',
    cvssMetricV31: '3.1',
    cvssMetricV30: '3.0',
    cvssMetricV2: '2.0',
  }

  for (const key of metricKeys) {
    const rawMetrics = metrics[key]
    if (!Array.isArray(rawMetrics)) continue
    const candidates: Array<{ rank: number; metric: JsonRecord; data: JsonRecord; score: number }> = []

    for (const rawMetric of rawMetrics) {
      if (!isRecord(rawMetric) || !isRecord(rawMetric.cvssData)) continue
      const scoreValue = rawMetric.cvssData.baseScore
      const score = typeof scoreValue === 'number' ? scoreValue : Number(scoreValue)
      if (!Number.isFinite(score) || score < 0 || score > 10) continue
      const source = readTrimmedString(rawMetric.source)?.toLowerCase()
      const type = readTrimmedString(rawMetric.type)
      const rank = source === 'nvd@nist.gov' && type === 'Primary'
        ? 0
        : type === 'Primary'
          ? 1
          : source === 'nvd@nist.gov'
            ? 2
            : 3
      candidates.push({ rank, metric: rawMetric, data: rawMetric.cvssData, score })
    }

    candidates.sort((a, b) => a.rank - b.rank)
    const selected = candidates[0]
    if (selected === undefined) continue
    return {
      label: normalizeSeverityLabel(selected.data.baseSeverity, selected.score),
      score: selected.score,
      version: readTrimmedString(selected.data.version) ?? fallbackVersions[key],
      vector: readTrimmedString(selected.data.vectorString),
      source: readTrimmedString(selected.metric.source),
      type: readTrimmedString(selected.metric.type),
    }
  }

  return undefined
}

function decodeCpePart(value: string): string {
  const decoded = value.replace(/\\(.)/g, '$1')
  try {
    return decodeURIComponent(decoded)
  } catch {
    return decoded
  }
}

function addCpeValues(raw: string, vendors: Set<string>, products: Set<string>): void {
  const parts = raw.split(':')
  if (parts[0]?.toLowerCase() !== 'cpe') return
  let vendor: string | undefined
  let product: string | undefined
  if (parts[1] === '2.3') {
    vendor = parts[3]
    product = parts[4]
  } else if (parts[1]?.startsWith('/')) {
    vendor = parts[2]
    product = parts[3]
  }
  if (vendor !== undefined && vendor !== '' && vendor !== '*') vendors.add(decodeCpePart(vendor))
  if (product !== undefined && product !== '' && product !== '*') products.add(decodeCpePart(product))
}

function collectCpeCriteria(value: unknown, vendors: Set<string>, products: Set<string>, depth = 0): void {
  if (depth > 20) return
  if (Array.isArray(value)) {
    for (const item of value) collectCpeCriteria(item, vendors, products, depth + 1)
    return
  }
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) {
    if (key === 'criteria' && typeof child === 'string') {
      addCpeValues(child, vendors, products)
    } else {
      collectCpeCriteria(child, vendors, products, depth + 1)
    }
  }
}

function extractVendorProduct(cve: JsonRecord): { vendors: string[]; products: string[] } {
  const vendors = new Set<string>()
  const products = new Set<string>()
  collectCpeCriteria(cve.configurations, vendors, products)

  if (Array.isArray(cve.affected)) {
    for (const rawAffected of cve.affected) {
      if (!isRecord(rawAffected)) continue
      const vendor = readTrimmedString(rawAffected.vendor)
      const product = readTrimmedString(rawAffected.product)
      if (vendor !== undefined) vendors.add(vendor)
      if (product !== undefined) products.add(product)
      if (Array.isArray(rawAffected.cpes)) {
        for (const cpe of rawAffected.cpes) {
          if (typeof cpe === 'string') addCpeValues(cpe, vendors, products)
        }
      }
    }
  }

  return { vendors: [...vendors].sort(), products: [...products].sort() }
}

function extractWeaknesses(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const weaknesses: string[] = []
  for (const rawWeakness of value) {
    if (!isRecord(rawWeakness) || !Array.isArray(rawWeakness.description)) continue
    for (const rawDescription of rawWeakness.description) {
      if (!isRecord(rawDescription)) continue
      const text = readTrimmedString(rawDescription.value)
      if (text !== undefined) weaknesses.push(text)
    }
  }
  return uniqueStrings(weaknesses)
}

export function parseKevCatalog(payload: unknown): ParsedKevCatalog {
  if (!isRecord(payload) || !Array.isArray(payload.vulnerabilities)) {
    throw new SecurityParseError('invalid_response', 'CISA KEV response is missing a vulnerabilities array')
  }

  const entries: NormalizedAdvisory[] = []
  let skipped = 0
  for (const raw of payload.vulnerabilities) {
    if (!isRecord(raw)) {
      skipped += 1
      continue
    }
    const cveId = normalizeCveId(raw.cveID)
    if (cveId === undefined) {
      skipped += 1
      continue
    }
    const notes = readString(raw.notes)
    const vendor = readTrimmedString(raw.vendorProject)
    const product = readTrimmedString(raw.product)
    const noteReferences = notes === undefined
      ? []
      : extractUrls(notes).map(url => ({ url, source: 'CISA KEV notes', tags: ['CISA KEV notes'] }))
    const cwes = readStringArray(raw.cwes).map(value => value.trim())

    entries.push({
      cveId,
      title: readString(raw.vulnerabilityName),
      vendor,
      product,
      vendors: vendor === undefined ? [] : [vendor],
      products: product === undefined ? [] : [product],
      description: readString(raw.shortDescription),
      kevDescription: readString(raw.shortDescription),
      nvdDescription: undefined,
      publishedAt: undefined,
      lastModifiedAt: undefined,
      dateAdded: normalizeDate(raw.dateAdded),
      dueDate: normalizeDate(raw.dueDate),
      requiredAction: readString(raw.requiredAction),
      knownExploited: true,
      knownRansomwareCampaignUse: readTrimmedString(raw.knownRansomwareCampaignUse),
      forensicTriage: readTrimmedString(raw.forensicTriage),
      notes,
      cwes,
      weaknesses: [],
      severity: undefined,
      references: normalizeReferences(noteReferences),
      vulnStatus: undefined,
      sources: ['cisa-kev'],
    })
  }

  return {
    entries,
    catalogVersion: readTrimmedString(payload.catalogVersion),
    releasedAt: normalizeDate(payload.dateReleased),
    skipped,
  }
}

export function parseNvdResponse(payload: unknown): ParsedNvdResponse {
  if (!isRecord(payload) || !Array.isArray(payload.vulnerabilities)) {
    throw new SecurityParseError('invalid_response', 'NVD response is missing a vulnerabilities array')
  }

  const entries: NormalizedAdvisory[] = []
  let skipped = 0
  for (const rawWrapper of payload.vulnerabilities) {
    if (!isRecord(rawWrapper) || !isRecord(rawWrapper.cve)) {
      skipped += 1
      continue
    }
    const cve = rawWrapper.cve
    const cveId = normalizeCveId(cve.id)
    if (cveId === undefined) {
      skipped += 1
      continue
    }

    const descriptions = Array.isArray(cve.descriptions) ? cve.descriptions : []
    const english = descriptions.find((item): item is JsonRecord =>
      isRecord(item) && typeof item.lang === 'string' && item.lang.toLowerCase().startsWith('en'),
    )
    const firstDescription = descriptions.find((item): item is JsonRecord => isRecord(item))
    const description = readString(english?.value) ?? readString(firstDescription?.value)
    const { vendors, products } = extractVendorProduct(cve)
    const cisaExploitAdd = readTrimmedString(cve.cisaExploitAdd)
    const cisaActionDue = readTrimmedString(cve.cisaActionDue)
    const cisaRequiredAction = readTrimmedString(cve.cisaRequiredAction)
    const cisaVulnerabilityName = readTrimmedString(cve.cisaVulnerabilityName)

    entries.push({
      cveId,
      title: cisaVulnerabilityName,
      vendor: vendors[0],
      product: products[0],
      vendors,
      products,
      description,
      kevDescription: undefined,
      nvdDescription: description,
      publishedAt: normalizeDate(cve.published),
      lastModifiedAt: normalizeDate(cve.lastModified),
      dateAdded: normalizeDate(cisaExploitAdd),
      dueDate: normalizeDate(cisaActionDue),
      requiredAction: cisaRequiredAction,
      knownExploited: cisaExploitAdd !== undefined
        || cisaActionDue !== undefined
        || cisaRequiredAction !== undefined
        || cisaVulnerabilityName !== undefined,
      knownRansomwareCampaignUse: undefined,
      forensicTriage: undefined,
      notes: undefined,
      cwes: [],
      weaknesses: extractWeaknesses(cve.weaknesses),
      severity: selectSeverity(cve.metrics),
      references: normalizeReferences(cve.references),
      vulnStatus: readTrimmedString(cve.vulnStatus),
      sources: ['nvd'],
    })
  }

  const totalResults = typeof payload.totalResults === 'number' && Number.isFinite(payload.totalResults)
    ? payload.totalResults
    : undefined
  return { entries, totalResults, skipped }
}

function mergeReferences(
  first: readonly NormalizedReference[],
  second: readonly NormalizedReference[],
): NormalizedReference[] {
  const byUrl = new Map<string, { source: string | undefined; tags: string[] }>()
  for (const reference of [...first, ...second]) {
    const existing = byUrl.get(reference.url)
    if (existing === undefined) {
      byUrl.set(reference.url, { source: reference.source, tags: [...reference.tags] })
    } else {
      existing.source ??= reference.source
      existing.tags = uniqueStrings([...existing.tags, ...reference.tags])
    }
  }
  return [...byUrl.entries()].slice(0, 100).map(([url, value]) => ({
    url,
    source: value.source,
    tags: value.tags,
  }))
}

export function mergeAdvisories(
  first: NormalizedAdvisory,
  second: NormalizedAdvisory,
): NormalizedAdvisory {
  if (first.cveId !== second.cveId) {
    throw new SecurityParseError('invalid_merge', `Cannot merge different CVEs: ${first.cveId} and ${second.cveId}`)
  }
  return {
    cveId: first.cveId,
    title: first.title ?? second.title,
    vendor: first.vendor ?? second.vendor,
    product: first.product ?? second.product,
    vendors: uniqueStrings([...first.vendors, ...second.vendors]),
    products: uniqueStrings([...first.products, ...second.products]),
    description: second.description ?? first.description,
    kevDescription: first.kevDescription ?? second.kevDescription,
    nvdDescription: second.nvdDescription ?? first.nvdDescription,
    publishedAt: second.publishedAt ?? first.publishedAt,
    lastModifiedAt: second.lastModifiedAt ?? first.lastModifiedAt,
    dateAdded: first.dateAdded ?? second.dateAdded,
    dueDate: first.dueDate ?? second.dueDate,
    requiredAction: first.requiredAction ?? second.requiredAction,
    knownExploited: first.knownExploited || second.knownExploited,
    knownRansomwareCampaignUse: first.knownRansomwareCampaignUse ?? second.knownRansomwareCampaignUse,
    forensicTriage: first.forensicTriage ?? second.forensicTriage,
    notes: first.notes ?? second.notes,
    cwes: uniqueStrings([...first.cwes, ...second.cwes]),
    weaknesses: uniqueStrings([...first.weaknesses, ...second.weaknesses]),
    severity: second.severity ?? first.severity,
    references: mergeReferences(first.references, second.references),
    vulnStatus: second.vulnStatus ?? first.vulnStatus,
    sources: uniqueStrings([...first.sources, ...second.sources]),
  }
}
