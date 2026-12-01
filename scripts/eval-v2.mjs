#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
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

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const has = flag => args.includes(flag)
const valueOf = (flag, fallback = undefined) => {
  const index = args.indexOf(flag)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}

const factories = {
  github: createGithubProvider,
  npm: createNpmProvider,
  arxiv: createArxivProvider,
  docs: createDocsProvider,
  security: createSecurityProvider,
  news: createNewsProvider,
  site: createSiteProvider,
  knowledge: createKnowledgeProvider,
}

const CONFIG_OR_PREREQUISITE_CODES = new Set([
  'docs_not_configured',
  'no_feeds',
  'site_allowlist_required',
  'knowledge_invalid_config',
  'github_invalid_config',
  'npm_invalid_config',
  'arxiv_invalid_config',
])

function parseArgs() {
  const mode = valueOf('--mode', 'both')
  if (!['base', 'enhanced', 'both'].includes(mode)) throw new Error('--mode must be base, enhanced, or both')
  const kValues = (valueOf('--k', '1,3,5,10,20')).split(',').map(value => Number(value.trim()))
  if (kValues.some(value => !Number.isInteger(value) || value < 1)) throw new Error('--k must be a comma-separated list of positive integers')
  return {
    selfTest: has('--self-test'),
    replay: valueOf('--replay'),
    out: valueOf('--out'),
    config: valueOf('--config', 'eval/provider-config.json'),
    mode,
    limit: Number(valueOf('--limit', '0')) || 0,
    provider: valueOf('--provider'),
    timeoutMs: Number(valueOf('--timeout-ms', '20000')) || 20_000,
    maxVariants: Number(valueOf('--max-variants', '4')) || 4,
    k: [...new Set(kValues)].sort((a, b) => a - b),
  }
}

function validateQrels(document) {
  if (!Array.isArray(document.cases)) throw new Error('qrels must contain a cases array')
  if (document.cases.length < 100) throw new Error(`qrels count ${document.cases.length} is below 100`)
  const ids = new Set()
  for (const item of document.cases) {
    if (typeof item.id !== 'string' || item.id === '') throw new Error('qrel id must be a non-empty string')
    if (ids.has(item.id)) throw new Error(`duplicate qrel id: ${item.id}`)
    ids.add(item.id)
    if (typeof item.query !== 'string' || item.query.trim() === '') throw new Error(`${item.id}: query must be non-empty`)
    if (factories[item.provider] === undefined) throw new Error(`${item.id}: unsupported provider ${item.provider}`)
    const labelCount = (item.relevant?.length ?? 0)
      + (item.relevantDomains?.length ?? 0)
      + (item.relevantUrlIncludes?.length ?? 0)
      + (item.relevantTitles?.length ?? 0)
      + (item.relevantTextIncludes?.length ?? 0)
    if (labelCount === 0) throw new Error(`${item.id}: qrel has no relevant labels`)
  }
  return document
}

function uniquePush(out, seen, value) {
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (trimmed === '' || seen.has(trimmed.toLowerCase())) return
  seen.add(trimmed.toLowerCase())
  out.push(trimmed)
}

