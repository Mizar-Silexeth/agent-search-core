#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { pathToFileURL } from 'node:url'
import type { SearchKind } from './types.js'
import {
  createDefaultOrchestrator,
  coreContext,
  crawlStatus,
  crawlUrl,
  evaluateQrels,
  research,
} from './mcp/runtime.js'

interface ParsedArgs {
  readonly command: string
  readonly positionals: readonly string[]
  readonly flags: Readonly<Record<string, string | boolean>>
}

export interface CliIo {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
}

export interface HttpServerOptions {
  readonly orchestrator?: ReturnType<typeof createDefaultOrchestrator>
  readonly apiToken?: string
  readonly maxBodyBytes?: number
  readonly rateLimitPerMinute?: number
  readonly rateLimitWindowMs?: number
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HttpError'
  }
}

function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase()
  return value === '127.0.0.1' || value === 'localhost' || value === '::1' || value === '[::1]'
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function bearerToken(request: import('node:http').IncomingMessage): string | undefined {
  const header = request.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]
}

function clientKey(request: import('node:http').IncomingMessage): string {
  return request.socket.remoteAddress ?? 'unknown'
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command = '--help', ...rest] = argv
  const positionals: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index]
    if (value === undefined) continue
    if (!value.startsWith('--')) { positionals.push(value); continue }
    const equal = value.indexOf('=')
    if (equal >= 0) {
      flags[value.slice(2, equal)] = value.slice(equal + 1)
      continue
    }
    const name = value.slice(2)
    const next = rest[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags[name] = next
      index += 1
    } else {
      flags[name] = true
    }
  }
  return { command, positionals, flags }
}

function helpText(): string {
  return [
    'agent-search — local-first evidence search core',
    '',
    'Usage:',
    '  agent-search search <query...> [--kinds github,npm,arxiv] [--limit N] [--json]',
    '  agent-search crawl <url> [--depth N] [--json]',
    '  agent-search eval <qrels.json> [--limit N] [--json]',
    '  agent-search serve [--host 127.0.0.1] [--port 0] [--api-token TOKEN]',
    '  agent-search mcp',
    '',
    'Commands:',
    '  search   Search the configured local providers',
    '  crawl    Crawl one URL through the v0.2 crawler, with a safe single-page fallback',
    '  eval     Evaluate a qrels JSON file (array or { cases: [...] })',
    '  serve    Expose the same operations over a local JSON HTTP API',
    '  mcp      Run the MCP stdio JSON-RPC server',
  ].join('\n')
}

function numberFlag(flags: Readonly<Record<string, string | boolean>>, name: string, fallback: number): number {
  const value = flags[name]
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`--${name} must be a non-negative integer`)
  return parsed
}

function stringFlag(flags: Readonly<Record<string, string | boolean>>, name: string, fallback: string): string {
  const value = flags[name]
  return typeof value === 'string' ? value : fallback
}

function kindsFlag(flags: Readonly<Record<string, string | boolean>>): SearchKind[] | undefined {
  const value = flags.kinds
  if (typeof value !== 'string' || value.trim() === '') return undefined
  return value.split(',').map(item => item.trim()).filter(Boolean) as SearchKind[]
}

