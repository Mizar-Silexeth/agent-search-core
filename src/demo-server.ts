import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { answerQuestion } from './answer/index.js'
import type { AnswerEngine, AnswerOptions, AnswerResult } from './answer/index.js'
import { DeterministicQueryPlanner, isSearchKind } from './planner/index.js'
import { ResearchLoop } from './research/index.js'
import type { ResearchPlanner, ResearchRetriever } from './research/index.js'
import { SearchOrchestrator } from './orchestrator.js'
import { ObservabilityCollector } from './observability/index.js'
import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchKind,
  SearchProvider,
  SearchQuery,
  SearchResponse,
} from './types.js'
import { stableId } from './util.js'

const DEMO_VERSION = '0.3.1'
const MAX_BODY_BYTES = 16_384
const ALL_KINDS: readonly SearchKind[] = [
  'web', 'github', 'npm', 'arxiv', 'docs', 'security', 'news', 'site', 'knowledge',
]

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': CSP,
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
}

interface FixtureInput {
  readonly provider: string
  readonly kind: SearchKind
  readonly title: string
  readonly url: string
  readonly snippet: string
  readonly content: string
  readonly citation?: string
  readonly locator?: string
  readonly score: number
  readonly tags: readonly string[]
}

function fixtureEvidence(input: FixtureInput): SearchEvidence {
  const citation = input.citation ?? input.content.slice(0, 140)
  const start = input.content.indexOf(citation)
  const citations = start >= 0
    ? [{
        quote: citation,
        start,
        end: start + citation.length,
        locator: input.locator ?? input.title,
      }]
    : []
  return {
    id: stableId('demo-fixture', input.url),
    provider: input.provider,
    kind: input.kind,
    title: input.title,
    url: input.url,
    snippet: input.snippet,
    content: input.content,
    score: input.score,
    citations,
    metadata: {
      fixture: true,
      demo: true,
      liveNetwork: false,
      tags: input.tags,
    },
  }
}