function queryVariants(query, maximum) {
  const out = []
  const seen = new Set()
  uniquePush(out, seen, query)
  const cleaned = query
    .replace(/\b(?:how to|what is|what are|why|best way|guide|tutorial|please)\b/gi, ' ')
    .replace(/(?:为什么|为何|如何|怎么|怎样|什么|哪些|是否|能不能|请)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  uniquePush(out, seen, cleaned)
  const tokens = cleaned.split(/\s+/).filter(Boolean)
  if (tokens.length > 4) uniquePush(out, seen, tokens.slice(0, 4).join(' '))
  if (tokens.length > 2) uniquePush(out, seen, tokens.slice(0, 2).join(' '))
  const identifiers = tokens
    .filter(token => token.length >= 4 && /[0-9_.\-/]/.test(token) && !/^site:/i.test(token))
    .sort((a, b) => b.length - a.length)
  if (identifiers[0] !== undefined) uniquePush(out, seen, identifiers[0])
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
  }
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function itemText(item) {
  return `${item.title ?? ''}\n${item.snippet ?? ''}\n${item.content ?? ''}`.toLowerCase()
}

function gradeForItem(qrel, item, includeDomain = true) {
  let grade = 0
  const url = item.url === undefined ? undefined : canonicalUrl(item.url)
  for (const label of qrel.relevant ?? []) {
    const expected = canonicalUrl(label.url)
    if (expected !== undefined && url === expected) grade = Math.max(grade, label.grade ?? 3)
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
    if (termHit) {
      for (const label of qrel.relevantDomains ?? []) {
        if (hostMatches(host, label.domain.toLowerCase())) grade = Math.max(grade, label.grade ?? 1)
      }
    }
  }
  return grade
}

function metricsForRows(rows, k) {
  const evaluated = rows.filter(row => row.status !== 'UNVER')
  if (evaluated.length === 0) return { evaluated: 0, recall: null, mrr: null, ndcg: null }
  let hits = 0
  let reciprocalRank = 0
  let discountedCumulativeGain = 0
  for (const row of evaluated) {
    let domainUsed = false
    const grades = row.items.slice(0, k).map(item => {
      const exactGrade = gradeForItem(row.qrel, item, false)
      if (exactGrade > 0) return exactGrade
      if (domainUsed) return 0
      const domainGrade = gradeForItem({
        ...row.qrel,
        relevant: [],
        relevantUrlIncludes: [],
        relevantTitles: [],
        relevantTextIncludes: [],
      }, item, true)
      if (domainGrade > 0) domainUsed = true
      return domainGrade
    })
    const firstIndex = grades.findIndex(grade => grade > 0)
    if (firstIndex >= 0) {
      hits += 1
      reciprocalRank += 1 / (firstIndex + 1)
    }
    const dcg = grades.reduce((sum, grade, index) => sum + (grade > 0 ? (2 ** grade - 1) / Math.log2(index + 2) : 0), 0)
    const ideal = [...row.qrelGrades].sort((a, b) => b - a).slice(0, k)
    const idcg = ideal.reduce((sum, grade, index) => sum + (grade > 0 ? (2 ** grade - 1) / Math.log2(index + 2) : 0), 0)
    discountedCumulativeGain += idcg === 0 ? 0 : dcg / idcg
  }
  return {
    evaluated: evaluated.length,
    recall: hits / evaluated.length,
    mrr: reciprocalRank / evaluated.length,
    ndcg: discountedCumulativeGain / evaluated.length,
  }
}

function qrelIdealGrades(qrel) {
  const grades = []
  const exactHosts = []
  for (const label of qrel.relevant ?? []) {
    grades.push(label.grade ?? 3)
    try { exactHosts.push(new URL(label.url).hostname.toLowerCase()) } catch { /* ignore malformed qrel URL */ }
  }
  for (const label of qrel.relevantUrlIncludes ?? []) {
    grades.push(label.grade ?? 2)
    try {
      const url = new URL(label.part.startsWith('http') ? label.part : `https://${label.part}`)
      exactHosts.push(url.hostname.toLowerCase())
    } catch { /* ignore malformed qrel URL fragment */ }
  }
  for (const label of qrel.relevantDomains ?? []) {
    const domain = label.domain.toLowerCase()
    if (exactHosts.some(host => hostMatches(host, domain))) continue
    grades.push(label.grade ?? 1)
  }
  for (const label of qrel.relevantTitles ?? []) grades.push(label.grade ?? 3)
  for (const label of qrel.relevantTextIncludes ?? []) grades.push(label.grade ?? 3)
  return grades.length === 0 ? [1] : grades
}

function classifyStatus(qrel, items, diagnostics, error, mode) {
  const hasItems = items.length > 0
  const hasRelevant = items.some(item => gradeForItem(qrel, item) > 0)
  const hasError = error !== undefined || diagnostics.some(diagnostic => diagnostic.level === 'error')
  if (hasItems) return hasRelevant ? 'PASS' : 'FAIL'
  if (hasError) return 'UNVER'
  if (diagnostics.some(diagnostic => CONFIG_OR_PREREQUISITE_CODES.has(diagnostic.code))) return 'UNVER'
  return hasRelevant ? 'PASS' : 'FAIL'
}

async function searchOnce(factory, config, query, limit, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('eval timeout')), timeoutMs)
  const started = performance.now()
  try {
    const provider = factory(config)
    const result = await provider.search(
      { text: query, kinds: [...provider.kinds], limit },
      { signal: controller.signal, now: new Date('2026-12-01T00:00:00Z'), requestId: `eval-v2:${query}`, config },
    )
    return { ...result, durationMs: Math.round(performance.now() - started) }
  } catch (error) {
    return {
      items: [],
      diagnostics: [],
      error: error instanceof Error ? error.message : String(error),
      durationMs: Math.round(performance.now() - started),
    }
  } finally {
    clearTimeout(timer)
  }
}

