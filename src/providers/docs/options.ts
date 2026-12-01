export interface DocsProviderOptions {
  /** Documentation roots. Each root discovers `<root>/sitemap.xml`. */
  readonly roots?: readonly string[]
  /** Explicit sitemap URLs, including sitemap indexes. */
  readonly sitemaps?: readonly string[]
  /** Fetch and extract page text when true. Query filters can override this. */
  readonly includeContent?: boolean
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly maxSitemaps?: number
  readonly maxUrls?: number
  readonly maxPageFetches?: number
  readonly maxContentChars?: number
  readonly maxSnippetChars?: number
  readonly userAgent?: string
}

export interface ResolvedDocsOptions {
  readonly roots: readonly string[]
  readonly sitemaps: readonly string[]
  readonly includeContent: boolean
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly maxSitemaps: number
  readonly maxUrls: number
  readonly maxPageFetches: number
  readonly maxContentChars: number
  readonly maxSnippetChars: number
  readonly userAgent: string
  readonly warnings: readonly string[]
}

const DEFAULTS = {
  includeContent: false,
  timeoutMs: 5_000,
  maxResponseBytes: 2_000_000,
  maxSitemaps: 16,
  maxUrls: 5_000,
  maxPageFetches: 8,
  maxContentChars: 20_000,
  maxSnippetChars: 360,
  userAgent: 'agent-search-core-docs/0.1 (+local-first)',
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
  if (isRecord(config.docs)) return config.docs
  if (isRecord(config.providers) && isRecord(config.providers.docs)) return config.providers.docs
  return config
}

export function resolveDocsOptions(
  defaults: DocsProviderOptions,
  config: Readonly<Record<string, unknown>>,
): ResolvedDocsOptions {
  const source = contextSource(config)
  const warnings: string[] = []

  const roots = readStringArray(source.roots) ?? defaults.roots ?? []
  const sitemaps = readStringArray(source.sitemaps) ?? defaults.sitemaps ?? []
  if (source.roots !== undefined && readStringArray(source.roots) === undefined) {
    warnings.push('docs.roots must be an array of strings')
  }
  if (source.sitemaps !== undefined && readStringArray(source.sitemaps) === undefined) {
    warnings.push('docs.sitemaps must be an array of strings')
  }

  const rawIncludeContent = source.includeContent ?? defaults.includeContent
  const includeContent = readBoolean(rawIncludeContent) ?? DEFAULTS.includeContent
  if (rawIncludeContent !== undefined && readBoolean(rawIncludeContent) === undefined) {
    warnings.push('docs.includeContent must be a boolean')
  }

  const rawUserAgent = source.userAgent ?? defaults.userAgent
  const userAgent = typeof rawUserAgent === 'string' && rawUserAgent.trim().length > 0
    ? rawUserAgent.trim().slice(0, 200)
    : DEFAULTS.userAgent
  if (source.userAgent !== undefined && typeof source.userAgent !== 'string') {
    warnings.push('docs.userAgent must be a string')
  }

  return {
    roots: [...roots],
    sitemaps: [...sitemaps],
    includeContent,
    timeoutMs: readInteger(source.timeoutMs ?? defaults.timeoutMs, DEFAULTS.timeoutMs, 1, 120_000),
    maxResponseBytes: readInteger(
      source.maxResponseBytes ?? defaults.maxResponseBytes,
      DEFAULTS.maxResponseBytes,
      1_024,
      50 * 1024 * 1024,
    ),
    maxSitemaps: readInteger(source.maxSitemaps ?? defaults.maxSitemaps, DEFAULTS.maxSitemaps, 1, 64),
    maxUrls: readInteger(source.maxUrls ?? defaults.maxUrls, DEFAULTS.maxUrls, 1, 50_000),
    maxPageFetches: readInteger(source.maxPageFetches ?? defaults.maxPageFetches, DEFAULTS.maxPageFetches, 0, 50),
    maxContentChars: readInteger(
      source.maxContentChars ?? defaults.maxContentChars,
      DEFAULTS.maxContentChars,
      100,
      100_000,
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