const DEMO_EVIDENCE: readonly SearchEvidence[] = [
  fixtureEvidence({
    provider: 'demo-docs',
    kind: 'docs',
    title: 'Local-first search architecture',
    url: 'https://example.com/docs/local-first-search',
    snippet: 'A local-first search core keeps retrieval close to the operator and returns inspectable evidence instead of opaque answers.',
    content: 'Local-first search keeps the retrieval path under operator control. Every result should carry a stable source URL, a verbatim quote, and enough metadata to explain why it was selected. The demo never contacts a live provider.',
    citation: 'Every result should carry a stable source URL, a verbatim quote, and enough metadata to explain why it was selected.',
    locator: 'Local-first search architecture / Evidence contract',
    score: 0.98,
    tags: ['local-first', 'evidence', 'architecture', 'search'],
  }),
  fixtureEvidence({
    provider: 'demo-github',
    kind: 'github',
    title: 'agent-search-core repository',
    url: 'https://example.com/github/agent-search-core',
    snippet: 'Reference implementation for provider orchestration, deterministic planning, research rounds, and citation checks.',
    content: 'The repository organizes provider lines behind a frozen SearchProvider contract. The orchestrator isolates provider failures, validates evidence, deduplicates canonical URLs, and applies deterministic ranking before the character budget.',
    citation: 'The orchestrator isolates provider failures, validates evidence, deduplicates canonical URLs, and applies deterministic ranking before the character budget.',
    locator: 'README / Orchestration',
    score: 0.93,
    tags: ['github', 'local-first', 'evidence', 'orchestrator'],
  }),
  fixtureEvidence({
    provider: 'demo-arxiv',
    kind: 'arxiv',
    title: 'Retrieval with Verifiable Citations',
    url: 'https://example.com/papers/verifiable-citations',
    snippet: 'A fixture paper record about grounding generated answers in retrievable, quoted source material.',
    content: 'Verifiable retrieval requires more than a relevant title. A citation is useful only when its quote can be checked against the attached source content. Offsets and human-readable locators make that check mechanical and reviewable.',
    citation: 'A citation is useful only when its quote can be checked against the attached source content.',
    locator: 'Section 3 / Citation verification',
    score: 0.9,
    tags: ['arxiv', 'citations', 'evidence', 'retrieval'],
  }),
  fixtureEvidence({
    provider: 'demo-docs',
    kind: 'docs',
    title: 'Sitemap discovery and scope control',
    url: 'https://example.com/docs/sitemap-scope',
    snippet: 'Configured roots expand into sitemap discovery, index traversal, URL filtering, and optional readable-text extraction.',
    content: 'A documentation provider can discover pages from configured roots and sitemap indexes. Query terms filter candidate URLs before optional page fetches. Root and origin checks remain active after redirects, and hidden page subtrees are excluded from extracted text.',
    citation: 'Root and origin checks remain active after redirects, and hidden page subtrees are excluded from extracted text.',
    locator: 'Sitemap discovery / Scope and extraction',
    score: 0.88,
    tags: ['sitemap', 'citations', 'docs', 'scope', 'hidden text'],
  }),
  fixtureEvidence({
    provider: 'demo-npm',
    kind: 'npm',
    title: 'evidence-toolkit fixture package',
    url: 'https://example.com/npm/evidence-toolkit',
    snippet: 'A deterministic package fixture showing normalized metadata, stable registry URLs, and explicit publisher fields.',
    content: 'Package evidence should preserve the registry name, version, description, and publisher without inventing missing authors. The demo fixture marks every record as synthetic so its metadata cannot be mistaken for a live registry response.',
    citation: 'Package evidence should preserve the registry name, version, description, and publisher without inventing missing authors.',
    locator: 'Package metadata / Normalization',
    score: 0.82,
    tags: ['npm', 'evidence', 'metadata', 'package'],
  }),
  fixtureEvidence({
    provider: 'demo-security',
    kind: 'security',
    title: 'Dependency advisory triage fixture',
    url: 'https://example.com/security/advisory-triage',
    snippet: 'A fixture advisory record demonstrating severity, affected ranges, references, and explicit uncertainty.',
    content: 'Security evidence should separate confirmed facts from missing fields. An advisory without a known exploit signal must remain unknown rather than being promoted to a confident claim. Diagnostics carry that uncertainty into the result.',
    citation: 'An advisory without a known exploit signal must remain unknown rather than being promoted to a confident claim.',
    locator: 'Advisory triage / Uncertainty',
    score: 0.79,
    tags: ['security', 'diagnostics', 'evidence', 'advisory'],
  }),
  fixtureEvidence({
    provider: 'demo-knowledge',
    kind: 'knowledge',
    title: 'Operator runbook: rollback and recovery',
    url: 'https://example.com/knowledge/rollback-runbook',
    snippet: 'A local knowledge fixture with a heading locator and a verbatim rollback instruction.',
    content: 'Rollback begins by preserving the current state and writing a restore point. Verify the restore point before changing the active configuration. If verification fails, stop and keep the last known-good state intact.',
    citation: 'Verify the restore point before changing the active configuration.',
    locator: 'Rollback / Step 2',
    score: 0.76,
    tags: ['knowledge', 'rollback', 'diagnostics', 'local'],
  }),
  fixtureEvidence({
    provider: 'demo-news',
    kind: 'news',
    title: 'Local AI tooling weekly — fixture edition',
    url: 'https://example.com/news/local-ai-weekly',
    snippet: 'A fixture news item about local retrieval tooling, deterministic evaluation, and evidence-first interfaces.',
    content: 'This week’s fixture edition focuses on local retrieval tooling. Deterministic evaluation makes regressions visible, while evidence-first interfaces let operators inspect quotes and diagnostics without trusting a generated summary.',
    citation: 'Deterministic evaluation makes regressions visible, while evidence-first interfaces let operators inspect quotes and diagnostics without trusting a generated summary.',
    locator: 'Weekly notes / Evaluation',
    score: 0.72,
    tags: ['news', 'local', 'evidence', 'evaluation'],
  }),
]

