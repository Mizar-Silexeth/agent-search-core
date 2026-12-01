import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { stableId } from '../../util.js'
import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
} from '../../types.js'
import { compactSnippet, findCitationRange, tokenize } from './chunk.js'
import {
  KnowledgeEngineUnavailableError,
  searchWithMemory,
  searchWithSqlite,
} from './engines.js'
import { scanKnowledgeRoots } from './scan.js'
import type {
  KnowledgeEngineMode,
  KnowledgeProviderOptions,
  RawSearchMatch,
  ResolvedKnowledgeOptions,
} from './types.js'

export const KNOWLEDGE_PROVIDER_ID = 'knowledge'
export const DEFAULT_KNOWLEDGE_PROVIDER_ID = KNOWLEDGE_PROVIDER_ID

const DEFAULT_EXTENSIONS = ['.md', '.markdown', '.json', '.txt', '.text'] as const
const DEFAULT_MAX_FILES = 5_000
const DEFAULT_MAX_FILE_BYTES = 2_000_000
const DEFAULT_MAX_TOTAL_BYTES = 64_000_000
const DEFAULT_MAX_CHUNK_CHARS = 4_000
const DEFAULT_MAX_CHUNKS_PER_FILE = 1_000
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const MAX_QUERY_CHARS = 2_000

/** Create a local-only knowledge-base search provider. */
export function createKnowledgeProvider(options: KnowledgeProviderOptions = {}): SearchProvider {
  return {
    id: KNOWLEDGE_PROVIDER_ID,
    kinds: ['knowledge'],
    async search(query, context): Promise<ProviderResult> {
      const started = Date.now()
      const diagnostics: ProviderDiagnostic[] = []
      context.signal.throwIfAborted()

      let settings: ResolvedKnowledgeOptions
      let includeAbsolutePaths = false
      try {
        settings = resolveSettings(options, context)
        includeAbsolutePaths = settings.includeAbsolutePaths
      } catch (error) {
        return {
          items: [],
          diagnostics: [diagnostic(
            'error',
            'knowledge_invalid_config',
            errorMessage(error),
            {},
            Date.now() - started,
          )],
        }
      }

      const queryText = query.text.trim()
      if (queryText.length === 0) {
        return {
          items: [],
          diagnostics: [diagnostic(
            'warn',
            'knowledge_empty_query',
            'Knowledge search query is empty.',
            {},
            Date.now() - started,
          )],
        }
      }
      if (queryText.length > MAX_QUERY_CHARS) {
        return {
          items: [],
          diagnostics: [diagnostic(
            'warn',
            'knowledge_query_too_long',
            `Knowledge search query exceeds ${MAX_QUERY_CHARS} characters.`,
            { length: queryText.length },
            Date.now() - started,
          )],
        }
      }

      const queryTerms = tokenize(queryText)
      if (queryTerms.length === 0) {
        return {
          items: [],
          diagnostics: [diagnostic(
            'warn',
            'knowledge_empty_query',
            'Knowledge search query contains no searchable terms.',
            {},
            Date.now() - started,
          )],
        }
      }

      const limit = clampInteger(query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT)
      try {
        const scan = await scanKnowledgeRoots(settings.roots, settings, context.signal)
        diagnostics.push(...scan.diagnostics)
        context.signal.throwIfAborted()

        if (scan.omittedChunks > 0) {
          diagnostics.push(diagnostic(
            'warn',
            'knowledge_chunks_omitted',
            `Omitted ${scan.omittedChunks} chunk(s) due to per-file chunk limits.`,
            { omittedChunks: scan.omittedChunks },
          ))
        }
        if (scan.fileCount === 0) {
          diagnostics.push(diagnostic(
            'info',
            'knowledge_no_files',
            'No readable knowledge files were found in the configured roots.',
            settings.includeAbsolutePaths
              ? { roots: settings.roots }
              : { rootCount: settings.roots.length },
            Date.now() - started,
          ))
          return { items: [], diagnostics }
        }
        if (scan.chunks.length === 0) {
          diagnostics.push(diagnostic(
            'info',
            'knowledge_no_chunks',
            'Knowledge files were read but contained no indexable text.',
            { fileCount: scan.fileCount },
            Date.now() - started,
          ))
          return { items: [], diagnostics }
        }

        let matches: RawSearchMatch[]
        let engine: 'sqlite' | 'memory'
        if (settings.engine === 'memory') {
          matches = searchWithMemory(scan.chunks, queryTerms, limit)
          engine = 'memory'
        } else {
          try {
            matches = await searchWithSqlite(scan.chunks, queryTerms, limit)
            engine = 'sqlite'
          } catch (error) {
            if (!(error instanceof KnowledgeEngineUnavailableError)) throw error
            if (settings.engine === 'sqlite') {
              return {
                items: [],
                diagnostics: [...diagnostics, diagnostic(
                  'error',
                  'knowledge_sqlite_unavailable',
                  `SQLite FTS5 is unavailable: ${errorMessage(error, settings.includeAbsolutePaths)}`,
                  {},
                  Date.now() - started,
                )],
              }
            }
            matches = searchWithMemory(scan.chunks, queryTerms, limit)
            engine = 'memory'
            diagnostics.push(diagnostic(
              'info',
              'knowledge_memory_fallback',
              'SQLite FTS5 is unavailable; using the in-memory inverted index.',
              { reason: errorMessage(error, settings.includeAbsolutePaths) },
            ))
          }
        }

        const normalized = normalizeScores(matches)
          .sort((left, right) => right.score - left.score
            || left.chunk.filePath.localeCompare(right.chunk.filePath)
            || left.chunk.startOffset - right.chunk.startOffset)
          .slice(0, limit)
        const includeContent = query.filters?.includeContent !== false
        const items = normalized.map(match => toEvidence(
          match,
          queryTerms,
          engine,
          includeContent,
          settings.includeAbsolutePaths,
        ))

        diagnostics.push(diagnostic(
          'info',
          'knowledge_search_complete',
          `Knowledge search used ${engine} and returned ${items.length} item(s).`,
          {
            engine,
            fileCount: scan.fileCount,
            chunkCount: scan.chunks.length,
            returned: items.length,
            queryTerms,
          },
          Date.now() - started,
        ))
        if (items.length === 0) {
          diagnostics.push(diagnostic(
            'info',
            'knowledge_no_matches',
            'No knowledge chunks matched the query.',
            { queryTerms },
            Date.now() - started,
          ))
        }
        return { items, diagnostics }
      } catch (error) {
        if (context.signal.aborted || isAbortError(error)) throw error
        return {
          items: [],
          diagnostics: [...diagnostics, diagnostic(
            'error',
            'knowledge_search_failed',
            errorMessage(error, includeAbsolutePaths),
            {},
            Date.now() - started,
          )],
        }
      }
    },
  }
}