function printJson(io: CliIo, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`)
}

export async function runSearch(query: string, options: { kinds?: readonly SearchKind[]; limit?: number } = {}, orchestrator = createDefaultOrchestrator()): Promise<unknown> {
  const signal = new AbortController().signal
  return orchestrator.search({ text: query, ...(options.kinds === undefined ? {} : { kinds: options.kinds }), ...(options.limit === undefined ? {} : { limit: options.limit }) }, coreContext(signal, 'cli-search'))
}

export async function runEvalFile(path: string, options: { limit?: number } = {}, orchestrator = createDefaultOrchestrator()): Promise<unknown> {
  const qrels = JSON.parse(await readFile(path, 'utf8')) as unknown
  return evaluateQrels(qrels, { ...options, orchestrator })
}

function readRequestBody(request: import('node:http').IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    request.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        fail(new HttpError(413, `request body exceeds ${maxBytes} bytes`))
        request.resume()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      if (chunks.length === 0) { resolve({}); return }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (error) { reject(error) }
    })
    request.on('error', fail)
  })
}

function sendJson(response: import('node:http').ServerResponse, status: number, value: unknown, headers: Readonly<Record<string, string>> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(value))
}

export function createHttpServer(options: HttpServerOptions = {}): Server {
  const orchestrator = options.orchestrator ?? createDefaultOrchestrator()
  const apiToken = options.apiToken?.trim() === '' ? undefined : options.apiToken
  const maxBodyBytes = options.maxBodyBytes ?? 1_000_000
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 60
  const rateLimitWindowMs = options.rateLimitWindowMs ?? 60_000
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1) throw new Error('maxBodyBytes must be a positive integer')
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 1) throw new Error('rateLimitPerMinute must be a positive integer')
  if (!Number.isInteger(rateLimitWindowMs) || rateLimitWindowMs < 1) throw new Error('rateLimitWindowMs must be a positive integer')
  const rateBuckets = new Map<string, { startedAt: number; count: number }>()

  return createServer(async (request, response) => {
    const controller = new AbortController()
    const signal = controller.signal
    response.on('close', () => { if (!response.writableEnded) controller.abort(new Error('client disconnected')) })
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'GET' && url.pathname === '/health') return sendJson(response, 200, { ok: true })

      const now = Date.now()
      const key = clientKey(request)
      let bucket = rateBuckets.get(key)
      if (bucket === undefined || now - bucket.startedAt >= rateLimitWindowMs) {
        bucket = { startedAt: now, count: 0 }
        rateBuckets.set(key, bucket)
      }
      bucket.count += 1
      if (bucket.count > rateLimitPerMinute) {
        const retryAfterMs = Math.max(1, rateLimitWindowMs - (now - bucket.startedAt))
        return sendJson(response, 429, { error: 'rate limit exceeded' }, { 'retry-after': String(Math.ceil(retryAfterMs / 1_000)) })
      }
      if (rateBuckets.size > 1_000) {
        for (const [entryKey, entry] of rateBuckets) {
          if (now - entry.startedAt >= rateLimitWindowMs) rateBuckets.delete(entryKey)
        }
      }

      if (apiToken !== undefined) {
        const provided = bearerToken(request)
        if (provided === undefined || !safeTokenEqual(provided, apiToken)) {
          return sendJson(response, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
        }
      }

      if (request.method === 'GET' && url.pathname === '/crawl/status') return sendJson(response, 200, await crawlStatus())
      if (request.method === 'POST' && url.pathname === '/search') {
        const body = await readRequestBody(request, maxBodyBytes) as { query?: string; text?: string; kinds?: string[]; limit?: number }
        const query = body.query ?? body.text
        if (typeof query !== 'string' || query.trim() === '') return sendJson(response, 400, { error: 'query is required' })
        const result = await orchestrator.search({ text: query, ...(body.kinds === undefined ? {} : { kinds: body.kinds as SearchKind[] }), ...(body.limit === undefined ? {} : { limit: body.limit }) }, coreContext(signal, 'http-search'))
        return sendJson(response, 200, result)
      }
      if (request.method === 'POST' && url.pathname === '/crawl') {
        const body = await readRequestBody(request, maxBodyBytes) as { url?: string; depth?: number }
        if (typeof body.url !== 'string' || body.url === '') return sendJson(response, 400, { error: 'url is required' })
        return sendJson(response, 200, await crawlUrl(body.url, { ...(body.depth === undefined ? {} : { depth: body.depth }), signal }))
      }
      if (request.method === 'POST' && url.pathname === '/research') {
        const body = await readRequestBody(request, maxBodyBytes) as { query?: string; limit?: number; maxRounds?: number }
        if (typeof body.query !== 'string' || body.query.trim() === '') return sendJson(response, 400, { error: 'query is required' })
        return sendJson(response, 200, await research(body.query, { ...(body.limit === undefined ? {} : { limit: body.limit }), ...(body.maxRounds === undefined ? {} : { maxRounds: body.maxRounds }), signal, orchestrator }))
      }
      if (request.method === 'POST' && url.pathname === '/eval') {
        const body = await readRequestBody(request, maxBodyBytes) as { qrels?: unknown; limit?: number }
        return sendJson(response, 200, await evaluateQrels(body.qrels, { ...(body.limit === undefined ? {} : { limit: body.limit }), signal, orchestrator }))
      }
      return sendJson(response, 404, { error: 'not found' })
    } catch (error) {
      if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message })
      if (error instanceof SyntaxError) return sendJson(response, 400, { error: 'invalid JSON body' })
      return sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  })
}

export async function main(argv: readonly string[] = process.argv.slice(2), io: CliIo = { stdout: text => process.stdout.write(text), stderr: text => process.stderr.write(text) }): Promise<number> {
  const { command, positionals, flags } = parseArgs(argv)
  if (command === '--help' || command === '-h' || flags.help) { io.stdout(`${helpText()}\n`); return 0 }
  try {
    if (command === 'search') {
      const query = positionals.join(' ').trim()
      if (query === '') throw new Error('search requires a query')
      const kinds = kindsFlag(flags)
      const result = await runSearch(query, { ...(kinds === undefined ? {} : { kinds }), limit: numberFlag(flags, 'limit', 8) })
      if (flags.json) printJson(io, result)
      else {
        const response = result as { items: Array<{ title: string; url?: string; snippet: string }>; diagnostics: unknown[] }
        for (const item of response.items) io.stdout(`- ${item.title}${item.url ? ` — ${item.url}` : ''}\n  ${item.snippet}\n`)
        if (response.diagnostics.length > 0) io.stdout(`Diagnostics: ${JSON.stringify(response.diagnostics)}\n`)
      }
      return 0
    }
    if (command === 'crawl') {
      const url = positionals[0]
      if (url === undefined) throw new Error('crawl requires a URL')
      const result = await crawlUrl(url, { depth: numberFlag(flags, 'depth', 0) })
      printJson(io, result)
      return 0
    }
    if (command === 'eval') {
      const path = positionals[0]
      if (path === undefined) throw new Error('eval requires a qrels JSON path')
      const result = await runEvalFile(path, { limit: numberFlag(flags, 'limit', 8) })
      printJson(io, result)
      return 0
    }
    if (command === 'mcp') {
      const { startMcpServer } = await import('./mcp/server.js')
      await startMcpServer()
      return 0
    }
    if (command === 'serve') {
      const port = numberFlag(flags, 'port', 0)
      const host = stringFlag(flags, 'host', '127.0.0.1')
      const configuredToken = stringFlag(flags, 'api-token', process.env.AGENT_SEARCH_API_TOKEN ?? '')
      const apiToken = configuredToken.trim() === '' ? undefined : configuredToken
      if (!isLoopbackHost(host) && apiToken === undefined) {
        throw new Error('--api-token or AGENT_SEARCH_API_TOKEN is required when binding to a non-loopback host')
      }
      const server = createHttpServer({ ...(apiToken === undefined ? {} : { apiToken }) })
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => resolve())
      })
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('server did not bind')
      io.stdout(`agent-search serve listening on http://${host}:${address.port} (auth=${apiToken === undefined ? 'disabled' : 'enabled'})\n`)
      return 0
    }
    throw new Error(`unknown command: ${command}`)
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

function isMainModule(): boolean {
  if (process.argv[1] === undefined) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false
  }
}

if (isMainModule()) {
  const code = await main()
  process.exitCode = code
}