function termsFor(text: string): string[] {
  return [...new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
}

class DemoFixtureProvider implements SearchProvider {
  readonly id = 'demo-fixture'
  readonly kinds = ALL_KINDS

  async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
    if (context.signal.aborted) {
      return {
        items: [],
        diagnostics: [{
          level: 'info',
          code: 'demo_aborted',
          message: 'Demo fixture search was aborted',
          provider: this.id,
        }],
      }
    }

    const terms = termsFor(query.text)
    const allowedKinds = query.kinds === undefined || query.kinds.length === 0 ? undefined : new Set(query.kinds)
    const matches = DEMO_EVIDENCE
      .filter(item => allowedKinds === undefined || allowedKinds.has(item.kind))
      .map((item): SearchEvidence | undefined => {
        const tags = Array.isArray(item.metadata.tags) ? item.metadata.tags.filter((tag): tag is string => typeof tag === 'string') : []
        const haystack = `${item.title} ${item.snippet} ${item.content ?? ''} ${item.kind} ${item.provider} ${tags.join(' ')}`.toLocaleLowerCase()
        const hits = terms.filter(term => haystack.includes(term))
        if (hits.length === 0) return undefined
        return {
          ...item,
          score: Math.min(0.99, Math.round((item.score + hits.length * 0.005) * 1_000) / 1_000),
          metadata: { ...item.metadata, matchedTerms: hits },
        }
      })
      .filter((item): item is SearchEvidence => item !== undefined)
      .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))

    const diagnostics: ProviderDiagnostic[] = [{
      level: 'info',
      code: 'demo_fixture',
      message: 'Deterministic fixture data was used; no live provider was contacted.',
      provider: this.id,
      metadata: { liveNetwork: false, fixtureCount: DEMO_EVIDENCE.length },
    }]
    if (matches.length === 0) {
      diagnostics.push({
        level: 'info',
        code: 'demo_no_fixture_match',
        message: 'No fixture record matched the query terms.',
        provider: this.id,
        metadata: { terms },
      })
    }

    const limit = query.limit ?? 6
    return { items: matches.slice(0, limit), diagnostics }
  }
}

class DemoHttpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'DemoHttpError'
    this.status = status
    this.code = code
  }
}

export interface DemoServerOptions {
  readonly demoDir?: string
  /** Test seam for deterministic answer-failure fallback coverage. */
  readonly answerEngine?: Pick<AnswerEngine, 'answer'>
  /** Optional shared collector; defaults to a bounded in-memory collector. */
  readonly metrics?: ObservabilityCollector
}

export interface DemoAnswerResponse extends AnswerResult {
  readonly search: SearchResponse
}

export interface StartDemoServerOptions extends DemoServerOptions {
  readonly host?: string
  readonly port?: number
}

export interface RunningDemoServer {
  readonly server: Server
  readonly url: string
  close(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function applyHeaders(response: ServerResponse, contentType: string, cacheControl: string): void {
  response.statusCode = 200
  response.setHeader('content-type', contentType)
  response.setHeader('cache-control', cacheControl)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value)
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value))
  applyHeaders(response, 'application/json; charset=utf-8', 'no-store')
  response.statusCode = status
  response.setHeader('content-length', body.byteLength)
  response.end(body)
}