function fuseResults(results) {
  const fusion = new Map()
  const winners = new Map()
  for (const result of results) {
    for (const [index, item] of result.items.entries()) {
      const key = evidenceKey(item)
      fusion.set(key, (fusion.get(key) ?? 0) + 1 / (60 + index + 1))
      const current = winners.get(key)
      if (current === undefined || item.score > current.score) winners.set(key, item)
    }
  }
  return dedupeEvidence([...winners.values()])
    .sort((left, right) => {
      const fusionDelta = (fusion.get(evidenceKey(right)) ?? 0) - (fusion.get(evidenceKey(left)) ?? 0)
      if (fusionDelta !== 0) return fusionDelta
      return right.score - left.score || left.title.localeCompare(right.title)
    })
}

function resolveConfig(provider, baseConfigs) {
  const config = structuredClone(baseConfigs[provider] ?? {})
  if (provider === 'knowledge' && Array.isArray(config.roots)) {
    config.roots = config.roots.map(value => resolve(root, value))
  }
  return config
}

async function runQrel(qrel, mode, baseConfigs, options) {
  const factory = factories[qrel.provider]
  const config = resolveConfig(qrel.provider, baseConfigs)
  const started = performance.now()
  const diagnostics = []
  let items = []
  let error
  let stability = { variants: 1, succeeded: 0, failed: 0, errorRate: 0 }
  if (mode === 'base') {
    const result = await searchOnce(factory, config, qrel.query, Math.max(...options.k), options.timeoutMs)
    items = result.items
    diagnostics.push(...result.diagnostics)
    error = result.error
    stability = { variants: 1, succeeded: result.error === undefined ? 1 : 0, failed: result.error === undefined ? 0 : 1, errorRate: result.error === undefined ? 0 : 1 }
  } else {
    const variants = queryVariants(qrel.query, options.maxVariants)
    const results = []
    for (const variant of variants) {
      const result = await searchOnce(factory, config, variant, Math.max(...options.k), options.timeoutMs)
      results.push(result)
      diagnostics.push(...result.diagnostics)
    }
    const successful = results.filter(result => result.error === undefined)
    const failed = results.length - successful.length
    stability = { variants: results.length, succeeded: successful.length, failed, errorRate: results.length === 0 ? 0 : failed / results.length }
    if (successful.length > 0) {
      items = fuseResults(successful)
      error = undefined
    } else {
      items = []
      error = results.find(result => result.error !== undefined)?.error
    }
  }
  const projected = items.map(projectItem)
  const status = classifyStatus(qrel, projected, diagnostics, error, mode)
  if (status === 'UNVER' && error === undefined && projected.length === 0 && diagnostics.some(diagnostic => CONFIG_OR_PREREQUISITE_CODES.has(diagnostic.code))) {
    error = 'missing configuration'
  }
  return {
    id: qrel.id,
    provider: qrel.provider,
    query: qrel.query,
    mode,
    status,
    count: projected.length,
    durationMs: Math.round(performance.now() - started),
    items: projected,
    diagnostics,
    stability,
    ...(error === undefined ? {} : { error }),
    qrel,
    qrelGrades: qrelIdealGrades(qrel),
  }
}

function summarize(rows, kValues) {
  const modes = [...new Set(rows.map(row => row.mode))]
  const summary = {}
  for (const mode of modes) {
    const modeRows = rows.filter(row => row.mode === mode)
    summary[mode] = {
      total: modeRows.length,
      pass: modeRows.filter(row => row.status === 'PASS').length,
      fail: modeRows.filter(row => row.status === 'FAIL').length,
      unver: modeRows.filter(row => row.status === 'UNVER').length,
      stability: {
        variantSuccessRate: modeRows.length === 0 ? null : modeRows.reduce((sum, row) => sum + (row.stability?.succeeded ?? 0), 0) / Math.max(1, modeRows.reduce((sum, row) => sum + (row.stability?.variants ?? 0), 0)),
        variantErrorRate: modeRows.length === 0 ? null : modeRows.reduce((sum, row) => sum + (row.stability?.failed ?? 0), 0) / Math.max(1, modeRows.reduce((sum, row) => sum + (row.stability?.variants ?? 0), 0)),
      },
      metrics: Object.fromEntries(kValues.map(k => [`@${k}`, metricsForRows(modeRows, k)])),
    }
  }
  if (summary.base !== undefined && summary.enhanced !== undefined) {
    summary.delta = Object.fromEntries(kValues.map(k => {
      const base = summary.base.metrics[`@${k}`]
      const enhanced = summary.enhanced.metrics[`@${k}`]
      return [`@${k}`, {
        recall: base.recall === null || enhanced.recall === null ? null : enhanced.recall - base.recall,
        mrr: base.mrr === null || enhanced.mrr === null ? null : enhanced.mrr - base.mrr,
        ndcg: base.ndcg === null || enhanced.ndcg === null ? null : enhanced.ndcg - base.ndcg,
      }]
    }))
  }
  return summary
}

