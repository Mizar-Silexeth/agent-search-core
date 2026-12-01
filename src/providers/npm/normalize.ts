import { ProviderError } from '../../types.js'
import type { ProviderDiagnostic, SearchEvidence } from '../../types.js'
import { stableId } from '../../util.js'

export interface ParsedNpmSearch {
  readonly items: readonly SearchEvidence[]
  readonly diagnostics: readonly ProviderDiagnostic[]
  readonly total?: number
}

export function parseNpmSearchPayload(payload: unknown): ParsedNpmSearch {
  if (!isRecord(payload) || !Array.isArray(payload.objects)) {
    throw new ProviderError(
      'npm',
      'npm_invalid_response',
      'npm registry response must contain an objects array',
    )
  }

  const items: SearchEvidence[] = []
  const diagnostics: ProviderDiagnostic[] = []
  const seen = new Set<string>()

  for (let index = 0; index < payload.objects.length; index += 1) {
    const raw = payload.objects[index]
    if (!isRecord(raw) || !isRecord(raw.package)) {
      diagnostics.push({
        level: 'warn',
        code: 'npm_invalid_item',
        message: 'Skipped an npm search item without a package object',
        provider: 'npm',
        metadata: { index },
      })
      continue
    }

    const normalized = normalizePackage(raw)
    if (normalized === undefined) {
      diagnostics.push({
        level: 'warn',
        code: 'npm_invalid_item',
        message: 'Skipped an npm search item without a valid package name',
        provider: 'npm',
        metadata: { index },
      })
      continue
    }

    if (seen.has(normalized.name)) continue
    seen.add(normalized.name)
    items.push(normalized.evidence)
  }

  const total = typeof payload.total === 'number'
    && Number.isFinite(payload.total)
    && payload.total >= 0
    ? Math.floor(payload.total)
    : undefined

  return {
    items,
    diagnostics,
    ...(total === undefined ? {} : { total }),
  }
}

function normalizePackage(raw: Record<string, unknown>): { name: string; evidence: SearchEvidence } | undefined {
  const packageValue = raw.package
  if (!isRecord(packageValue)) return undefined

  const name = trimmedString(packageValue.name)
  if (name === undefined || name.length > 214 || /[\u0000-\u001f\u007f]/.test(name)) return undefined

  const version = trimmedString(packageValue.version)
  const description = collapsedString(packageValue.description)
  const keywords = normalizeKeywords(packageValue.keywords)
  const publisher = normalizePublisher(packageValue.publisher)
  const author = normalizeAuthor(packageValue.author)
  const maintainers = normalizeMaintainers(packageValue.maintainers)
  const date = normalizeDate(packageValue.date)
  const links = normalizeLinks(packageValue.links)
  const score = normalizeScore(raw)
  const packageUrl = `https://www.npmjs.com/package/${encodePackagePath(name)}`
  const registryUrl = `https://registry.npmjs.org/${encodeURIComponent(name)}`
  const snippet = description ?? (keywords.length > 0 ? keywords.join(', ') : name)

  const metadata: Record<string, unknown> = {
    name,
    keywords,
    registryUrl,
    packageUrl,
  }
  if (version !== undefined) metadata.version = version
  if (description !== undefined) metadata.description = description
  if (publisher !== undefined) metadata.publisher = publisher
  if (maintainers.length > 0) metadata.maintainers = maintainers
  if (date !== undefined) metadata.date = date
  if (links.homepage !== undefined) metadata.homepage = links.homepage
  if (links.repository !== undefined) metadata.repository = links.repository
  if (links.bugs !== undefined) metadata.bugs = links.bugs
  if (score.searchScore !== undefined) metadata.searchScore = score.searchScore
  if (score.detail !== undefined) metadata.scoreDetail = score.detail

  return {
    name,
    evidence: {
      id: stableId('npm', `package:${name}`),
      provider: 'npm',
      kind: 'npm',
      title: name,
      url: packageUrl,
      snippet: snippet.slice(0, 1_000),
      ...(date === undefined ? {} : { publishedAt: date }),
      ...(author === undefined ? {} : { author }),
      score: score.value,
      citations: [],
      metadata,
    },
  }
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const keyword = entry.trim()
    if (keyword.length === 0 || keyword.length > 100 || seen.has(keyword)) continue
    seen.add(keyword)
    result.push(keyword)
    if (result.length >= 50) break
  }
  return result
}

function normalizePublisher(value: unknown): { username: string; email?: string } | undefined {
  if (!isRecord(value)) return undefined
  const username = trimmedString(value.username)
  if (username === undefined) return undefined
  const email = trimmedString(value.email)
  return {
    username,
    ...(email === undefined ? {} : { email }),
  }
}

function normalizeAuthor(value: unknown): string | undefined {
  const direct = trimmedString(value)
  if (direct !== undefined) return direct
  if (!isRecord(value)) return undefined
  return trimmedString(value.name)
}

function normalizeMaintainers(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const username = trimmedString(entry.username)
    if (username === undefined || seen.has(username)) continue
    seen.add(username)
    result.push(username)
    if (result.length >= 50) break
  }
  return result
}

function normalizeDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined
}

function normalizeLinks(value: unknown): {
  homepage?: string
  repository?: string
  bugs?: string
} {
  if (!isRecord(value)) return {}
  const homepage = normalizeHttpUrl(value.homepage)
  const repository = normalizeHttpUrl(value.repository, true)
  const bugs = normalizeHttpUrl(value.bugs)
  return {
    ...(homepage === undefined ? {} : { homepage }),
    ...(repository === undefined ? {} : { repository }),
    ...(bugs === undefined ? {} : { bugs }),
  }
}

function normalizeHttpUrl(value: unknown, allowGitPrefix = false): string | undefined {
  if (typeof value !== 'string') return undefined
  const candidate = allowGitPrefix ? value.replace(/^git\+/, '') : value
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.hash = ''
    return url.toString()
  } catch {
    return undefined
  }
}

function normalizeScore(raw: Record<string, unknown>): {
  value: number
  searchScore?: number
  detail?: Record<string, number>
} {
  const score = isRecord(raw.score) ? raw.score : undefined
  const final = score === undefined ? undefined : finiteNumber(score.final)
  const searchScore = finiteNumber(raw.searchScore)
  const detail = normalizeScoreDetail(score?.detail)
  return {
    value: final !== undefined && final >= 0 ? final : 0,
    ...(searchScore === undefined ? {} : { searchScore }),
    ...(detail === undefined ? {} : { detail }),
  }
}

function normalizeScoreDetail(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined
  const result: Record<string, number> = {}
  for (const key of ['quality', 'popularity', 'maintenance']) {
    const number = finiteNumber(value[key])
    if (number !== undefined) result[key] = number
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function collapsedString(value: unknown): string | undefined {
  const trimmed = trimmedString(value)
  return trimmed?.replace(/\s+/g, ' ')
}

function encodePackagePath(name: string): string {
  return encodeURIComponent(name).replace(/%2F/gi, '/').replace(/%40/gi, '@')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