function sendError(response: ServerResponse, error: unknown): void {
  if (error instanceof DemoHttpError) {
    sendJson(response, error.status, { error: { code: error.code, message: error.message } })
    return
  }
  sendJson(response, 500, {
    error: { code: 'demo_internal_error', message: 'The demo server encountered an unexpected error.' },
  })
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw new DemoHttpError(415, 'unsupported_media_type', 'Content-Type must be application/json.')
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.byteLength
    if (total > MAX_BODY_BYTES) {
      throw new DemoHttpError(413, 'body_too_large', `Request body exceeds ${MAX_BODY_BYTES} bytes.`)
    }
    chunks.push(buffer)
  }
  if (chunks.length === 0) throw new DemoHttpError(400, 'empty_body', 'Request body must contain JSON.')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new DemoHttpError(400, 'invalid_json', 'Request body is not valid JSON.')
  }
}

function parseApiQuery(value: unknown): SearchQuery {
  if (!isRecord(value)) throw new DemoHttpError(400, 'invalid_request', 'Request body must be a JSON object.')
  if (typeof value.query !== 'string' || value.query.trim().length === 0) {
    throw new DemoHttpError(400, 'invalid_query', 'query must be a non-empty string.')
  }
  const text = value.query.trim()
  if (text.length > 500) throw new DemoHttpError(400, 'query_too_long', 'query must be 500 characters or fewer.')

  const limit = value.limit ?? 6
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new DemoHttpError(400, 'invalid_limit', 'limit must be an integer between 1 and 20.')
  }

  let kinds: SearchKind[] | undefined
  if (value.kinds !== undefined) {
    if (!Array.isArray(value.kinds) || !value.kinds.every(isSearchKind)) {
      throw new DemoHttpError(400, 'invalid_kinds', 'kinds must be an array of supported search kinds.')
    }
    kinds = [...new Set(value.kinds)]
  }
  return {
    text,
    limit,
    ...(kinds === undefined ? {} : { kinds }),
  }
}

function parseAnswerOptions(value: Record<string, unknown>): AnswerOptions {
  const options: { maxSources?: number; maxSentences?: number; maxChars?: number } = {}
  const bounds = [
    ['maxSources', 1, 20],
    ['maxSentences', 1, 12],
    ['maxChars', 100, 10_000],
  ] as const
  for (const [name, minimum, maximum] of bounds) {
    const raw = value[name]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < minimum || raw > maximum) {
      throw new DemoHttpError(400, 'invalid_answer_option', `${name} must be an integer between ${minimum} and ${maximum}.`)
    }
    options[name] = raw
  }
  return options
}

function requestContext(request: IncomingMessage, requestId: string): SearchContext {
  const controller = new AbortController()
  request.once('aborted', () => controller.abort(new Error('client disconnected')))
  return {
    signal: controller.signal,
    now: new Date(),
    requestId,
    config: { demo: true, liveNetwork: false },
  }
}

async function serveStatic(response: ServerResponse, demoDir: string, pathname: string, head: boolean): Promise<void> {
  const assets: Readonly<Record<string, { readonly file: string; readonly contentType: string }>> = {
    '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
    '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
    '/styles.css': { file: 'styles.css', contentType: 'text/css; charset=utf-8' },
    '/app.js': { file: 'app.js', contentType: 'text/javascript; charset=utf-8' },
  }
  const asset = assets[pathname]
  if (asset === undefined) throw new DemoHttpError(404, 'not_found', 'The requested demo asset does not exist.')
  let body: Buffer
  try {
    body = await readFile(resolve(demoDir, asset.file))
  } catch {
    throw new DemoHttpError(404, 'asset_unavailable', 'The requested demo asset is unavailable.')
  }
  applyHeaders(response, asset.contentType, 'no-cache')
  response.setHeader('content-length', body.byteLength)
  response.end(head ? undefined : body)
}