function resolveSettings(
  options: KnowledgeProviderOptions,
  context: SearchContext,
): ResolvedKnowledgeOptions {
  const config = context.config
  const rootsValue = options.roots ?? config.roots
  const roots = stringArray(rootsValue, 'roots')
  if (roots.length === 0) throw new Error('knowledge provider requires at least one configured root')
  if (roots.length > 64) throw new Error('knowledge provider accepts at most 64 roots')
  if (roots.some(root => root.trim().length === 0 || root.includes('\u0000'))) {
    throw new Error('knowledge roots must be non-empty paths without NUL characters')
  }

  const engineValue = config.engine ?? options.engine ?? 'auto'
  if (engineValue !== 'auto' && engineValue !== 'sqlite' && engineValue !== 'memory') {
    throw new Error('knowledge engine must be auto, sqlite, or memory')
  }
  const engine: KnowledgeEngineMode = engineValue

  const extensionsValue = config.extensions ?? options.extensions ?? DEFAULT_EXTENSIONS
  const extensions = stringArray(extensionsValue, 'extensions')
    .map(extension => extension.toLowerCase().startsWith('.') ? extension.toLowerCase() : `.${extension.toLowerCase()}`)
  if (extensions.length === 0) throw new Error('knowledge extensions must not be empty')

  const includeHiddenValue = config.includeHidden ?? options.includeHidden ?? false
  if (typeof includeHiddenValue !== 'boolean') throw new Error('knowledge includeHidden must be a boolean')

  const includeAbsolutePaths = options.includeAbsolutePaths ?? false
  if (typeof includeAbsolutePaths !== 'boolean') {
    throw new Error('knowledge includeAbsolutePaths must be a boolean')
  }

  return {
    roots,
    engine,
    extensions: new Set(extensions),
    maxFiles: integerOption(config.maxFiles, options.maxFiles, DEFAULT_MAX_FILES, 1, 100_000, 'maxFiles'),
    maxFileBytes: integerOption(
      config.maxFileBytes,
      options.maxFileBytes,
      DEFAULT_MAX_FILE_BYTES,
      1,
      100_000_000,
      'maxFileBytes',
    ),
    maxTotalBytes: integerOption(
      config.maxTotalBytes,
      options.maxTotalBytes,
      DEFAULT_MAX_TOTAL_BYTES,
      1,
      1_000_000_000,
      'maxTotalBytes',
    ),
    maxChunkChars: integerOption(
      config.maxChunkChars,
      options.maxChunkChars,
      DEFAULT_MAX_CHUNK_CHARS,
      80,
      100_000,
      'maxChunkChars',
    ),
    maxChunksPerFile: integerOption(
      config.maxChunksPerFile,
      options.maxChunksPerFile,
      DEFAULT_MAX_CHUNKS_PER_FILE,
      1,
      100_000,
      'maxChunksPerFile',
    ),
    includeHidden: includeHiddenValue,
    includeAbsolutePaths,
  }
}

