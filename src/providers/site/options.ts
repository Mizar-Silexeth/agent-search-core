export interface SiteProviderOptions {
  /** Hostnames to allow. A bare domain also allows its subdomains. */
  readonly domains?: readonly string[]
  /** HTTP(S) URL prefixes to allow. */
  readonly urls?: readonly string[]
  /** Explicit sitemap URLs or sitemap indexes. */
  readonly sitemaps?: readonly string[]
  /** Aliases accepted from persisted configuration. */
  readonly allowedDomains?: readonly string[]
  readonly allowedUrls?: readonly string[]
  /** Alias for URL-prefix scopes. */
  readonly roots?: readonly string[]
  readonly sitemapUrls?: readonly string[]
  /** Include extracted page text in evidence. Pages are fetched either way. */
  readonly includeContent?: boolean
  /** Test-only operator switch: allow HTTP(S) to loopback addresses. Never enable in production. */
  readonly allowInsecureLocalhost?: boolean
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly maxSitemaps?: number
  readonly maxSitemapDepth?: number
  readonly maxCandidates?: number
  readonly maxPageFetches?: number
  readonly maxRedirects?: number
  readonly concurrency?: number
  readonly maxContentChars?: number
  readonly maxSnippetChars?: number
  readonly userAgent?: string
}

export interface ResolvedSiteOptions {
  readonly domains: readonly string[]
  readonly urls: readonly string[]
  readonly sitemaps: readonly string[]
  readonly includeContent: boolean
  readonly allowInsecureLocalhost: boolean
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly maxSitemaps: number
  readonly maxSitemapDepth: number
  readonly maxCandidates: number
  readonly maxPageFetches: number
  readonly maxRedirects: number
  readonly concurrency: number
  readonly maxContentChars: number
  readonly maxSnippetChars: number
  readonly userAgent: string
  readonly warnings: readonly string[]
}

const DEFAULTS = {
  includeContent: true,
  allowInsecureLocalhost: false,
  timeoutMs: 8_000,
  maxResponseBytes: 2_000_000,
  maxSitemaps: 12,
  maxSitemapDepth: 2,
  maxCandidates: 500,
  maxPageFetches: 12,
  maxRedirects: 5,
  concurrency: 4,
  maxContentChars: 50_000,
  maxSnippetChars: 360,
  userAgent: 'agent-search-core-site/0.1 (+local-first)',
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return undefined
  return value
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function readInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

function contextSource(config: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (isRecord(config.site)) return config.site
  if (isRecord(config.providers) && isRecord(config.providers.site)) return config.providers.site
  return config
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(value => value.length > 0))]
}

function readAliasedArray(
  source: Record<string, unknown>,
  keys: readonly string[],
  fallback: readonly string[],
  label: string,
  warnings: string[],
): string[] {
  const present = keys.filter(key => source[key] !== undefined)
  if (present.length === 0) return uniqueStrings(fallback)
  const values: string[] = []
  for (const key of present) {
    const parsed = readStringArray(source[key])
    if (parsed === undefined) warnings.push(`site.${key} must be an array of strings`)
    else values.push(...parsed)
  }
  if (values.some(value => value.trim().length === 0)) {
    warnings.push(`${label} accepts only non-empty strings`)
  }
  return uniqueStrings(values)
}

export function resolveSiteOptions(
  defaults: SiteProviderOptions,
  config: Readonly<Record<string, unknown>>,
): ResolvedSiteOptions {
  const source = contextSource(config)
  const warnings: string[] = []

  const domains = readAliasedArray(
    source,
    ['domains', 'allowedDomains'],
    [...(defaults.domains ?? []), ...(defaults.allowedDomains ?? [])],
    'site.domains',
    warnings,
  )
  const urls = readAliasedArray(
    source,
    ['urls', 'allowedUrls', 'roots'],
    [...(defaults.urls ?? []), ...(defaults.allowedUrls ?? []), ...(defaults.roots ?? [])],
    'site.urls',
    warnings,
  )
  const sitemaps = readAliasedArray(
    source,
    ['sitemaps', 'sitemapUrls'],
    [...(defaults.sitemaps ?? []), ...(defaults.sitemapUrls ?? [])],
    'site.sitemaps',
    warnings,
  )

  const rawIncludeContent = source.includeContent ?? defaults.includeContent
  const includeContent = readBoolean(rawIncludeContent) ?? DEFAULTS.includeContent
  if (rawIncludeContent !== undefined && readBoolean(rawIncludeContent) === undefined) {
    warnings.push('site.includeContent must be a boolean')
  }

  const rawAllowInsecureLocalhost = defaults.allowInsecureLocalhost
  const allowInsecureLocalhost = readBoolean(rawAllowInsecureLocalhost) ?? DEFAULTS.allowInsecureLocalhost
  if (rawAllowInsecureLocalhost !== undefined && readBoolean(rawAllowInsecureLocalhost) === undefined) {
    warnings.push('site.allowInsecureLocalhost must be a boolean')
  }

  const rawUserAgent = source.userAgent ?? defaults.userAgent
  const userAgent = typeof rawUserAgent === 'string' && rawUserAgent.trim().length > 0
    ? rawUserAgent.trim().slice(0, 200)
    : DEFAULTS.userAgent
  if (source.userAgent !== undefined && typeof source.userAgent !== 'string') {
    warnings.push('site.userAgent must be a string')
  }

  return {
    domains,
    urls,
    sitemaps,
    includeContent,
    allowInsecureLocalhost,
    timeoutMs: readInteger(source.timeoutMs ?? defaults.timeoutMs, DEFAULTS.timeoutMs, 1, 120_000),
    maxResponseBytes: readInteger(
      source.maxResponseBytes ?? defaults.maxResponseBytes,
      DEFAULTS.maxResponseBytes,
      1_024,
      50 * 1024 * 1024,
    ),
    maxSitemaps: readInteger(source.maxSitemaps ?? defaults.maxSitemaps, DEFAULTS.maxSitemaps, 1, 64),
    maxSitemapDepth: readInteger(
      source.maxSitemapDepth ?? defaults.maxSitemapDepth,
      DEFAULTS.maxSitemapDepth,
      0,
      5,
    ),
    maxCandidates: readInteger(
      source.maxCandidates ?? defaults.maxCandidates,
      DEFAULTS.maxCandidates,
      1,
      50_000,
    ),
    maxPageFetches: readInteger(
      source.maxPageFetches ?? defaults.maxPageFetches,
      DEFAULTS.maxPageFetches,
      1,
      50,
    ),
    maxRedirects: readInteger(source.maxRedirects ?? defaults.maxRedirects, DEFAULTS.maxRedirects, 0, 10),
    concurrency: readInteger(source.concurrency ?? defaults.concurrency, DEFAULTS.concurrency, 1, 16),
    maxContentChars: readInteger(
      source.maxContentChars ?? defaults.maxContentChars,
      DEFAULTS.maxContentChars,
      100,
      200_000,
    ),
    maxSnippetChars: readInteger(
      source.maxSnippetChars ?? defaults.maxSnippetChars,
      DEFAULTS.maxSnippetChars,
      40,
      2_000,
    ),
    userAgent,
    warnings,
  }
}