export function createDemoServer(options: DemoServerOptions = {}): Server {
  const demoDir = options.demoDir ?? process.env.DEMO_DIR ?? fileURLToPath(new URL('../../demo/', import.meta.url))
  const fixtureProvider = new DemoFixtureProvider()
  const answerEngine = options.answerEngine ?? { answer: answerQuestion }
  const metrics = options.metrics ?? new ObservabilityCollector({ windowMs: 3_600_000, maxSamples: 10_000 })
  const orchestrator = new SearchOrchestrator([fixtureProvider], {
    defaultLimit: 6,
    maxConcurrency: 1,
    deadlineMs: 5_000,
    maxChars: 40_000,
  })
  const deterministicPlanner = new DeterministicQueryPlanner({ maxQueries: 3, maxQueryChars: 300 })
  const researchPlanner: ResearchPlanner = {
    async plan(input) {
      return deterministicPlanner.plan({
        text: input.query.text,
        kinds: input.query.kinds ?? ALL_KINDS,
        ...(input.query.filters === undefined ? {} : { filters: input.query.filters }),
        ...(input.query.locale === undefined ? {} : { locale: input.query.locale }),
      })
    },
  }
  const retriever: ResearchRetriever = {
    retrieve(query, context) {
      return orchestrator.search(query, context)
    },
  }
  const researchLoop = new ResearchLoop(researchPlanner, retriever, {
    maxRounds: 3,
    deadlineMs: 5_000,
    maxChars: 40_000,
    maxItems: 30,
    maxQueriesPerRound: 3,
    targetCoverage: 0.75,
  })

  const server = createServer((request, response) => {
    const requestIdHeader = request.headers['x-request-id']
    const requestId = typeof requestIdHeader === 'string' ? requestIdHeader : randomUUID()
    response.setHeader('x-request-id', requestId)
    void handleRequest(request, response, demoDir, orchestrator, researchLoop, answerEngine, metrics, requestId).catch(error => sendError(response, error))
  })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  server.keepAliveTimeout = 5_000
  return server
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  demoDir: string,
  orchestrator: SearchOrchestrator,
  researchLoop: ResearchLoop,
  answerEngine: Pick<AnswerEngine, 'answer'>,
  metrics: ObservabilityCollector,
  requestId: string,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://demo.local')
  const pathname = url.pathname
  const method = request.method ?? 'GET'

  if (pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('allow', 'GET, HEAD')
      throw new DemoHttpError(405, 'method_not_allowed', 'Only GET and HEAD are supported for /api/health.')
    }
    sendJson(response, 200, {
      ok: true,
      service: 'agent-search-core-demo',
      version: DEMO_VERSION,
      mode: 'deterministic-fixture',
      liveNetwork: false,
    })
    return
  }

  if (pathname === '/api/metrics') {
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('allow', 'GET, HEAD')
      throw new DemoHttpError(405, 'method_not_allowed', 'Only GET and HEAD are supported for /api/metrics.')
    }
    sendJson(response, 200, metrics.snapshot())
    return
  }

  if (pathname === '/api/search' || pathname === '/api/research' || pathname === '/api/answer') {
    if (method !== 'POST') {
      response.setHeader('allow', 'POST')
      throw new DemoHttpError(405, 'method_not_allowed', `Only POST is supported for ${pathname}.`)
    }
    const body = await readJsonBody(request)
    const query = parseApiQuery(body)
    const context = requestContext(request, requestId)
    if (pathname === '/api/answer') {
      const startedAt = Date.now()
      const answerOptions = parseAnswerOptions(isRecord(body) ? body : {})
      const search = await orchestrator.search(query, context)
      let answer: AnswerResult
      try {
        answer = await answerEngine.answer({
          question: query.text,
          evidence: search.items,
          options: answerOptions,
          signal: context.signal,
        })
      } catch (error) {
        answer = {
          question: query.text,
          answer: '',
          sentences: [],
          sources: [],
          claims: [],
          diagnostics: [{
            level: 'warn',
            code: 'answer_fallback',
            message: 'Answer generation failed; showing search evidence instead.',
            provider: 'answer',
            metadata: { cause: error instanceof Error ? error.message : String(error) },
          }],
          strategy: 'deterministic',
          truncated: false,
        }
      }
      const result: DemoAnswerResponse = {
        ...answer,
        diagnostics: [...search.diagnostics, ...answer.diagnostics],
        truncated: answer.truncated || search.truncated,
        search,
      }
      const errors = result.diagnostics.filter(diagnostic => diagnostic.level === 'error').length
      const timeouts = result.diagnostics.filter(diagnostic => /timeout|deadline/i.test(`${diagnostic.code} ${diagnostic.message}`)).length
      metrics.record({
        durationMs: Date.now() - startedAt,
        items: search.items,
        providerCalls: 1,
        providerFailures: Math.min(1, errors),
        providerTimeouts: Math.min(1, timeouts),
        answerSuccess: result.answer.trim().length > 0 && result.sources.length > 0 && result.claims.every(claim => claim.label === 'support'),
      })
      sendJson(response, 200, result)
      return
    }
    const startedAt = Date.now()
    const result = pathname === '/api/search'
      ? await orchestrator.search(query, context)
      : await researchLoop.run(query, context)
    const errors = result.diagnostics.filter(diagnostic => diagnostic.level === 'error').length
    const timeouts = result.diagnostics.filter(diagnostic => /timeout|deadline/i.test(`${diagnostic.code} ${diagnostic.message}`)).length
    metrics.record({
      durationMs: Date.now() - startedAt,
      items: result.items,
      providerCalls: 1,
      providerFailures: Math.min(1, errors),
      providerTimeouts: Math.min(1, timeouts),
    })
    sendJson(response, 200, result)
    return
  }

  if (method !== 'GET' && method !== 'HEAD') {
    response.setHeader('allow', 'GET, HEAD')
    throw new DemoHttpError(405, 'method_not_allowed', 'Only GET and HEAD are supported for demo assets.')
  }
  await serveStatic(response, demoDir, pathname, method === 'HEAD')
}