function selfTest() {
  const qrel = {
    relevant: [{ url: 'https://example.com/exact', grade: 3 }],
    relevantDomains: [{ domain: 'example.com', grade: 1 }],
  }
  const rows = [{
    status: 'PASS',
    qrel,
    qrelGrades: qrelIdealGrades(qrel),
    items: [
      { title: 'Other', url: 'https://other.test/', snippet: '' },
      { title: 'Domain', url: 'https://example.com/domain', snippet: '' },
      { title: 'Exact', url: 'https://example.com/exact', snippet: '' },
    ],
  }]
  const at1 = metricsForRows(rows, 1)
  const at3 = metricsForRows(rows, 3)
  if (at1.recall !== 0 || at1.mrr !== 0 || at1.ndcg !== 0) throw new Error('metric self-test failed at k=1')
  if (at3.recall !== 1 || Math.abs(at3.mrr - 1 / 2) > 1e-9) throw new Error('metric self-test failed for recall/mrr at k=3')
  const expectedNdcg = ((1 / Math.log2(3)) + (7 / Math.log2(4))) / 7
  if (Math.abs(at3.ndcg - expectedNdcg) > 1e-9) throw new Error(`metric self-test failed for nDCG: ${at3.ndcg} != ${expectedNdcg}`)
  const enhancedWithVariantError = classifyStatus(qrel, rows[0].items, [{ level: 'error', code: 'variant_failed' }], undefined, 'enhanced')
  if (enhancedWithVariantError !== 'PASS') throw new Error('enhanced status self-test failed: usable fused items must be scored')
  const enhancedWithoutItems = classifyStatus(qrel, [], [{ level: 'error', code: 'variant_failed' }], undefined, 'enhanced')
  if (enhancedWithoutItems !== 'UNVER') throw new Error('enhanced status self-test failed: no items plus variant errors must be UNVER')
  console.log(JSON.stringify({ selfTest: 'PASS', at1, at3, enhancedWithVariantError, enhancedWithoutItems }, null, 2))
}

async function replay(path, options) {
  const document = JSON.parse(await readFile(resolve(root, path), 'utf8'))
  if (!Array.isArray(document.rows)) throw new Error('replay file must contain rows')
  const rows = document.rows.map(row => {
    const qrel = row.qrel
    const status = classifyStatus(qrel, row.items ?? [], row.diagnostics ?? [], row.error, row.mode)
    return {
      ...row,
      status,
      qrel,
      qrelGrades: qrelIdealGrades(qrel),
    }
  })
  const summary = summarize(rows, options.k)
  console.log(JSON.stringify({ mode: 'replay', summary }, null, 2))
  if (options.out !== undefined) {
    await mkdir(dirname(resolve(root, options.out)), { recursive: true })
    await writeFile(resolve(root, options.out), `${JSON.stringify({ mode: 'replay', summary, rows }, null, 2)}\n`)
  }
}

async function live(options) {
  const qrelsDocument = validateQrels(JSON.parse(await readFile(resolve(root, 'eval/qrels.json'), 'utf8')))
  const baseConfigs = JSON.parse(await readFile(resolve(root, options.config), 'utf8'))
  let cases = qrelsDocument.cases
  if (options.provider !== undefined) cases = cases.filter(item => item.provider === options.provider)
  if (options.limit > 0) cases = cases.slice(0, options.limit)
  const modes = options.mode === 'both' ? ['base', 'enhanced'] : [options.mode]
  const rows = []
  for (const qrel of cases) {
    for (const mode of modes) rows.push(await runQrel(qrel, mode, baseConfigs, options))
  }
  const summary = summarize(rows, options.k)
  const output = {
    generatedAt: new Date().toISOString(),
    qrels: qrelsDocument.stats,
    options: { mode: options.mode, config: options.config, k: options.k, timeoutMs: options.timeoutMs, maxVariants: options.maxVariants },
    summary,
    rows,
  }
  console.log(JSON.stringify(output, null, 2))
  if (options.out !== undefined) {
    await mkdir(dirname(resolve(root, options.out)), { recursive: true })
    await writeFile(resolve(root, options.out), `${JSON.stringify(output, null, 2)}\n`)
  }
}

async function main() {
  const options = parseArgs()
  if (options.selfTest) return selfTest()
  if (options.replay !== undefined) return replay(options.replay, options)
  return live(options)
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
