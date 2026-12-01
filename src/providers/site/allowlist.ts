import type { SearchQuery } from '../../types.js'

export interface DomainRule {
  readonly hostname: string
  readonly port: string
  readonly includeSubdomains: boolean
}

export interface UrlRule {
  readonly origin: string
  readonly pathname: string
}

export interface SiteAllowlist {
  readonly domains: readonly DomainRule[]
  readonly urls: readonly UrlRule[]
}

export function parseHttpUrl(value: string, base?: string): URL | undefined {
  try {
    const url = new URL(value, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username !== '' || url.password !== '') return undefined
    url.hash = ''
    return url
  } catch {
    return undefined
  }
}

export function normalizeDomainRule(value: string): DomainRule | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const wildcard = trimmed.startsWith('*.')
  const candidate = wildcard ? trimmed.slice(2) : trimmed.replace(/^\.+/, '')
  if (candidate.length === 0) return undefined
  const url = parseHttpUrl(candidate.includes('://') ? candidate : `http://${candidate}`)
  if (url === undefined) return undefined
  if (url.pathname !== '/' || url.search !== '') return undefined
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  if (hostname.length === 0) return undefined
  return {
    hostname,
    port: url.port,
    includeSubdomains: wildcard || !candidate.includes('://'),
  }
}

export function normalizeUrlRule(value: string): UrlRule | undefined {
  const url = parseHttpUrl(value)
  if (url === undefined) return undefined
  return { origin: url.origin, pathname: url.pathname }
}

export function createAllowlist(domains: readonly string[], urls: readonly string[]): SiteAllowlist {
  return {
    domains: domains.map(normalizeDomainRule).filter((rule): rule is DomainRule => rule !== undefined),
    urls: urls.map(normalizeUrlRule).filter((rule): rule is UrlRule => rule !== undefined),
  }
}

function domainRuleMatches(url: URL, rule: DomainRule): boolean {
  if (rule.port !== '' && rule.port !== url.port) return false
  if (url.hostname.toLowerCase() === rule.hostname) return true
  return rule.includeSubdomains && url.hostname.toLowerCase().endsWith(`.${rule.hostname}`)
}

function urlRuleMatches(url: URL, rule: UrlRule): boolean {
  if (url.origin !== rule.origin) return false
  if (rule.pathname === '/') return true
  if (url.pathname === rule.pathname) return true
  return rule.pathname.endsWith('/')
    ? url.pathname.startsWith(rule.pathname)
    : url.pathname.startsWith(`${rule.pathname}/`)
}

export function isAllowedUrl(url: URL, allowlist: SiteAllowlist): boolean {
  return allowlist.domains.some(rule => domainRuleMatches(url, rule))
    || allowlist.urls.some(rule => urlRuleMatches(url, rule))
}

export function domainFilterMatches(url: URL, value: string): boolean {
  const rule = normalizeDomainRule(value)
  return rule !== undefined && domainRuleMatches(url, rule)
}

export function passesDomainFilters(url: URL, query: SearchQuery): boolean {
  const allowed = query.filters?.domains
  if (allowed !== undefined && allowed.length > 0 && !allowed.some(value => domainFilterMatches(url, value))) {
    return false
  }
  const excluded = query.filters?.excludeDomains
  if (excluded !== undefined && excluded.some(value => domainFilterMatches(url, value))) return false
  return true
}

export function isUrlInScope(url: URL, allowlist: SiteAllowlist, query: SearchQuery): boolean {
  return isAllowedUrl(url, allowlist) && passesDomainFilters(url, query)
}

export function sitemapOrigins(allowlist: SiteAllowlist): ReadonlySet<string> {
  return new Set(allowlist.urls.map(rule => rule.origin))
}

export function isSitemapUrlInScope(
  url: URL,
  allowlist: SiteAllowlist,
  query: SearchQuery,
  origins: ReadonlySet<string>,
): boolean {
  return passesDomainFilters(url, query) && (isAllowedUrl(url, allowlist) || origins.has(url.origin))
}

export function domainsFromUrls(values: readonly string[]): string[] {
  const domains = new Set<string>()
  for (const value of values) {
    const url = parseHttpUrl(value)
    if (url !== undefined) domains.add(url.host)
  }
  return [...domains]
}