export async function startDemoServer(options: StartDemoServerOptions = {}): Promise<RunningDemoServer> {
  const host = options.host ?? process.env.HOST ?? '127.0.0.1'
  const port = options.port ?? Number(process.env.PORT ?? 4173)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('port must be an integer between 0 and 65535')
  const server = createDemoServer({
    ...(options.demoDir === undefined ? {} : { demoDir: options.demoDir }),
    ...(options.answerEngine === undefined ? {} : { answerEngine: options.answerEngine }),
    ...(options.metrics === undefined ? {} : { metrics: options.metrics }),
  })
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolveListen()
    })
  })
  const address = server.address() as AddressInfo | null
  const actualPort = address?.port ?? port
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host
  return {
    server,
    url: `http://${displayHost}:${actualPort}`,
    close: () => new Promise<void>((resolveClose, reject) => {
      server.close(error => error ? reject(error) : resolveClose())
      server.closeAllConnections()
    }),
  }
}

function parseCliArgs(argv: readonly string[]): { host: string; port: number } {
  let host = process.env.HOST ?? '127.0.0.1'
  let port = Number(process.env.PORT ?? 4173)
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--host') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--host requires a value')
      host = value
      index += 1
    } else if (argument?.startsWith('--host=') === true) {
      host = argument.slice('--host='.length)
    } else if (argument === '--port') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--port requires a value')
      port = Number(value)
      index += 1
    } else if (argument?.startsWith('--port=') === true) {
      port = Number(argument.slice('--port='.length))
    } else if (argument === '--help' || argument === '-h') {
      console.log('Usage: node dist/src/demo-server.js [--host 127.0.0.1] [--port 4173]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${argument}`)
    }
  }
  return { host, port }
}

const invokedPath = process.argv[1] === undefined ? undefined : resolve(process.argv[1])
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  try {
    const { host, port } = parseCliArgs(process.argv.slice(2))
    const running = await startDemoServer({ host, port })
    console.log(`Evidence Desk demo listening at ${running.url}`)
    const shutdown = (): void => {
      void running.close().finally(() => process.exit(0))
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