function toEvidence(
  match: RawSearchMatch,
  queryTerms: readonly string[],
  engine: 'sqlite' | 'memory',
  includeContent: boolean,
  includeAbsolutePaths: boolean,
): SearchEvidence {
  const { chunk } = match
  const citation = findCitationRange(chunk, queryTerms)
  const quote = chunk.sourceContent.slice(citation.start, citation.end)
  const headingSuffix = chunk.heading === undefined ? '' : ` [${chunk.heading}]`
  const partSuffix = chunk.part === undefined ? '' : ` (part ${chunk.part})`
  const locatorPath = includeAbsolutePaths ? chunk.filePath : chunk.relativePath
  const locator = `${locatorPath}:${chunk.lineStart}-${chunk.lineEnd}${headingSuffix}${partSuffix}`
  const title = chunk.headingText ?? `${chunk.relativePath}:${chunk.lineStart}-${chunk.lineEnd}`

  return {
    id: stableId(KNOWLEDGE_PROVIDER_ID, locator),
    provider: KNOWLEDGE_PROVIDER_ID,
    kind: 'knowledge',
    title,
    ...(includeAbsolutePaths ? { url: pathToFileURL(chunk.filePath).href } : {}),
    snippet: compactSnippet(quote.length > 0 ? quote : chunk.text),
    ...(includeContent ? { content: chunk.text } : {}),
    score: Number.isFinite(match.score) ? match.score : 0,
    citations: [{
      quote,
      start: citation.start,
      end: citation.end,
      locator,
    }],
    metadata: {
      ...(includeAbsolutePaths ? { filePath: chunk.filePath, rootPath: chunk.rootPath } : {}),
      relativePath: chunk.relativePath,
      lineStart: chunk.lineStart,
      lineEnd: chunk.lineEnd,
      extension: path.extname(chunk.filePath).toLowerCase(),
      engine,
      ...(chunk.heading === undefined ? {} : { heading: chunk.heading }),
      ...(chunk.headingText === undefined ? {} : { headingText: chunk.headingText }),
      ...(chunk.part === undefined ? {} : { part: chunk.part }),
    },
  }
}

function normalizeScores(matches: readonly RawSearchMatch[]): RawSearchMatch[] {
  let maximum = 0
  for (const match of matches) {
    if (Number.isFinite(match.score)) maximum = Math.max(maximum, match.score)
  }
  return matches.map(match => ({
    chunk: match.chunk,
    score: maximum > 0 && Number.isFinite(match.score) ? match.score / maximum : 1,
  }))
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata: Readonly<Record<string, unknown>> = {},
  durationMs?: number,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: KNOWLEDGE_PROVIDER_ID,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
  }
}

function stringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`knowledge ${name} must be an array of strings`)
  }
  return value as string[]
}

function integerOption(
  contextValue: unknown,
  optionValue: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  const value = contextValue ?? optionValue ?? fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`knowledge ${name} must be a finite number`)
  }
  return Math.min(maximum, Math.max(minimum, Math.floor(value)))
}

function clampInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.floor(value)))
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function errorMessage(error: unknown, includeAbsolutePaths = true): string {
  const message = error instanceof Error ? error.message : String(error)
  if (includeAbsolutePaths) return message
  return message
    .replace(/(?<![:/])\/(?:[^/\s"'`]+\/)*[^/\s"'`]+/g, '<redacted-path>')
    .replace(/[A-Za-z]:\\[^\s"'`]+/g, '<redacted-path>')
}

export type {
  KnowledgeEngineMode,
  KnowledgeProviderOptions,
} from './types.js'
