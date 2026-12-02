import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import type { SearchKind } from '../types.js'
import { createDefaultOrchestrator, coreContext, crawlStatus, fetchPublicDocument, research } from './runtime.js'

const MCP_SERVER_VERSION = '0.3.4'

export const MCP_TOOLS = [
  {
    name: 'search',
    description: 'Search local-first providers and return evidence-backed results.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        kinds: { type: 'array', items: { type: 'string' } },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'fetch',
    description: 'Fetch one public HTTP(S) document with SSRF, redirect, timeout, and size guards.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        maxChars: { type: 'integer', minimum: 1, maximum: 200_000 },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'research',
    description: 'Run the v0.2 research loop, with a single-search fallback when it is unavailable.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        maxRounds: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'crawl_status',
    description: 'Return crawler/index status when the v0.2 crawler module is installed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const

export interface McpRuntime {
  readonly orchestrator: ReturnType<typeof createDefaultOrchestrator>
}

const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26'] as const
const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]

function rpcError(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function rpcResult(id: unknown, result: unknown): unknown {
  return { jsonrpc: '2.0', id, result }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function requiredString(args: Record<string, unknown>, name: string): string {
  const value = args[name]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} is required`)
  return value
}

function optionalInteger(args: Record<string, unknown>, name: string, fallback: number, maximum: number): number {
  const value = args[name]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`)
  }
  return value
}

export async function handleRpcMessage(message: unknown, runtime: McpRuntime = { orchestrator: createDefaultOrchestrator() }): Promise<unknown | undefined> {
  const record = asRecord(message)
  if (record.jsonrpc !== '2.0' || typeof record.method !== 'string') return rpcError(record.id, -32600, 'Invalid Request')
  const id = record.id
  const method = record.method
  const params = asRecord(record.params)

  if (method === 'notifications/initialized') return undefined
  if (method === 'initialize') {
    const requested = params.protocolVersion
    const protocolVersion = typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'agent-search-core', version: MCP_SERVER_VERSION },
    })
  }
  if (method === 'ping') return rpcResult(id, {})
  if (method === 'tools/list') return rpcResult(id, { tools: MCP_TOOLS })
  if (method !== 'tools/call') return rpcError(id, -32601, `Method not found: ${method}`)

  const name = requiredString(params, 'name')
  const args = asRecord(params.arguments)
  try {
    let value: unknown
    if (name === 'search') {
      const query = requiredString(args, 'query')
      const kinds = Array.isArray(args.kinds) ? args.kinds.filter((kind): kind is SearchKind => typeof kind === 'string') : undefined
      const limit = optionalInteger(args, 'limit', 8, 100)
      value = await runtime.orchestrator.search({ text: query, ...(kinds === undefined ? {} : { kinds }), limit }, coreContext(new AbortController().signal, 'mcp-search'))
    } else if (name === 'fetch') {
      value = await fetchPublicDocument(requiredString(args, 'url'), { maxChars: optionalInteger(args, 'maxChars', 200_000, 200_000) })
    } else if (name === 'research') {
      value = await research(requiredString(args, 'query'), {
        limit: optionalInteger(args, 'limit', 8, 100),
        maxRounds: optionalInteger(args, 'maxRounds', 3, 20),
        orchestrator: runtime.orchestrator,
      })
    } else if (name === 'crawl_status') {
      value = await crawlStatus()
    } else {
      return rpcError(id, -32602, `Unknown tool: ${name}`)
    }
    return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false })
  } catch (error) {
    return rpcResult(id, {
      content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
      isError: true,
    })
  }
}

export async function startMcpServer(options: { stdin?: Readable; stdout?: Writable; runtime?: McpRuntime } = {}): Promise<void> {
  const stdin = options.stdin ?? process.stdin
  const stdout = options.stdout ?? process.stdout
  const runtime = options.runtime ?? { orchestrator: createDefaultOrchestrator() }
  const lines = createInterface({ input: stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.trim() === '') continue
    let message: unknown
    try { message = JSON.parse(line) } catch {
      stdout.write(`${JSON.stringify(rpcError(null, -32700, 'Parse error'))}\n`)
      continue
    }
    const response = await handleRpcMessage(message, runtime)
    if (response !== undefined) stdout.write(`${JSON.stringify(response)}\n`)
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMcpServer()
}
